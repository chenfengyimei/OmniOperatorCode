import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { digest, openJournal } from '@omnioperator/product-store';
import { withTempDirectory } from '@omnioperator/testing';
import { expect, test, vi } from 'vitest';

test('streaming journal seals preserve the canonical JSON representation', () => {
  const invalid = [undefined, Symbol('invalid'), () => 1];
  for (const input of invalid) expect(() => digest(input)).toThrow(TypeError);
  const row = { z: '换行\n', y: invalid, x: { b: null, a: [1, NaN] }, k: undefined, 11: true, 2: false };
  const expected = JSON.stringify({
    2: false,
    11: true,
    x: { a: [1, null], b: null },
    y: [null, null, null],
    z: '换行\n',
  });
  expect(digest(row)).toBe(createHash('sha256').update(expected).digest('hex'));
});

test('long strings retain canonical escapes and surrogate boundaries in journal and checkpoint hashes', () => {
  for (const marker of ['🌾', '\ud800🌾', '\n\\\u0001"']) {
    const value = 'x'.repeat(65535) + marker + '测试'.repeat(71000);
    expect(digest({ value })).toBe(createHash('sha256').update(JSON.stringify({ value })).digest('hex'));
  }
});

test('pages split inside a single file by encoded bytes, retain checkpoint identity and reject a lost page', () =>
  withTempDirectory((dir) => {
    const path = join(dir, 'chunks.sqlite');
    const text = 'x'.repeat(65535) + '🌳' + '\u0001"\\\r\n中文'.repeat(120000);
    const row = {
      files: [
        ['empty.js', ''],
        ['src/字段.js', text],
        ['tail.js', '尾'],
      ],
    };
    const pages = 'candidate-pages:run';
    const db = openJournal(path, 'test');
    let seal: string;
    try {
      db.atomic(() => db.put('candidate', 'run', row));
      const stored = db.list<unknown[]>(pages);
      expect(stored.length).toBeGreaterThan(2);
      for (const page of stored) {
        expect(page.length).toBeLessThanOrEqual(256);
        expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(1024 * 1024);
      }
      expect(() =>
        db.atomic(() => {
          db.put('candidate', 'run', { files: [['replace.js', text], ['invalid']] });
        }),
      ).toThrow('DENIED');
      expect(db.need('candidate', 'run')).toEqual(row);
      seal = db.checkpoint().digest;
    } finally {
      db.close();
    }
    const stored = new DatabaseSync(path, { readOnly: true });
    try {
      const old = createHash('sha256');
      for (const record of stored
        .prepare(
          "SELECT kind,id,body FROM records WHERE kind NOT IN ('checkpoint','system') ORDER BY kind,id",
        )
        .iterate())
        old.update(JSON.stringify(record)).update('\n');
      expect(old.digest('hex')).toBe(seal);
    } finally {
      stored.close();
    }
    const next = openJournal(path, 'test');
    try {
      expect(next.need('candidate', 'run')).toEqual(row);
      expect(next.list('candidate')).toEqual([row]);
      next.atomic(() => next.remove(pages, '1'));
      expect(() => next.need('candidate', 'run')).toThrow('REVIEW');
      const small = { files: [['one.js', 'small']] };
      next.atomic(() => next.put('candidate', 'run', small));
      expect(next.list(pages)).toEqual([]);
      expect(next.need('candidate', 'run')).toEqual(small);
    } finally {
      next.close();
    }
  }));

test('read legacy oversized pairs, reject wrong sequence even with a matching page hash', () =>
  withTempDirectory((dir) => {
    const path = join(dir, 'legacy.sqlite');
    const db = openJournal(path, 'test');
    db.close();
    const files = [['old.txt', 'a'.repeat(1100000)]];
    const legacy = new DatabaseSync(path);
    try {
      const insert = legacy.prepare('INSERT INTO records(kind,id,body) VALUES(?,?,?)');
      const write = (id: string, page: unknown[]) => {
        const body = JSON.stringify(page);
        insert.run('candidate-pages:' + id, '0', body);
        insert.run(
          'candidate',
          id,
          JSON.stringify({ filePages: [createHash('sha256').update(body).digest('hex')] }),
        );
      };
      write('old', files);
      write('gap', [
        ['a', 'head', 0, false],
        ['a', 'tail', 2, true],
      ]);
      write('switch', [
        ['a', 'head', 0, false],
        ['b', 'tail', 1, true],
      ]);
      write('lost', [['a', 'head', 0, false]]);
      write('mixed', [
        ['a', 'head', 0, false],
        ['a', 'tail'],
      ]);
    } finally {
      legacy.close();
    }
    const next = openJournal(path, 'test');
    try {
      expect(next.need('candidate', 'old')).toEqual({ files });
      for (const id of ['gap', 'switch', 'lost', 'mixed'])
        expect(() => next.need('candidate', id)).toThrow('REVIEW');
    } finally {
      next.close();
    }
  }));

test.each(['delivery-intent', 'undo'])(
  'paged %s retains exact originals across rollback, reopen, tampering and removal',
  (kind) =>
    withTempDirectory((dir) => {
      const path = join(dir, 'rollback.sqlite');
      const row = {
        ticket: 'proof',
        original: [
          ['a.js', Buffer.alloc(800000, 65).toString('base64')],
          ['b.js', 'Yg=='],
        ],
      };
      const pages = kind + '-pages:run';
      const db = openJournal(path, 'test');
      try {
        db.atomic(() => db.put(kind, 'run', row));
        expect(db.list(pages)).toHaveLength(2);
        expect(() =>
          db.atomic(() => {
            db.put(kind, 'run', { original: [] });
            throw Error('rollback');
          }),
        ).toThrow('rollback');
        db.checkpoint();
      } finally {
        db.close();
      }
      const reopened = openJournal(path, 'test');
      try {
        expect(reopened.need(kind, 'run')).toEqual(row);
        reopened.atomic(() => reopened.put(pages, '1', [['b.js', 'Yw==']]));
        expect(() => reopened.need(kind, 'run')).toThrow('REVIEW');
        reopened.atomic(() => reopened.remove(kind, 'run'));
        expect(reopened.list(pages)).toEqual([]);
      } finally {
        reopened.close();
      }
    }),
);

test('transaction failures roll back receipts, facts and events together', () => {
  const db = openJournal(':memory:', 'project');
  try {
    expect(() =>
      db.command('k', {}, () => {
        db.put('counter', 'n', 1);
        db.event({ kind: 'created', subject: 'unit', revision: 1 });
        throw Error('simulated');
      }),
    ).toThrow('simulated');
    expect(db.cursor()).toBe(0);
    expect(db.get('counter', 'n')).toBeUndefined();
    db.command('k', { a: 0, b: 1 }, () => 42);
    expect(db.command('k', { b: 1, a: 0 }, () => 0)).toBe(42);
    expect(() => db.command('k', {}, () => 0)).toThrow('CONFLICT');
  } finally {
    db.close();
  }
});
test('exclusive writer, persistent generation and cursors survive two reopens', () =>
  withTempDirectory((dir) => {
    const path = join(dir, 'events.sqlite');
    const db = openJournal(path, 'test');
    try {
      expect(() => openJournal(path, 'test')).toThrow('CONFLICT');
      db.atomic(() => {
        for (let i = 0; i < 131; i++) db.event({ kind: 'created', subject: 'unit', revision: i + 1 });
      });
      expect(db.page(0, 128).more).toBe(true);
      expect(db.page(128).events).toHaveLength(3);
      expect(db.checkpoint().cursor).toBe(131);
    } finally {
      db.close();
    }
    expect(() => openJournal(path, 'unrelated')).toThrow('DENIED');
    for (let i = 2; i <= 3; i++) {
      const next = openJournal(path, 'test');
      try {
        expect(next.generation).toBe(i);
        expect(next.page(130).cursor).toBe(131);
        expect(() => next.page(132)).toThrow('CONFLICT');
      } finally {
        next.close();
      }
    }
  }));
test('checkpoint mismatch is held for review and future schemas are never opened for writing', () =>
  withTempDirectory((dir) => {
    const path = join(dir, 'temp.sqlite');
    const db = openJournal(path, 'fixture');
    db.atomic(() => db.put('candidate', 'one', 'before'));
    db.checkpoint();
    db.close();
    const tainted = new DatabaseSync(path);
    tainted.prepare("UPDATE records SET body=? WHERE kind='candidate'").run(JSON.stringify('after'));
    tainted.close();
    for (let i = 0; i < 2; i++) expect(() => openJournal(path, 'fixture')).toThrow('REVIEW');
    const future = new DatabaseSync(path);
    future.exec('PRAGMA user_version=100');
    future.close();
    expect(() => openJournal(path, 'fixture')).toThrow('VERSION');
  }));

test('conversation windows paginate only matching, bound rows and never return run bodies', () => {
  const db = openJournal(':memory:', 'lab');
  try {
    db.atomic(() => {
      for (let i = 0; i < 14; i++) {
        const id = String(i);
        db.put('run', id, { session: i === 9 ? 'other' : 'target', answer: 'private-' + id });
        if (i !== 10) db.put('binding', id, { trust: i === 11 ? true : i === 12 ? '1' : i === 13 ? 2 : 1 });
      }
      db.put('run', '1', { session: 'target', answer: 'updated' });
    });
    expect(db.sessionRuns('target', 1, 0, 4)).toEqual({ ids: ['8', '7', '6', '5'], total: 9, next: 4 });
    expect(db.sessionRuns('target', 1, 8, 4)).toEqual({ ids: ['0'], total: 9, next: null });
    expect(db.sessionRuns('target', 1, 9, 4)).toEqual({ ids: [], total: 9, next: null });
    expect(db.sessionRuns('target', 2, 0, 4).ids).toEqual(['13']);
    expect(db.sessionRuns('other', 1, 0, 4).ids).toEqual(['9']);
    expect(db.sessionRuns('absent', 1, 0, 4)).toEqual({ ids: [], total: 0, next: null });
    expect(() => db.sessionRuns('target', 1, 10, 4)).toThrow('CONFLICT');
    for (const limit of [0, 1.1, Number.MAX_SAFE_INTEGER])
      expect(() => db.sessionRuns('target', 1, 0, limit)).toThrow();
    expect(() => db.sessionRuns('target', 1, -1, 4)).toThrow();
  } finally {
    db.close();
  }
});

test('pending work is scoped to one trusted session, including in-flight rechecks', () => {
  const db = openJournal(':memory:', 'lab');
  try {
    db.atomic(() => {
      for (const state of [
        'running',
        'paused',
        'approval',
        'queued',
        'completed',
        'cancelled',
        'review',
        'failed',
      ]) {
        db.put('run', state, { session: 'target', state, answer: 'omitted' });
        db.put('binding', state, { trust: 1 });
      }
      db.put('recheck', 'running', { run: 'completed', trust: 1 });
      for (const [id, trust] of [
        ['peer', 1],
        ['old', 2],
        ['flag', true],
        ['string', '1'],
      ] as const) {
        db.put('run', id, { session: id === 'peer' ? 'peer' : 'target', state: 'running' });
        db.put('binding', id, { trust });
      }
    });
    expect(db.pendingRuns('target', 1)).toEqual(['running', 'paused', 'approval', 'queued']);
    expect(db.pendingRuns('target', 2)).toEqual(['old']);
    expect(db.pendingRuns('peer', 1)).toEqual(['peer']);
    db.atomic(() => db.put('run', 'running', { session: 'target', state: 'completed' }));
    expect(db.pendingRuns('target', 1)).toEqual(['paused', 'approval', 'queued']);
  } finally {
    db.close();
  }
});

test('project scheduling preserves journal order and v1 seals across rollback and index rebuilds', () =>
  withTempDirectory((dir) => {
    const path = join(dir, 'scheduler.sqlite');
    const db = openJournal(path, 'lab');
    const check = (journal: typeof db) => {
      const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);
      expect(ids(journal.runsInStates(['queued', 'approval', 'running', 'paused']))).toEqual([
        'unbound',
        'paused',
        'check',
        'approval',
        'follow',
      ]);
      expect(journal.runsInStates([])).toEqual([]);
      expect(ids(journal.sessionHistory('one'))).toEqual(['old', 'check', 'approval', 'follow']);
      expect(journal.hasSessionRuns('two')).toBe(true);
      expect(journal.hasSessionRuns('unbound')).toBe(true);
      expect(journal.hasSessionRuns('empty')).toBe(false);
      expect(journal.latestBuild()).toBe('check');
      expect(journal.reservedRuns().sort()).toEqual(['cancelled', 'check']);
      const visible = journal.runHeaders(1);
      expect(ids(visible)).toEqual(['old', 'check', 'approval', 'follow']);
      expect(visible.every((r) => !Object.hasOwn(r, 'answer'))).toBe(true);
      expect(journal.need('run', 'old')).toHaveProperty('answer', '文'.repeat(32000));
    };
    let seal: string;
    try {
      db.atomic(() => {
        for (const [id, session, state, trust] of [
          ['old', 'one', 'completed', 1],
          ['unbound', 'unbound', 'queued', undefined],
          ['paused', 'two', 'paused', 2],
          ['cancelled', 'three', 'cancelled', true],
          ['check', 'one', 'running', 1],
          ['approval', 'one', 'approval', 1],
          ['follow', 'one', 'queued', 1],
          ['reply', 'two', 'completed', '1'],
        ] as const) {
          const mode = id === 'reply' || id === 'approval' ? 'ask' : 'build';
          db.put('run', id, {
            id,
            session,
            mode,
            state,
            created: 1,
            ...(id === 'old' && { answer: '文'.repeat(32000) }),
          });
          if (trust !== undefined) db.put('binding', id, { trust });
        }
        db.put('run-after', 'follow', { run: 'old' });
        db.put('recheck', 'check', { run: 'old' });
        for (const id of ['cancelled', 'check', 'missing']) db.put('charge', id, { state: 'reserved' });
        db.put('charge', 'old', { state: 'settled' });
      });
      check(db);
      expect(() =>
        db.atomic(() => {
          db.remove('run', 'check');
          db.put('run', 'follow', { id: 'follow', session: 'empty', state: 'completed', mode: 'ask' });
          expect(db.hasSessionRuns('empty')).toBe(true);
          expect(db.latestBuild()).toBe('cancelled');
          expect(db.runsInStates(['running'])).toEqual([]);
          throw Error('rollback');
        }),
      ).toThrow('rollback');
      check(db);
      const point = db.checkpoint();
      expect(point.unresolved).toEqual(['check']);
      seal = point.digest;
    } finally {
      db.close();
    }
    const legacy = new DatabaseSync(path);
    try {
      legacy.exec('DROP INDEX run_state; DROP INDEX run_mode; DROP INDEX run_session');
    } finally {
      legacy.close();
    }
    for (let i = 0; i < 2; i++) {
      const reopened = openJournal(path, 'lab');
      try {
        check(reopened);
        expect(reopened.checkpoint().digest).toBe(seal);
      } finally {
        reopened.close();
      }
      const reader = new DatabaseSync(path, { readOnly: true });
      try {
        expect(reader.prepare('PRAGMA user_version').get()?.['user_version']).toBe(1);
        expect(
          reader
            .prepare("SELECT name FROM sqlite_schema WHERE type='index' AND name GLOB 'run_*'")
            .all()
            .map((row) => row['name'])
            .sort(),
        ).toEqual(['run_mode', 'run_session', 'run_state']);
      } finally {
        reader.close();
      }
    }
  }));

test('indexed delivery origins survive a v1 reopen and only return matching identities and hashes', () =>
  withTempDirectory((dir) => {
    const path = join(dir, 'events.sqlite');
    const db = openJournal(path, 'lab');
    const item = {
      kind: 'website',
      provider: 'site',
      deliveryId: '42',
      source: 'first',
      id: 'original',
      content: 'omitted',
    };
    const origins = (journal: typeof db) =>
      journal.deliveryOrigins(3, item.kind, item.provider, item.deliveryId);
    const expected = [{ id: item.id, source: item.source, hash: digest('payload') }];
    let seal: string;
    try {
      db.command('external:' + item.id, 'payload', () => {
        db.put('external-page:3', '1', { item, previous: 0 });
        db.put('external-page:4', '1', { item, previous: 0 });
        for (let i = 2; i <= 512; i++)
          db.put('external-page:3', String(i), {
            item: { ...item, deliveryId: 'other-' + i },
            previous: i - 1,
          });
        db.put('external-page:3', '513', { item: { ...item, provider: 'different' }, previous: 512 });
        db.put('external-page:3', '514', { item: { ...item, kind: 'github' }, previous: 513 });
        return { private: 'never shown' };
      });
      expect(origins(db)).toEqual(expected);
      expect(() =>
        db.atomic(() => {
          db.remove('external-page:3', '1');
          expect(origins(db)).toEqual([]);
          throw Error('rollback');
        }),
      ).toThrow('rollback');
      expect(origins(db)).toEqual(expected);
      seal = db.checkpoint().digest;
    } finally {
      db.close();
    }
    const legacy = new DatabaseSync(path);
    try {
      legacy.exec('DROP INDEX external_delivery');
    } finally {
      legacy.close();
    }
    const reopened = openJournal(path, 'lab');
    try {
      expect(origins(reopened)).toEqual(expected);
      expect(reopened.checkpoint().digest).toBe(seal);
    } finally {
      reopened.close();
    }
  }));

test('recheck worker runs stay out of conversation windows', () => {
  const db = openJournal(':memory:', 'lab');
  try {
    db.atomic(() => {
      for (const id of ['source', 'worker']) {
        db.put('run', id, { session: 'target', answer: id });
        db.put('binding', id, { trust: 1 });
      }
      db.put('recheck', 'worker', { run: 'source', trust: 1 });
    });
    expect(db.sessionRuns('target', 1, 0, 4)).toEqual({ ids: ['source'], total: 1, next: null });
  } finally {
    db.close();
  }
});

test('WB08 revisits at most eight heads without rescanning or sharing mutable results', () => {
  const db = openJournal(':memory:', 'lab');
  db.atomic(() => {
    for (let i = 0; i < 6; i++) {
      db.put('run', String(i), { session: 'target' });
      db.put('binding', String(i), { trust: i === 5 ? 2 : 1 });
    }
  });
  const get = vi.spyOn(StatementSync.prototype, 'get');
  const selections = () =>
    get.mock.calls.filter(([session]: readonly unknown[]) => session === 'target').length;
  const head = () => db.sessionRuns('target', 1, 0, 4);
  try {
    const first = head();
    first.ids.pop();
    first.total = 0;
    expect(head()).toEqual({ ids: ['4', '3', '2', '1'], total: 5, next: 4 });
    expect(selections()).toBe(1);
    expect(db.sessionRuns('target', 1, 4, 4).ids).toEqual(['0']);
    expect(db.sessionRuns('target', 1, 0, 1).ids).toEqual(['4']);
    expect(db.sessionRuns('target', 2, 0, 4).ids).toEqual(['5']);
    expect(head().ids).toEqual(['4', '3', '2', '1']);
    const count = selections();
    for (let i = 0; i < 8; i++) db.sessionRuns('other-' + i, 1, 0, 4);
    expect(head().total).toBe(5);
    expect(selections()).toBe(count + 1);
  } finally {
    get.mockRestore();
    db.close();
  }
});

test('WB08 rollback, binding edits without events and other connections invalidate head membership', () =>
  withTempDirectory((dir) => {
    const path = join(dir, 'web.sqlite');
    const db = openJournal(path, 'lab');
    const head = () => db.sessionRuns('session', 1, 0, 4);
    try {
      db.atomic(() => {
        db.put('run', 'one', { session: 'session' });
        db.put('binding', 'one', { trust: 1 });
      });
      expect(head().ids).toEqual(['one']);
      expect(() =>
        db.atomic(() => {
          db.remove('binding', 'one');
          expect(head().ids).toEqual([]);
          db.put('binding', 'one', { trust: 1 });
          expect(head().ids).toEqual(['one']);
          db.put('run', 'one', { session: 'other' });
          expect(head().ids).toEqual([]);
          throw Error('rollback');
        }),
      ).toThrow('rollback');
      expect(head().ids).toEqual(['one']);
      db.atomic(() => db.put('binding', 'one', { trust: 2 }));
      expect(head().ids).toEqual([]);
      const outside = new DatabaseSync(path);
      try {
        outside.prepare("UPDATE records SET body=? WHERE kind='binding'").run(JSON.stringify({ trust: 1 }));
        expect(head().ids).toEqual(['one']);
        outside.exec("DELETE FROM records WHERE kind='binding'");
        expect(head().ids).toEqual([]);
      } finally {
        outside.close();
      }
      expect(db.cursor()).toBe(0);
    } finally {
      db.close();
    }
    expect(head).toThrow();
  }));

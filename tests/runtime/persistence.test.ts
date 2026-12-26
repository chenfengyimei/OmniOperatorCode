import { mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { test, expect } from 'vitest';
import { memory, sqlite } from '@omnioperator/rt-persistence';
import { createRuntime } from '@omnioperator/rt-composition';
import { gateway } from '@omnioperator/rt-gateway';
import { Book, enqueue, fresh } from '@omnioperator/rt-session';
import { session, limits, price, definition, mock } from './fixtures.ts';
test.each(['sqlite', 'memory'])('%s atomic writes and generation fencing', (mode) => {
  const dir = mkdtempSync(join(tmpdir(), 'rt-'));
  const store = mode === 'sqlite' ? sqlite(dir) : memory();
  try {
    const initial = fresh(session, 'bind');
    store.create(initial);
    const book = new Book(
      store,
      session,
      () => 2,
      () => {},
    );
    const work = () =>
      book.change((d, emit) => {
        enqueue(
          d,
          { runId: 'r', key: 'i', text: 'ok', state: 'queued', kind: 'turn' },
          { limits, price, definition },
          1,
        );
        emit('r', 'input');
      });
    expect(() =>
      book.change((d) => {
        d.binding = 'bad';
        throw Error();
      }),
    ).toThrow();
    expect(book.read()).toEqual(initial);
    work();
    const data = book.read();
    expect(store.events(session.id, 0, 10)).toHaveLength(1);
    expect(() => store.commit(data, 0, [])).toThrow('CONFLICT');
    data.session.generation++;
    data.session.revision++;
    store.commit(data, 1, []);
    expect(() => book.read()).toThrow('CONFLICT');
    if (mode === 'sqlite') {
      expect(() => sqlite(dir)).toThrow('CONFLICT');
      store.close();
      const other = sqlite(dir);
      try {
        expect(other.read(session.id)).toEqual(data);
      } finally {
        other.close();
      }
      const db = new DatabaseSync(join(dir, 'runtime.sqlite'));
      db.exec("UPDATE sessions SET body='{}'");
      db.close();
      const broken = sqlite(dir);
      try {
        expect(() => broken.list()).toThrow('CORRUPT');
      } finally {
        broken.close();
      }
    }
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
  expect(() => store.list()).toThrow('CLOSED');
});

test('SQLite rejects oversized UTF-8 journals atomically', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rt-size-'));
  const store = sqlite(dir);
  try {
    const data = fresh(session, 'bind');
    const message = { role: 'user' as const, content: '界'.repeat(60000) };
    enqueue(
      data,
      { key: 'k', runId: 'r', state: 'queued', kind: 'turn', text: 'ok' },
      { limits, price, definition },
      1,
    );
    data.history = Array.from({ length: 94 }, () => ({ runId: 'r', message }));
    expect(JSON.stringify(data).length).toBeLessThan(16 * 1024 * 1024);
    expect(() => store.create(data)).toThrow('LIMIT');
    expect(store.list()).toEqual([]);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SDK reopens a legacy oversized UTF-8 journal for clearing without allowing more content', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rt-legacy-'));
  const host = {
    id: session.agentId,
    identity: session.owner,
    config: { definition, limits, price },
    gateway: gateway(mock(), { binding: 'mock', allow: () => true }),
    bindings: [],
  };
  let rt = createRuntime({ directory: dir });
  try {
    (await rt.createAgent(host)).openSession(session.id);
    await rt.close();
    const initial = sqlite(dir);
    const data = initial.read(session.id);
    initial.close();
    if (!data) throw Error('missing session');
    enqueue(
      data,
      { key: 'k', runId: 'r', state: 'queued', kind: 'turn', text: 'old' },
      { limits, price, definition },
      1,
    );
    const run = data.runs[0],
      input = data.inputs[0];
    if (!run || !input) throw Error('missing turn');
    run.view.state = 'completed';
    input.state = 'claimed';
    const message = { role: 'user' as const, content: '界'.repeat(60000) };
    data.history = Array.from({ length: 94 }, () => ({ runId: 'r', message }));
    const body = JSON.stringify(data);
    expect(body.length).toBeLessThan(16 * 1024 * 1024);
    expect(Buffer.byteLength(body)).toBeGreaterThan(16 * 1024 * 1024);
    const meta = JSON.stringify({
      session: data.session,
      version: 1,
      seq: data.seq,
      fingerprint: createHash('sha256').update(body).digest('hex'),
    });
    const legacy = new DatabaseSync(join(dir, 'runtime.sqlite'));
    try {
      legacy.prepare('UPDATE sessions SET meta=?, body=? WHERE id=?').run(meta, body, session.id);
    } finally {
      legacy.close();
    }
    const store = sqlite(dir);
    try {
      const changed = store.read(session.id);
      if (!changed) throw Error('missing journal');
      changed.session.generation++;
      changed.session.revision++;
      const entry = changed.history[0];
      if (!entry) throw Error('missing entry');
      entry.message.content = 'x' + entry.message.content.slice(1);
      expect(() => store.commit(changed, 0, [])).toThrow('LIMIT');
      expect(store.read(session.id)?.session.revision).toBe(0);
    } finally {
      store.close();
    }
    rt = createRuntime({ directory: dir });
    const reopened = (await rt.createAgent(host)).openSession(session.id);
    expect(reopened.getRun('r').state).toBe('completed');
    expect(() => reopened.submit('more text', 'blocked')).toThrow('LIMIT');
    reopened.clearSession();
    expect((await reopened.inspect(reopened.submit('clean', 'next'))).answer).toBe('ok');
    await rt.close();
    const checked = sqlite(dir);
    try {
      const saved = checked.read(session.id);
      expect(saved?.session.generation).toBe(2);
      expect(saved?.history.map((h) => h.message.content)).toEqual(['clean', 'ok']);
    } finally {
      checked.close();
    }
  } finally {
    await rt.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test('SQLite reopens a queued long steer and rejects an inconsistent projection', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rt-steer-'));
  let store = sqlite(dir);
  try {
    const data = fresh(session, 'bind');
    const cfg = { limits, price, definition };
    const prefix = '界'.repeat(16384);
    enqueue(data, { key: 'a', runId: 'r', kind: 'turn', text: 'begin', state: 'queued' }, cfg, 1);
    enqueue(
      data,
      { key: 'b', runId: 'r', kind: 'steer', text: prefix, state: 'queued' },
      cfg,
      1,
      prefix + '终',
    );
    const corrupt = structuredClone(data);
    const input = corrupt.inputs.at(-1);
    if (!input) throw Error();
    input.state = 'claimed';
    expect(() => store.create(corrupt)).toThrow('CORRUPT');
    input.state = 'queued';
    input.text = 'tampered';
    expect(() => store.create(corrupt)).toThrow('CORRUPT');
    store.create(data);
    store.close();
    store = sqlite(dir);
    expect(store.read(session.id)).toEqual(data);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

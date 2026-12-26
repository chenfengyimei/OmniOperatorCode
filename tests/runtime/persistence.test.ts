import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { test, expect } from 'vitest';
import { memory, sqlite } from '@omnioperator/rt-persistence';
import { Book, enqueue, fresh } from '@omnioperator/rt-session';
import { session, limits, price, definition } from './fixtures.ts';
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

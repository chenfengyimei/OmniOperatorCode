import { test, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { withTempDirectory } from '@omnioperator/testing';
import { openJournal } from '@omnioperator/product-store';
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

import { spawnSync } from 'node:child_process';
import { linkSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { withTempDirectory } from '@omnioperator/testing';
import { expect, test } from 'vitest';

const initialize = `
  PRAGMA journal_mode=DELETE;
  PRAGMA synchronous=FULL;
  PRAGMA locking_mode=EXCLUSIVE;
  BEGIN EXCLUSIVE;
  CREATE TABLE sample(id INTEGER PRIMARY KEY, data BLOB);
  INSERT INTO sample VALUES(1, x'01');
  PRAGMA user_version=1;
  COMMIT;
`;

function runChild(path: string, body: string) {
  const script = `
    import { DatabaseSync } from 'node:sqlite';
    import { writeSync } from 'node:fs';
    const db = new DatabaseSync(process.argv[1], {timeout:0});
    ${body}
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, path], {
    encoding: 'utf8',
    timeout: 10000,
  });
  expect(result.error).toBeUndefined();
  return result;
}

function assertBusy(path: string) {
  const child = runChild(
    path,
    `
    try {
      db.exec('BEGIN EXCLUSIVE; INSERT INTO sample VALUES(2, NULL); COMMIT;');
    } catch (error) {
      if (error.errcode !== 5) throw error;
      writeSync(1, 'SQLITE_BUSY');
    } finally {
      db.close();
    }
  `,
  );
  expect(child.status, child.stderr).toBe(0);
  expect(child.stdout).toBe('SQLITE_BUSY');
}

test('the exclusive owner keeps its lock between commits, including against a second file name', () =>
  withTempDirectory((dir) => {
    const path = join(dir, '数据.db');
    const alias = join(dir, 'alias.db');
    const db = new DatabaseSync(path);
    try {
      db.exec(initialize);
      expect(db.prepare('PRAGMA locking_mode').get()).toEqual({ locking_mode: 'exclusive' });
      expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'delete' });
      expect(db.prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 2 });
      assertBusy(path);
      linkSync(path, alias);
      assertBusy(alias);
      db.exec('INSERT INTO sample VALUES(2,NULL)');
    } finally {
      db.close();
    }
    const next = runChild(
      path,
      'db.exec("BEGIN EXCLUSIVE; INSERT INTO sample VALUES(3,NULL); COMMIT;"); db.close();',
    );
    expect(next.status, next.stderr).toBe(0);
  }));

test('after a forced exit, reopening twice keeps only the committed rows', () =>
  withTempDirectory((dir) => {
    const path = join(dir, 'crash.db');
    const child = runChild(
      path,
      `
      db.exec(${JSON.stringify(initialize)});
      db.exec("PRAGMA cache_size=4; BEGIN EXCLUSIVE; DELETE FROM sample; INSERT INTO sample VALUES(2, zeroblob(1000000));");
      writeSync(1, 'pending');
      process.kill(process.pid,'SIGKILL');
    `,
    );
    expect(child.stdout, child.stderr).toBe('pending');
    if (process.platform === 'win32') expect(child.status).toBe(1);
    else expect(child.signal).toBe('SIGKILL');
    expect(statSync(`${path}-journal`).size).toBeGreaterThan(512);
    for (let attempt = 0; attempt < 2; attempt++) {
      const db = new DatabaseSync(path, { timeout: 0 });
      try {
        db.exec('BEGIN EXCLUSIVE;');
        expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
        expect(db.prepare('SELECT id, hex(data) AS data FROM sample').all()).toEqual([{ id: 1, data: '01' }]);
        db.exec('COMMIT;');
      } finally {
        db.close();
      }
    }
  }));

test('a late constraint violation rolls back prior writes and DDL in the same transaction', () =>
  withTempDirectory((dir) => {
    const db = new DatabaseSync(join(dir, 'tx.db'));
    try {
      db.exec(initialize);
      db.exec('BEGIN; INSERT INTO sample VALUES(2, NULL); CREATE TABLE marker(id INTEGER);');
      expect(() => db.exec('INSERT INTO sample VALUES(1,NULL)')).toThrow(/UNIQUE/);
      db.exec('ROLLBACK');
      expect(db.prepare('SELECT id FROM sample').all()).toEqual([{ id: 1 }]);
      expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='marker'").all()).toEqual([]);
    } finally {
      db.close();
    }
  }));

test('migration on a copy can roll back data and version before switching a closed file', () =>
  withTempDirectory((dir) => {
    const original = join(dir, 'v1.db');
    const candidate = join(dir, 'v2.db');
    const marker = join(dir, 'active');
    const pending = join(dir, 'next');
    writeFileSync(marker, 'v1.db');
    const db = new DatabaseSync(original);
    try {
      db.exec(initialize);
      db.prepare('VACUUM INTO ?').run(candidate);
      const copy = new DatabaseSync(candidate);
      try {
        const migration = 'BEGIN; ALTER TABLE sample ADD COLUMN tag TEXT; PRAGMA user_version=2;';
        copy.exec(migration);
        expect(() => copy.exec('INSERT INTO sample(id) VALUES(1)')).toThrow(/UNIQUE/);
        copy.exec('ROLLBACK');
        expect(copy.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 });
        expect(
          copy
            .prepare('SELECT * FROM sample')
            .columns()
            .map((col) => col.name),
        ).toEqual(['id', 'data']);
        expect(readFileSync(marker, 'utf8')).toBe('v1.db');
        copy.exec(`${migration} UPDATE sample SET tag='verified'; COMMIT;`);
        expect(copy.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
      } finally {
        copy.close();
      }
      expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 });
      writeFileSync(pending, 'v2.db');
      expect(readFileSync(marker, 'utf8')).toBe('v1.db');
      renameSync(pending, marker);
      const active = new DatabaseSync(join(dir, readFileSync(marker, 'utf8')), { readOnly: true });
      try {
        expect(active.prepare('PRAGMA user_version').get()).toEqual({ user_version: 2 });
        expect(active.prepare('SELECT id,tag FROM sample').all()).toEqual([{ id: 1, tag: 'verified' }]);
      } finally {
        active.close();
      }
    } finally {
      db.close();
    }
  }));

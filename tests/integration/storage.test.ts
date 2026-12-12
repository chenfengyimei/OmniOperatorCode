import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { createKernel } from '@omnioperator/composition';
import { linkSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openSQLite } from '@omnioperator/storage';
import { LocalPaths, platformInfo, systemIds } from '@omnioperator/platform';
import { configuration } from '@omnioperator/services';
import { Diagnostics } from '@omnioperator/diagnostics';
import type * as P from '@omnioperator/protocols';
import {
  fixtures,
  ManualClock,
  status,
  storeContracts,
  testRecordKey,
  unwrap,
  withTempDirectory,
} from '@omnioperator/testing';
const clock = new ManualClock();
for (const test of storeContracts())
  it('SQLite ' + test.name, () =>
    withTempDirectory(async (dir) => {
      const store = unwrap(openSQLite(join(dir, 'test.db'), clock, 'boot', 'db'));
      const key = testRecordKey();
      try {
        await test.run({ store, state: store.stateFor(key), key });
      } finally {
        unwrap(await store.close());
      }
    }),
  );
it('K09 a second writer is refused between commits, snapshots and store identity survive restart', () =>
  withTempDirectory(async (dir) => {
    const path = join(dir, 'test.db'),
      key = testRecordKey();
    const db = unwrap(openSQLite(path, clock, 'boot', 'db'));
    try {
      unwrap(await db.write((t) => db.stateFor(key).put(t, key, 0, { count: 42 })));
      expect(status(openSQLite(path, clock, 'second', 'second'))).toBe('BUSY');
    } finally {
      unwrap(await db.close());
    }
    const reopened = unwrap(openSQLite(path, clock, 'second', 'ignored'));
    expect(reopened.info).toMatchObject({ bootId: 'second', sequence: 1, storeId: 'db', wallHigh: 1000 });
    expect(unwrap(await reopened.read((t) => reopened.stateFor(key).read(t, key)))?.value).toEqual({
      count: 42,
    });
    unwrap(await reopened.close());
  }));
it.each([0, 2])('K09 keeps unknown nonempty format %i byte-for-byte', (version) =>
  withTempDirectory((dir) => {
    const path = join(dir, 'test.db');
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE other (data TEXT);PRAGMA user_version=' + version);
    db.close();
    const before = readFileSync(path);
    expect(status(openSQLite(path, clock, 'boot', 'db'))).toBe('VERSION');
    expect(readFileSync(path)).toEqual(before);
  }),
);
it('K07 validates every layer and tracks origin without raising privileges', () => {
  const config = unwrap(configuration.resolveConfig({ leaseMs: 800 }, { leaseMs: 900 }));
  expect(config.origins.leaseMs).toBe('instance');
  expect(Object.isFrozen(config.values)).toBe(true);
  expect(unwrap(configuration.resolveConfig({ leaseMs: 900 }, {}, config)).revision).toBe(1);
  expect(unwrap(configuration.resolveConfig({}, {}, config)).revision).toBe(2);
  expect(status(configuration.resolveConfig({ leaseMs: 5 }, { leaseMs: 900 }))).toBe('INVALID');
  expect(status(configuration.resolveConfig({ backend: 'trust' } as unknown as P.Settings))).toBe('INVALID');
});
it('K08 keeps diagnostic failures and unregistered fields out of output', async () => {
  const records: P.Diagnostic[] = [];
  const log = new Diagnostics(
    clock,
    () => true,
    (row) => {
      records.push(row);
      throw new Error('sink');
    },
  );
  const valid = { ...fixtures().Diagnostic, event: 'startup' };
  log.emit({ ...valid, secret: 'private' } as P.Diagnostic);
  log.emit({ ...valid, event: 'private' });
  for (let n = 0; n < 1025; n++) log.emit(valid);
  await log.close();
  expect(records).toHaveLength(1024);
  expect(JSON.stringify(records)).not.toContain('private');
  expect(unwrap(log.snapshot({} as P.Admin<'diagnostics'>))[0]?.value).toBe(1027);
});
it('P20 checks the host root and rejects forged path references', () =>
  withTempDirectory((dir) => {
    const policy = new LocalPaths(),
      root = unwrap(policy.open(dir));
    const ref = unwrap(policy.resolveLocal(root, ['kernel.db']));
    expect(unwrap(policy.path(ref))).toContain('kernel.db');
    expect(status(policy.path({ ...ref }))).toBe('DENIED');
    expect(status(policy.resolveLocal(root, ['..']))).toBe('INVALID');
    expect(unwrap(systemIds.newId())).toMatch(/^[0-9a-f]{32}$/);
    expect(unwrap(platformInfo()).ipc).toBe(false);
  }));

it('K09 creates an exclusive WAL database and preserves an existing format 1 rollback journal', () =>
  withTempDirectory(async (dir) => {
    const path = join(dir, 'mode.db');
    const db = unwrap(openSQLite(path, clock, 'a', 'db'));
    try {
      expect(status(openSQLite(path, clock, 'rival', 'ignored'))).toBe('BUSY');
      unwrap(await db.write((t) => db.stateFor(testRecordKey()).put(t, testRecordKey(), 0, { n: 7 })));
    } finally {
      unwrap(await db.close());
    }
    const sql = new DatabaseSync(path);
    try {
      expect(sql.prepare('PRAGMA journal_mode').get()?.['journal_mode']).toBe('wal');
      expect(sql.prepare('PRAGMA journal_mode=DELETE').get()?.['journal_mode']).toBe('delete');
    } finally {
      sql.close();
    }
    const prior = unwrap(openSQLite(path, clock, 'b', 'ignored'));
    try {
      expect(prior.info.storeId).toBe('db');
      expect(
        unwrap(await prior.read((t) => prior.stateFor(testRecordKey()).read(t, testRecordKey())))?.value,
      ).toEqual({ n: 7 });
      expect(status(openSQLite(path, clock, 'rival', 'ignored'))).toBe('BUSY');
    } finally {
      unwrap(await prior.close());
    }
    const check = new DatabaseSync(path);
    try {
      expect(check.prepare('PRAGMA journal_mode').get()?.['journal_mode']).toBe('delete');
    } finally {
      check.close();
    }
  }));

it('K09 holds the WAL lock between transactions against an independent process', () =>
  withTempDirectory(async (dir) => {
    const path = join(dir, 'shared.db');
    const active = unwrap(openSQLite(path, clock, 'a', 'store'));
    try {
      unwrap(
        await active.write((t) => active.stateFor(testRecordKey()).put(t, testRecordKey(), 0, { n: 1 })),
      );
      const rival = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
        import { DatabaseSync } from 'node:sqlite';
        const db = new DatabaseSync(process.argv[1], {timeout: 0});
        try {
          db.exec('BEGIN EXCLUSIVE;ROLLBACK');
          console.log('acquired');
        } catch (e) {
          if (e.errcode !== 5) throw e;
          console.log('busy');
        } finally {
          db.close();
        }
      `,
          path,
        ],
        { encoding: 'utf8', timeout: 10000 },
      );
      expect(rival.status, rival.stderr).toBe(0);
      expect(rival.stdout.trim()).toBe('busy');
    } finally {
      unwrap(await active.close());
    }
  }));

it('K16 rejects linked SQLite companion files before opening the store', () =>
  withTempDirectory(async (directory) => {
    const other = join(directory, 'other');
    writeFileSync(other, 'unchanged');
    linkSync(other, join(directory, 'kernel.db-wal'));
    const host = createKernel({ storage: { kind: 'sqlite', directory }, principals: [], clock });
    try {
      expect(status(await host.start())).toBe('DENIED');
      expect(readFileSync(other, 'utf8')).toBe('unchanged');
    } finally {
      unwrap(await host.close());
    }
  }));

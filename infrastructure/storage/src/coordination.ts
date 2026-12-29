import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as P from '@omnioperator/protocols';

/** The durable identity used by the K16 resource coordinator. */
export type ResourceLease = {
  readonly key: P.Digest;
  readonly operationId: P.Id;
  readonly bootId: P.Id;
  readonly fence: P.Pos;
  readonly until: P.Time;
};

export interface ResourceCoordinator {
  /** A coordinator is durable only when a restart can observe its held rows. */
  readonly durable: boolean;
  claim(input: ResourceLease): P.Result<void>;
  release(input: Omit<ResourceLease, 'until'>): P.Result<void>;
  inspect(input: Omit<ResourceLease, 'until'>): P.Result<'held' | 'missing' | 'other'>;
  current(key: P.Digest): P.Result<ResourceLease | undefined>;
  next(key: P.Digest): P.Result<P.Pos>;
  watch?(listener: () => void): () => void;
  close(): P.Result<void>;
}

const valid = (input: Omit<ResourceLease, 'until'> | ResourceLease) =>
  P.validate('Digest', input.key).ok &&
  P.validate('Id', input.operationId).ok &&
  P.validate('Id', input.bootId).ok &&
  P.validate('Pos', input.fence).ok &&
  ('until' in input ? P.validate('Time', input.until).ok : true);

const owner = (input: Omit<ResourceLease, 'until'>) =>
  JSON.stringify([input.operationId, input.bootId, input.fence]);

function failure(error: unknown): P.Result<never> {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  const errcode = error && typeof error === 'object' && 'errcode' in error ? error.errcode : undefined;
  return P.fail(
    code === 5 ||
      code === 6 ||
      errcode === 5 ||
      errcode === 6 ||
      code === 'SQLITE_BUSY' ||
      code === 'SQLITE_LOCKED'
      ? 'BUSY'
      : 'UNAVAILABLE',
  );
}

// Directory events include unrelated files and transient journal names. On
// Windows they can also abort libuv before JS can catch a watcher error.
// data_version is comparable only on this connection, across external commits.
function ledgerNotifications(database: DatabaseSync) {
  const query = database.prepare('PRAGMA data_version');
  const listeners = new Set<() => void>();
  let timer: NodeJS.Timeout | undefined;
  let contended = false;
  const version = () => {
    try {
      return query.get()?.['data_version'];
    } catch {
      // A locked reader must compare again after the lock clears.
      return undefined;
    }
  };
  const notify = () => {
    for (const listener of [...listeners]) {
      if (!listeners.has(listener)) continue;
      try {
        listener();
      } catch {
        // Only a wakeup hint. The kernel still has to acquire the lease.
      }
    }
  };
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
    listeners.clear();
    contended = false;
  };
  return {
    notify,
    stop,
    admissionFailure(error: unknown) {
      const result = failure(error);
      // BEGIN IMMEDIATE can fail even without a held lease. A rollback
      // won't change data_version, so wake that waiter independently.
      if (!result.ok && result.error.code === 'BUSY') contended = true;
      return result;
    },
    subscribe(listener: () => void) {
      const subscription = () => listener();
      listeners.add(subscription);
      if (!timer) {
        let last = version();
        timer = setInterval(() => {
          const current = version();
          if (current === undefined || (current === last && !contended)) return;
          last = current;
          contended = false;
          notify();
        }, 100).unref();
      }
      return () => {
        listeners.delete(subscription);
        if (!listeners.size) stop();
      };
    },
  };
}

/**
 * Open the single durable coordination ledger used by trusted K16 hosts.
 * The directory is supplied by the trusted host and must already exist.
 * Held rows are never expired automatically. They are released only by the
 * matching operation, boot and fence, which keeps an uncertain write blocked.
 */
export function createResourceCoordinator(directory: string): P.Result<ResourceCoordinator> {
  if (typeof directory !== 'string' || !isAbsolute(directory)) return P.fail('INVALID');
  let db: DatabaseSync | undefined;
  try {
    const root = realpathSync(directory);
    if (!statSync(root).isDirectory()) return P.fail('INVALID');
    db = new DatabaseSync(join(root, 'k12-resources.db'), { timeout: 0, allowExtension: false });
    const database = db;
    database.exec(
      'PRAGMA trusted_schema=OFF;PRAGMA synchronous=FULL;PRAGMA busy_timeout=0;' +
        'CREATE TABLE IF NOT EXISTS leases (' +
        'resource TEXT PRIMARY KEY NOT NULL,' +
        'owner TEXT NOT NULL,' +
        'operation TEXT NOT NULL,' +
        'boot TEXT NOT NULL,' +
        'fence INTEGER NOT NULL,' +
        'until INTEGER NOT NULL' +
        ') STRICT;' +
        'CREATE TABLE IF NOT EXISTS counters (' +
        'resource TEXT PRIMARY KEY NOT NULL,' +
        'fence INTEGER NOT NULL' +
        ') STRICT',
    );
    let closed = false;
    const notifications = ledgerNotifications(database);
    const active = () => {
      if (closed) return P.fail('CLOSED');
      return P.ok(undefined);
    };
    const coordinator: ResourceCoordinator = {
      durable: true,
      claim(input) {
        if (!valid(input)) return P.fail('INVALID');
        const ready = active();
        if (!ready.ok) return ready;
        const expected = owner(input);
        try {
          database.exec('BEGIN IMMEDIATE');
          const current = database.prepare('SELECT owner FROM leases WHERE resource=?').get(input.key) as
            | { owner?: string }
            | undefined;
          if (current?.owner !== undefined) {
            database.exec('ROLLBACK');
            return P.fail(current.owner === expected ? 'CONFLICT' : 'BUSY');
          }
          const high = database.prepare('SELECT fence FROM counters WHERE resource=?').get(input.key) as
            | { fence?: number }
            | undefined;
          if (input.fence <= (high?.fence ?? 0)) {
            database.exec('ROLLBACK');
            return P.fail('STALE');
          }
          database
            .prepare('INSERT INTO leases(resource,owner,operation,boot,fence,until) VALUES (?,?,?,?,?,?)')
            .run(input.key, expected, input.operationId, input.bootId, input.fence, input.until);
          database
            .prepare(
              'INSERT INTO counters(resource,fence) VALUES (?,?) ON CONFLICT(resource) DO UPDATE SET fence=excluded.fence',
            )
            .run(input.key, input.fence);
          database.exec('COMMIT');
          notifications.notify();
          return P.ok(undefined);
        } catch (error) {
          try {
            database.exec('ROLLBACK');
          } catch {
            // The database remains the source of truth. The caller fails closed.
          }
          return notifications.admissionFailure(error);
        }
      },
      release(input) {
        if (!valid(input)) return P.fail('INVALID');
        const ready = active();
        if (!ready.ok) return ready;
        const expected = owner(input);
        try {
          database.exec('BEGIN IMMEDIATE');
          const current = database.prepare('SELECT owner FROM leases WHERE resource=?').get(input.key) as
            | { owner?: string }
            | undefined;
          if (!current) {
            database.exec('COMMIT');
            return P.ok(undefined);
          }
          if (current.owner !== expected) {
            database.exec('ROLLBACK');
            return P.fail('STALE');
          }
          database.prepare('DELETE FROM leases WHERE resource=? AND owner=?').run(input.key, expected);
          database.exec('COMMIT');
          notifications.notify();
          return P.ok(undefined);
        } catch (error) {
          try {
            database.exec('ROLLBACK');
          } catch {
            // The database remains the source of truth. The caller fails closed.
          }
          return failure(error);
        }
      },
      inspect(input) {
        if (!valid(input)) return P.fail('INVALID');
        const ready = active();
        if (!ready.ok) return ready;
        try {
          const current = database.prepare('SELECT owner FROM leases WHERE resource=?').get(input.key) as
            | { owner?: string }
            | undefined;
          if (!current) return P.ok('missing');
          return P.ok(current.owner === owner(input) ? 'held' : 'other');
        } catch (error) {
          return failure(error);
        }
      },
      current(key) {
        if (!P.validate('Digest', key).ok) return P.fail('INVALID');
        const ready = active();
        if (!ready.ok) return ready;
        try {
          const row = database
            .prepare('SELECT resource,operation,boot,fence,until FROM leases WHERE resource=?')
            .get(key) as
            | { resource?: string; operation?: string; boot?: string; fence?: number; until?: number }
            | undefined;
          if (
            !row?.resource ||
            !row.operation ||
            !row.boot ||
            row.fence === undefined ||
            row.until === undefined
          )
            return P.ok(undefined);
          const value = {
            key: row.resource,
            operationId: row.operation,
            bootId: row.boot,
            fence: row.fence,
            until: row.until,
          };
          if (!valid(value) || value.key !== key) return P.fail('UNAVAILABLE');
          return P.ok(value);
        } catch (error) {
          return failure(error);
        }
      },
      next(key) {
        if (!P.validate('Digest', key).ok) return P.fail('INVALID');
        const ready = active();
        if (!ready.ok) return ready;
        try {
          const row = database.prepare('SELECT fence FROM counters WHERE resource=?').get(key) as
            | { fence?: number }
            | undefined;
          const next = (row?.fence ?? 0) + 1;
          return Number.isSafeInteger(next) ? P.ok(next) : P.fail('LIMIT');
        } catch (error) {
          return notifications.admissionFailure(error);
        }
      },
      close() {
        if (closed) return P.ok(undefined);
        try {
          notifications.stop();
          database.close();
          closed = true;
          return P.ok(undefined);
        } catch (error) {
          return failure(error);
        }
      },
      watch(listener) {
        if (closed) return () => {};
        return notifications.subscribe(listener);
      },
    };
    return P.ok(Object.freeze(coordinator));
  } catch (error) {
    try {
      db?.close();
    } catch {
      // Preserve the original failure.
    }
    return failure(error);
  }
}

/** In-memory coordinator for isolated unit tests. It is deliberately not accepted by K16. */
export function createMemoryResourceCoordinator(): ResourceCoordinator {
  const held = new Map<string, string>();
  const fences = new Map<string, number>();
  const listeners = new Set<() => void>();
  let closed = false;
  const check = () => (closed ? P.fail('CLOSED') : P.ok(undefined));
  return Object.freeze({
    durable: false,
    claim(input: ResourceLease) {
      if (!valid(input)) return P.fail('INVALID');
      const ready = check();
      if (!ready.ok) return ready;
      const expected = owner(input);
      const current = held.get(input.key);
      if (current !== undefined) return P.fail(current === expected ? 'CONFLICT' : 'BUSY');
      const high = fences.get(input.key) ?? 0;
      if (input.fence <= high) return P.fail('STALE');
      fences.set(input.key, input.fence);
      held.set(input.key, expected);
      return P.ok(undefined);
    },
    release(input: Omit<ResourceLease, 'until'>) {
      if (!valid(input)) return P.fail('INVALID');
      const ready = check();
      if (!ready.ok) return ready;
      const current = held.get(input.key);
      if (current === undefined) return P.ok(undefined);
      if (current !== owner(input)) return P.fail('STALE');
      held.delete(input.key);
      for (const listener of listeners) listener();
      return P.ok(undefined);
    },
    inspect(input: Omit<ResourceLease, 'until'>) {
      if (!valid(input)) return P.fail('INVALID');
      const ready = check();
      if (!ready.ok) return ready;
      const current = held.get(input.key);
      const state: 'held' | 'missing' | 'other' =
        current === undefined ? 'missing' : current === owner(input) ? 'held' : 'other';
      return P.ok(state);
    },
    current(key: P.Digest) {
      if (!P.validate('Digest', key).ok) return P.fail('INVALID');
      const current = held.get(key);
      if (!current) return P.ok(undefined);
      const [operationId, bootId, fence] = JSON.parse(current) as [string, string, number];
      return P.ok({ key, operationId, bootId, fence, until: Number.MAX_SAFE_INTEGER });
    },
    next(key: P.Digest) {
      if (!P.validate('Digest', key).ok) return P.fail('INVALID');
      const next = (fences.get(key) ?? 0) + 1;
      return Number.isSafeInteger(next) ? P.ok(next) : P.fail('LIMIT');
    },
    watch(listener: () => void) {
      if (closed) return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      closed = true;
      listeners.clear();
      return P.ok(undefined);
    },
  });
}

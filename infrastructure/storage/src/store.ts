import * as P from '@omnioperator/protocols';

// Rows never escape the synchronous work unit. Values cross the driver boundary as encoded copies.
export interface Driver {
  begin(write: boolean): void;
  get(table: string, key: string): string | undefined;
  all(table: string): [string, string][];
  put(table: string, key: string, value: string): void;
  remove(table: string, key: string): void;
  commit(): void;
  rollback(): void;
  close(): void;
}
export interface Rows {
  readonly sequence: number;
  readonly wall: number;
  get(table: string, key: string): string | undefined;
  all(table: string): [string, string][];
  put(table: string, key: string, value: string): void;
  remove(table: string, key: string): void;
}
type Scope = Pick<P.RecordKey, 'spaceId' | 'owner'>;
type Context = { rows: Rows; write: boolean; token: P.Tx };
const txToken = () =>
  Object.freeze({
    toJSON() {
      throw new Error('private transaction');
    },
  }) as unknown as P.Tx;
const bucket = (k: Scope) => JSON.stringify(['state', k.spaceId, k.owner]);
const copy = (raw: string | undefined) =>
  raw === undefined ? P.ok(undefined) : P.validate('Snapshot', JSON.parse(raw));
export class LocalStore implements P.Store {
  readonly #driver: Driver;
  readonly #clock: P.Clock;
  #info: P.StoreInfo;
  #active: Context | undefined;
  #closed = false;
  #uncertain = false;
  get info() {
    return Object.freeze({ ...this.#info });
  }
  constructor(driver: Driver, clock: P.Clock, info: P.StoreInfo) {
    this.#driver = driver;
    this.#clock = clock;
    this.#info = info;
  }
  atomic<T>(write: boolean, fn: (rows: Rows, token: P.Tx) => P.Result<T>): P.Result<T> {
    if (this.#closed) return P.fail('CLOSED');
    if (this.#active) return P.fail('BUSY');
    if (this.#uncertain) return P.fail('UNKNOWN');
    const sequence = this.#info.sequence + Number(write);
    if (!Number.isSafeInteger(sequence)) return P.fail('LIMIT');
    const driver = this.#driver;
    const token = txToken();
    let committing = false,
      begun = false;
    try {
      const sample = this.#clock.sample();
      const wall =
        sample.trusted && Number.isSafeInteger(sample.wallMs)
          ? Math.max(this.#info.wallHigh, sample.wallMs)
          : this.#info.wallHigh;
      const check = (mutating = false) => {
        if (this.#active?.token !== token || (mutating && !write)) throw new Error('invalid transaction');
      };
      const rows: Rows = {
        sequence,
        wall,
        get: (table, key) => {
          check();
          return driver.get(table, key);
        },
        all: (table) => {
          check();
          return driver.all(table);
        },
        put: (table, key, value) => {
          check(true);
          driver.put(table, key, value);
        },
        remove: (table, key) => {
          check(true);
          driver.remove(table, key);
        },
      };
      driver.begin(write);
      begun = true;
      this.#active = { rows, token, write };
      const result = fn(rows, token);
      this.#active = undefined;
      if (!result || typeof result.ok !== 'boolean') {
        driver.rollback();
        return P.fail('INVALID');
      }
      if (!result.ok) {
        driver.rollback();
        return result;
      }
      const info = { ...this.#info, sequence, wallHigh: wall };
      if (write) driver.put('meta', 'store', JSON.stringify(info));
      committing = true;
      driver.commit();
      if (write) this.#info = info;
      return result;
    } catch {
      if (begun) {
        try {
          driver.rollback();
        } catch {
          this.#uncertain = true;
        }
      }
      if (committing) this.#uncertain = true;
      return P.fail(this.#uncertain ? 'UNKNOWN' : 'UNAVAILABLE');
    } finally {
      this.#active = undefined;
    }
  }
  async write<T>(fn: P.Work<T>) {
    return this.atomic(true, (_, t) => fn(t));
  }
  async read<T>(fn: P.Work<T>) {
    return this.atomic(false, (_, t) => fn(t));
  }
  stateFor(scope: Scope): P.State {
    const { owner, spaceId } = scope;
    const read = (t: P.Tx, k: P.RecordKey) => {
      if (!this.#active || t !== this.#active.token) return P.fail('STALE');
      const key = P.validate('RecordKey', k);
      if (!key.ok) return key;
      if (key.value.owner !== owner || key.value.spaceId !== spaceId) return P.fail('DENIED');
      return copy(this.#active.rows.get(bucket(key.value), key.value.id));
    };
    const save = (t: P.Tx, k: P.RecordKey, expected: number, value?: P.JsonObject): P.Result<P.Snapshot> => {
      const key = P.validate('RecordKey', k);
      if (!key.ok) return key;
      const old = read(t, key.value);
      if (!old.ok) return old;
      if (!this.#active?.write) return P.fail('DENIED');
      if (!P.validate('Nat', expected).ok) return P.fail('INVALID');
      if (old.value?.deleted || (expected === 0 && old.value)) return P.fail('CONFLICT');
      if ((old.value?.revision ?? 0) !== expected || (!old.value && value === undefined))
        return P.fail('STALE');
      if (!Number.isSafeInteger(expected + 1)) return P.fail('LIMIT');
      const result = P.validate('Snapshot', {
        key: key.value,
        revision: expected + 1,
        updatedAt: this.#active.rows.wall,
        deleted: value === undefined,
        ...(value === undefined ? {} : { value }),
      });
      if (result.ok) this.#active.rows.put(bucket(key.value), key.value.id, JSON.stringify(result.value));
      return result;
    };
    return {
      read,
      put: (t, k, n, v) => (v === undefined ? P.fail('INVALID') : save(t, k, n, v)),
      remove: (t, k, n) => save(t, k, n),
    };
  }
  scan(t: P.Tx, scope: Scope, limit: number, after?: string): P.Result<P.Page> {
    if (!this.#active || this.#active.token !== t) return P.fail('STALE');
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !P.validate('RecordKey', { spaceId: scope?.spaceId, owner: scope?.owner, id: after ?? 'start' }).ok
    )
      return P.fail('INVALID');
    const items: P.Snapshot[] = [];
    for (const [id, raw] of this.#active.rows.all(bucket(scope))) {
      if (after !== undefined && id <= after) continue;
      const item = copy(raw);
      if (!item.ok) return item;
      if (!item.value) continue;
      if (items.length === limit || !P.canonicalize({ items: [...items, item.value], next: id }).ok) {
        const next = items.at(-1)?.key.id;
        return next ? P.ok({ items, next }) : P.fail('LIMIT');
      }
      items.push(item.value);
    }
    return P.ok({ items });
  }
  async close(): P.Reply<void> {
    if (this.#active) return P.fail('BUSY');
    if (!this.#closed) {
      try {
        this.#driver.close();
        this.#closed = true;
      } catch {
        return P.fail('UNAVAILABLE');
      }
    }
    return P.ok(undefined);
  }
}

export function openMemory(clock: P.Clock, bootId: string, storeId = bootId): P.Result<LocalStore> {
  const info = P.validate('StoreInfo', { storeId, bootId, format: 1, sequence: 0, wallHigh: 0 });
  if (!info.ok) return info;
  const data = new Map<string, Map<string, string>>();
  const staged = new Map<string, Map<string, string>>();
  function writable(table: string) {
    let tableData = staged.get(table);
    if (!tableData) {
      tableData = new Map(data.get(table));
      staged.set(table, tableData);
    }
    return tableData;
  }
  const source = (table: string) => staged.get(table) ?? data.get(table);
  const driver: Driver = {
    begin() {
      staged.clear();
    },
    get: (table, key) => source(table)?.get(key),
    all: (table) => [...(source(table) ?? [])].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    put(table, key, value) {
      writable(table).set(key, value);
    },
    remove(table, key) {
      writable(table).delete(key);
    },
    commit() {
      for (const [name, rows] of staged) data.set(name, rows);
      staged.clear();
    },
    rollback() {
      staged.clear();
    },
    close() {
      data.clear();
      staged.clear();
    },
  };
  return P.ok(new LocalStore(driver, clock, info.value));
}

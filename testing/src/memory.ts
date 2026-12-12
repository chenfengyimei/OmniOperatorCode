import {
  type State,
  type Store,
  type Snapshot,
  type Tx,
  type Work,
  type Result,
  type RecordKey,
  type JsonObject,
  type Clock,
  fail,
  ok,
  validate,
} from '@omnioperator/protocols';
import { localRef } from './controls.js';
import { fixtures } from './fixtures.js';

type Rows = Map<string, Snapshot>;
const rowId = (key: RecordKey) => JSON.stringify([key.spaceId, key.owner, key.id]);

// Synchronous, single-process transaction double. Never holds an external callback across an await.
export class MemoryStore implements Store {
  #rows: Rows = new Map();
  #info = fixtures().StoreInfo;
  #current: { token: Tx; rows: Rows; write: boolean } | undefined;
  #closed = false;
  #clock: Clock;
  constructor(clock: Clock) {
    this.#clock = clock;
  }
  get info() {
    return Object.freeze({ ...this.#info });
  }
  async close() {
    if (this.#current) return fail('BUSY');
    this.#closed = true;
    return ok(undefined);
  }
  async read<T>(fn: Work<T>) {
    return this.#run(fn, false);
  }
  async write<T>(fn: Work<T>) {
    return this.#run(fn, true);
  }
  #run<T>(fn: Work<T>, write: boolean): Result<T> {
    if (this.#closed) return fail('CLOSED');
    if (this.#current) return fail('BUSY');
    const token = localRef<Tx>();
    const rows = write ? new Map(this.#rows) : this.#rows;
    this.#current = { token, rows, write };
    try {
      const response = fn(token);
      if (!response || typeof response.ok !== 'boolean') return fail('INVALID');
      if (response.ok && write) {
        if (this.#info.sequence === Number.MAX_SAFE_INTEGER) return fail('LIMIT');
        this.#rows = rows;
        this.#info.sequence++;
      }
      return response;
    } catch {
      return fail('INTERNAL');
    } finally {
      this.#current = undefined;
    }
  }
  #access(tx: Tx, write: boolean): Result<Rows> {
    if (!this.#current || tx !== this.#current.token) return fail('STALE');
    if (write && !this.#current.write) return fail('DENIED');
    return ok(this.#current.rows);
  }
  stateFor(scope: Pick<RecordKey, 'owner' | 'spaceId'>): State {
    const { owner, spaceId } = scope;
    const allowed = (key: RecordKey) => key.owner === owner && key.spaceId === spaceId;
    const change = (tx: Tx, key: RecordKey, expectedRevision: number, next: JsonObject | undefined) => {
      if (!allowed(key)) return fail('DENIED');
      const result = this.#access(tx, true);
      if (!result.ok) return result;
      const rows = result.value;
      const old = rows.get(rowId(key));
      if (old?.deleted) return fail('CONFLICT');
      if ((old?.revision ?? 0) !== expectedRevision) return fail('STALE');
      if (!old && next === undefined) return fail('NOT_FOUND');
      if (expectedRevision === Number.MAX_SAFE_INTEGER) return fail('LIMIT');
      const record = validate('Snapshot', {
        key,
        revision: expectedRevision + 1,
        updatedAt: this.#clock.sample().wallMs,
        ...(next === undefined ? { deleted: true } : { deleted: false, value: next }),
      });
      if (!record.ok) return record;
      rows.set(rowId(key), record.value);
      return ok(structuredClone(record.value));
    };
    return {
      read: (tx, key) => {
        if (!allowed(key)) return fail('DENIED');
        const access = this.#access(tx, false);
        return access.ok ? ok(structuredClone(access.value.get(rowId(key)))) : access;
      },
      put: (tx, key, revision, next) => change(tx, key, revision, next),
      remove: (tx, key, revision) => change(tx, key, revision, undefined),
    };
  }
  scan(tx: Tx, scope: Pick<RecordKey, 'spaceId' | 'owner'>, limit: number, afterId = '') {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return fail('INVALID');
    const access = this.#access(tx, false);
    if (!access.ok) return access;
    const rows = [...access.value.values()]
      .filter(({ key }) => key.spaceId === scope.spaceId && key.owner === scope.owner && key.id > afterId)
      .sort((a, b) => (a.key.id < b.key.id ? -1 : 1));
    const items: Snapshot[] = [];
    let next: string | undefined;
    for (const row of rows) {
      if (items.length === limit || !validate('Json', [...items, row]).ok) {
        next = items.at(-1)?.key.id;
        if (!next) return fail('LIMIT');
        break;
      }
      items.push(structuredClone(row));
    }
    return ok(next ? { items, next } : { items });
  }
}

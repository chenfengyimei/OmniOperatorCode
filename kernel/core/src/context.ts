import * as P from '@omnioperator/protocols';
import type {
  AdminMap,
  AdminRole,
  BackendBinding,
  Database,
  Entry,
  Pending,
  Principal,
  Rows,
} from '@omnioperator/contracts';

class Ref {
  toJSON(): never {
    throw new Error('opaque reference');
  }
}
export const reference = <T extends object>() => Object.freeze(new Ref()) as unknown as T;
class Fault extends Error {
  readonly code: P.Code;
  constructor(code: P.Code) {
    super(code);
    this.code = code;
  }
}
export function requireThat(condition: unknown, code: P.Code = 'INVALID'): asserts condition {
  if (!condition) throw new Fault(code);
}
export function take<T>(result: P.Result<T>): T {
  if (!result.ok) throw new Fault(result.error.code);
  return result.value;
}
export function safe<T>(fn: () => T, trace = 'kernel'): P.Result<T> {
  try {
    return P.ok(fn());
  } catch (error) {
    return P.fail(error instanceof Fault ? error.code : 'INTERNAL', trace);
  }
}
export function checked<K extends keyof P.DataTypes>(name: K, value: unknown) {
  return take(P.validate(name, value));
}
export const hash = (domain: string, value: unknown) => take(P.digest(domain, value));
export const key = (...parts: unknown[]) => JSON.stringify(parts);
export const owner = (s: P.Subject, ...parts: string[]) => key(s.spaceId, s.principalId, ...parts);
export function immutable<T>(item: T): T {
  if (item && typeof item === 'object') {
    for (const v of Object.values(item)) immutable(v);
    Object.freeze(item);
  }
  return item;
}
export class Signal implements P.Signal {
  #listeners = new Set<() => void>();
  #done = false;
  get aborted() {
    return this.#done;
  }
  onCancel(listener: () => void) {
    if (this.aborted) listener();
    else this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  abort() {
    if (this.#done) return;
    this.#done = true;
    for (const fn of this.#listeners) safe(fn);
    this.#listeners.clear();
  }
}
export class Unit {
  readonly rows: Rows;
  readonly token: P.Tx;
  readonly now: number;
  readonly mono: number;
  readonly trace: string;
  readonly after: Array<() => void> = [];
  ordinal = 0;
  constructor(rows: Rows, token: P.Tx, sample: P.ClockSample, trace: string) {
    this.rows = rows;
    this.token = token;
    this.now = Math.max(rows.wall, sample.wallMs);
    this.mono = sample.monoMs;
    this.trace = trace;
  }
  get<T>(table: string, id: string): T | undefined {
    const raw = this.rows.get(table, id);
    return raw === undefined ? undefined : (JSON.parse(raw) as T);
  }
  need<T>(table: string, id: string, code: P.Code = 'NOT_FOUND'): T {
    const value = this.get<T>(table, id);
    requireThat(value !== undefined, code);
    return value;
  }
  list<T>(table: string): T[] {
    return this.rows.all(table).map(([, raw]) => JSON.parse(raw) as T);
  }
  set(table: string, id: string, value: unknown) {
    this.rows.put(table, id, JSON.stringify(value));
  }
  insert(table: string, id: string, value: unknown) {
    requireThat(this.rows.get(table, id) === undefined, 'CONFLICT');
    this.set(table, id, value);
  }
}
export interface Hooks {
  audit(t: Unit, space: string, entry: Entry): void;
  attach(t: Unit, op: P.Operation): void;
  settle(t: Unit, op: P.Operation, resolution?: P.Decision['finding']): void;
  checkpoint(t: Unit, p: Pending): void;
  openReview(t: Unit, p: Pending): string;
  late?(t: Unit, p: Pending, outcome: P.Outcome): void;
  blocked(t: Unit, space: string, target: string): boolean;
  claim(t: Unit, p: Pending): P.Lease | undefined;
  validLease(t: Unit, lease: P.Lease): boolean;
  renew(t: Unit, p: Pending): P.Lease;
  fence(t: Unit, p: Pending): void;
  clear(t: Unit, p: Pending, proof?: P.StopProof): void;
  held(t: Unit, id: string): boolean;
  diagnostic(module: string, event: string, code?: P.Code): void;
}
export interface Ports {
  db: Database;
  ids: P.IdSource;
  clock: P.Clock;
  config: P.ConfigSnapshot;
  hooks: Hooks;
  backend?: BackendBinding & { readonly level: P.Attestation['level'] };
}
export class Context {
  readonly ports: Ports;
  readonly admins = new WeakMap<object, Principal>();
  readonly boot: string;
  readonly settings: P.Settings;
  readonly db: Database;
  readonly clock: P.Clock;
  readonly hooks: Hooks;
  admitting = false;
  locked = false;
  timeLost = false;
  #wall = 0;
  #mono = 0;
  #deadlines = new Map<string, number>();
  onBlock = () => {};
  constructor(ports: Ports) {
    this.ports = ports;
    this.db = ports.db;
    this.clock = ports.clock;
    this.hooks = ports.hooks;
    this.boot = this.db.info.bootId;
    this.settings = ports.config.values;
  }
  id() {
    return checked('Id', take(this.ports.ids.newId()));
  }
  unique(t: Unit) {
    for (let i = 0; i <= 3; i++) {
      const id = this.id();
      if (!t.get('allocated', id)) {
        t.insert('allocated', id, true);
        return id;
      }
    }
    return take(P.fail('CONFLICT'));
  }
  issue<R extends AdminRole>(role: R, who: P.Subject): AdminMap[R] {
    const token = reference<AdminMap[R]>();
    this.admins.set(token, { role, actor: checked('Subject', who) });
    return token;
  }
  admin<R extends AdminRole>(role: R, token: AdminMap[R], space?: string) {
    const p = this.admins.get(token);
    requireThat(p?.role === role && (space === undefined || space === p.actor.spaceId), 'DENIED');
    return p.actor;
  }
  block() {
    if (this.locked) return;
    this.locked = true;
    void Promise.resolve().then(() => this.onBlock());
  }
  sample() {
    const s = this.clock.sample();
    if (
      !s.trusted ||
      s.wallMs < Math.max(this.#wall, this.db.info.wallHigh) ||
      s.monoMs < this.#mono ||
      !P.validate('Time', s.wallMs).ok ||
      !P.validate('Nat', s.monoMs).ok
    ) {
      this.timeLost = true;
      this.block();
    } else {
      this.#wall = s.wallMs;
      this.#mono = s.monoMs;
    }
    return { wallMs: this.#wall, monoMs: this.#mono, trusted: !this.timeLost };
  }
  // Wall deadlines survive reboot. The matching monotonic budget is fixed only within this boot.
  limit(t: Unit, id: string, until: number) {
    const limit = Math.min(this.#deadlines.get(id) ?? Infinity, t.mono + Math.max(0, until - t.now));
    this.#deadlines.set(id, limit);
    return limit;
  }
  expired(t: Unit, id: string, until: number) {
    return t.now >= until || t.mono >= this.limit(t, id, until);
  }
  forget(id: string) {
    this.#deadlines.delete(id);
  }
  ready() {
    requireThat(this.admitting, 'CLOSED');
    requireThat(!this.locked, 'BLOCKED');
  }
  run<T>(write: boolean, work: (t: Unit) => T): P.Result<T> {
    const sample = this.sample();
    const trace = safe(() => this.id());
    if (!trace.ok) return trace;
    const after: Array<() => void> = [];
    const result = this.db.atomic(write, (rows, token) =>
      safe(() => {
        const t = new Unit(rows, token, sample, trace.value);
        const value = work(t);
        after.push(...t.after);
        return value;
      }, trace.value),
    );
    if (result.ok) {
      for (const fn of after) safe(fn);
    } else if (
      (write && result.error.traceId === 'protocol' && result.error.code === 'UNAVAILABLE') ||
      ['AUDIT', 'UNKNOWN', 'INTERNAL'].includes(result.error.code)
    )
      this.block();
    return result;
  }
  access<T>(write: boolean, work: (t: Unit) => T, actor?: P.Subject): P.Result<T> {
    const result = this.run(write, (t) => {
      this.ready();
      return work(t);
    });
    if (
      !result.ok &&
      ['DENIED', 'ISOLATION', 'INVALID', 'STALE', 'CONFLICT', 'BLOCKED', 'UNAVAILABLE'].includes(
        result.error.code,
      )
    ) {
      const code = result.error.code;
      const audit = this.run(true, (t) =>
        this.hooks.audit(t, actor?.spaceId ?? 'system', {
          action: 'access',
          decision: 'deny',
          code,
          ...(actor ? { actor } : {}),
        }),
      );
      if (!audit.ok) {
        this.block();
        return P.fail('AUDIT');
      }
    }
    return result;
  }
}

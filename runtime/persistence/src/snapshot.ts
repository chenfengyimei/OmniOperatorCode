import { isProxy } from 'node:util/types';
import { ensure, type Journal, type RuntimeEvent } from '@omnioperator/rt-contracts';

type Row = Record<string, unknown>;

// Only private, previously audited rows may be shared. Inspect every own
// descriptor of the proposal before trusting a value, including old records.
// Field order matters for history digests. Journal lists may exceed RT's
// per-message array limit and are checked separately by the record audit.
function capture(value: unknown, before: unknown, depth: number): unknown {
  if (value === null || typeof value !== 'object') {
    ensure(
      value === null ||
        typeof value === 'boolean' ||
        (typeof value === 'string' && value.isWellFormed()) ||
        (typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0)),
    );
    return value;
  }
  ensure(depth <= 32 && !isProxy(value));
  const proto = Object.getPrototypeOf(value);
  const keys = Reflect.ownKeys(value);
  if (Array.isArray(value)) {
    ensure(proto === Array.prototype && keys.length === value.length + 1);
    const prior = Array.isArray(before) ? before : undefined;
    const result: unknown[] = [];
    let same = prior?.length === value.length;
    for (let i = 0; i < value.length; i++) {
      const field = Object.getOwnPropertyDescriptor(value, i);
      ensure(field?.enumerable && Object.hasOwn(field, 'value'));
      const child = capture(field.value, prior?.[i], depth + 1);
      same &&= child === prior?.[i];
      result.push(child);
    }
    return same ? prior : result;
  }
  ensure(proto === Object.prototype || proto === null);
  const prior = before && typeof before === 'object' && !Array.isArray(before) ? (before as Row) : undefined;
  const names = prior && Object.keys(prior);
  let result: Row | undefined = names?.length === keys.length ? undefined : {};
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    ensure(typeof key === 'string' && key !== '__proto__');
    const field = Object.getOwnPropertyDescriptor(value, key);
    ensure(field?.enumerable && Object.hasOwn(field, 'value'));
    const old = names?.[i] === key ? prior?.[key] : undefined;
    const saved = capture(field.value, old, depth + 1);
    if (!result) {
      if (saved === old) continue;
      result = {};
      for (let j = 0; j < i; j++) {
        const prefix = keys[j] as string;
        result[prefix] = prior?.[prefix];
      }
    }
    result[key] = saved;
  }
  return result ?? prior;
}

// Resolve the CAS target without invoking an accessor before capture.
export function sessionId(data: Journal): string {
  ensure(data && !isProxy(data));
  const session: unknown = Object.getOwnPropertyDescriptor(data, 'session')?.value;
  ensure(session && typeof session === 'object' && !isProxy(session));
  const id: unknown = Object.getOwnPropertyDescriptor(session, 'id')?.value;
  ensure(typeof id === 'string');
  return id;
}

export function snapshot(data: Journal, events: RuntimeEvent[], before?: Journal) {
  ensure(Array.isArray(events));
  return {
    next: capture(data, before, 0) as Journal,
    tail: capture(events, undefined, 0) as RuntimeEvent[],
  };
}

// Storage owns a plain JSON tree. Readers always receive fresh mutable
// objects, including nested usage, tool results and private extension data.
function copy(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(copy);
  const out: Row = { ...value };
  for (const k of Object.keys(out)) {
    const child = out[k];
    if (child && typeof child === 'object') out[k] = copy(child);
  }
  return out;
}
export function detached(data: Journal): Journal {
  return copy(data) as Journal;
}

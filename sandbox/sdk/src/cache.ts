import { fail, ok, validate, type Digest, type Result } from '@omnioperator/protocols';
import type { Evidence, Policy, Prepared } from '@omnioperator/sb-contracts';
import type { Snapshot } from '@omnioperator/sb-policy';

export interface CachePort {
  sha256(bytes: Uint8Array): Digest;
  authorize(fingerprint: Digest, mode: 'read' | 'write'): Result<void>;
}
export interface TaskCache {
  put(proof: Evidence, expected: Digest, bytes: Uint8Array): Result<void>;
  get(prepared: Prepared, expected: Digest): Result<Uint8Array | undefined>;
}

type Scope = { request: Policy; fingerprint: Digest };
export function taskCache(
  port: CachePort,
  limit: number,
  current: (request: Policy) => Snapshot | undefined,
) {
  const prepared = new WeakMap<Prepared, Scope>();
  const completed = new WeakMap<Evidence, Scope>();
  const data = new Map<string, Uint8Array>();
  let used = 0,
    closed = false;
  function access(scope: Scope | undefined, expected: Digest, mode: 'read' | 'write'): Result<string> {
    if (closed) return fail('CLOSED');
    if (!scope || !validate('Digest', expected).ok) return fail('DENIED');
    const live = current(scope.request);
    if (!live || live.fingerprint !== scope.fingerprint) return fail('STALE');
    const allowed = port.authorize(live.fingerprint, mode);
    return allowed.ok ? ok(live.fingerprint + '/' + expected) : allowed;
  }
  const cache: TaskCache = {
    put(proof, expected, bytes) {
      try {
        const key = access(completed.get(proof), expected, 'write');
        if (!key.ok) return key;
        if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > limit)
          return fail('LIMIT');
        const copy = new Uint8Array(bytes);
        if (port.sha256(copy) !== expected) return fail('STALE');
        if (data.has(key.value)) return ok(undefined);
        if (used + copy.byteLength > limit || data.size >= 256) return fail('LIMIT');
        data.set(key.value, copy);
        used += copy.byteLength;
        return ok(undefined);
      } catch {
        return fail('DENIED');
      }
    },
    get(handle, expected) {
      try {
        const key = access(prepared.get(handle), expected, 'read');
        if (!key.ok) return key;
        const found = data.get(key.value);
        if (!found) return ok(undefined);
        if (port.sha256(found) !== expected) return fail('STALE');
        return ok(found.slice());
      } catch {
        return fail('DENIED');
      }
    },
  };
  return {
    cache: Object.freeze(cache),
    prepare(handle: Prepared, request: Policy, fingerprint: Digest) {
      prepared.set(handle, { request: structuredClone(request), fingerprint });
    },
    consume(handle: Prepared) {
      const scope = prepared.get(handle);
      prepared.delete(handle);
      return (proof: Evidence) => {
        if (scope && !closed) completed.set(proof, scope);
      };
    },
    close() {
      closed = true;
      for (const bytes of data.values()) bytes.fill(0);
      data.clear();
    },
  };
}

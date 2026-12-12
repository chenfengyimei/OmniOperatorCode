import * as P from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';
import type { Authority, Snapshot } from '@omnioperator/sb-policy';

export interface Intent {
  subject: P.Subject;
  key: string;
  generation: number;
  assignment: string;
  scope: string;
  timeoutMs: number;
  expires: number;
  args: string[];
}
export interface Registration {
  register(input: Intent): P.Result<P.Request>;
  retire(key: string): void;
}
export type Guard = (intent: Readonly<Intent>) => boolean;
type Item = { intent: Intent; request: P.Request; fingerprint: string; policy: S.Policy };
type Configuration = { allowed: Guard; ready: (r: Registration) => void };
const configs = new WeakMap<object, Configuration>();
export function configure(plan: object, allowed: Guard, ready: Configuration['ready']) {
  configs.set(plan, { allowed, ready });
}
export function takeConfiguration(plan: object) {
  const c = configs.get(plan);
  configs.delete(plan);
  return c;
}
/** Only the trusted host may add a tail to a registered program. No substitution of the executable or entry file. */
export function catalog(c: Configuration, base: Snapshot, seal: string, now: () => number) {
  const entries = new Map<string, Item>(),
    keys = new Map<string, string>();
  function valid(i: Intent) {
    try {
      return now() < i.expires && now() < base.until && c.allowed(structuredClone(i)) === true;
    } catch {
      return false;
    }
  }
  function resolve(binding: unknown) {
    const e = typeof binding === 'string' ? entries.get(binding) : undefined;
    return e && valid(e.intent) ? e : undefined;
  }
  const port: Registration = {
    register(raw) {
      try {
        const i = structuredClone(raw);
        if (
          !P.validate('Subject', i.subject).ok ||
          i.subject.spaceId !== base.spaceId ||
          !P.validate('Id', i.assignment).ok ||
          !P.validate('Id', i.key).ok ||
          !P.validate('Digest', i.scope).ok ||
          !P.validate('Pos', i.generation).ok ||
          !P.validate('Time', i.expires).ok ||
          !Array.isArray(i.args) ||
          !i.args.length ||
          !valid(i)
        )
          return P.fail('DENIED');
        const policy = structuredClone(base.policy);
        policy.program.args.push(...i.args);
        if (!S.validate('sb03', policy).ok) return P.fail('INVALID');
        const h = P.digest('p15.intent.v3', [seal, i]);
        if (!h.ok) return h;
        const old = keys.get(i.key);
        if (old) {
          const row = resolve(old);
          return row && old === h.value ? P.ok(structuredClone(row.request)) : P.fail('CONFLICT');
        }
        if (entries.size >= 128 || keys.size >= 8192) return P.fail('LIMIT');
        const r = P.validate('Request', {
          key: i.key,
          capability: { name: 'sandbox.run', version: '3.0.0', generation: 1 },
          targetId: policy.workspace.targetId,
          args: { binding: h.value },
          isolation: 'isolated',
          timeoutMs: i.timeoutMs,
        });
        if (!r.ok) return r;
        const fp = P.fingerprint(i.subject, r.value);
        if (!fp.ok) return fp;
        keys.set(i.key, h.value);
        entries.set(h.value, { intent: i, request: r.value, fingerprint: fp.value, policy });
        return P.ok(structuredClone(r.value));
      } catch {
        return P.fail('INVALID');
      }
    },
    retire(key) {
      const id = keys.get(key);
      if (id) entries.delete(id);
    },
  };
  return {
    resolve,
    port,
    requests: () => [...entries.values()].filter((x) => valid(x.intent)).map((x) => x.request),
    authority(a: Authority, p: S.Policy): P.Result<Authority> {
      const h = S.policyDigest(p);
      if (!h.ok) return h;
      if (h.value === base.digest) return P.ok(a);
      for (const row of entries.values()) {
        const candidate = S.policyDigest(row.policy);
        if (!candidate.ok || candidate.value !== h.value || !valid(row.intent)) continue;
        const copy = structuredClone(a);
        for (const limit of [copy.host, copy.grant]) {
          if (JSON.stringify(limit.program.args) !== JSON.stringify(base.policy.program.args))
            return P.fail('DENIED');
          limit.program.args = [...p.program.args];
        }
        return P.ok(copy);
      }
      return P.fail('DENIED');
    },
  };
}
export type Catalog = ReturnType<typeof catalog>;

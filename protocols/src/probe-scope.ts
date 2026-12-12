import { catalog } from './probe-catalog.js';
import type { Probe, Request, Attestation } from './generated.js';
import { digest } from './json.js';
import { fail, ok, type Result } from './result.js';

export interface ProbeScope {
  readonly version: '2.0.0';
  readonly bootId: string;
  readonly targetId: string;
  readonly binding: string;
  readonly observedAt: number;
  readonly until: number;
}
// An untrusted JSON value never enters either set. No lookup by user-supplied ID.
const issued = new WeakMap<object, ProbeScope>();
const checked = new WeakMap<object, ProbeScope>();

export function sealProbe(input: Probe, authority: ProbeScope): Result<Probe> {
  const proof = Object.freeze({ ...authority });
  const probe = Object.freeze({ ...input });
  if (proof.version !== '2.0.0') return fail('VERSION');
  if (
    !probe.available ||
    probe.kind !== 'isolated' ||
    !proof.bootId ||
    !proof.targetId ||
    !/^[0-9a-f]{64}$/.test(proof.binding) ||
    !Number.isSafeInteger(proof.observedAt) ||
    proof.observedAt < 0 ||
    !Number.isSafeInteger(proof.until) ||
    proof.until <= proof.observedAt ||
    proof.until - proof.observedAt > 1000
  )
    return fail('ISOLATION');
  issued.set(probe, proof);
  return ok(probe);
}

export function acceptLocalProbe(source: unknown, validated: object) {
  if (!source || typeof source !== 'object') return;
  const stamp = issued.get(source);
  if (!stamp) return;
  issued.delete(source);
  const set = catalog.get(source);
  if (set) catalog.set(validated, set);
  checked.set(Object.freeze(validated), stamp);
}

export function consumeLocalProbe(
  probe: Probe,
  proof: Attestation | undefined,
  request: Request,
  bootId: string,
  now: number,
) {
  const stamp = checked.get(probe);
  checked.delete(probe);
  const set = catalog.get(probe);
  const fp = set ? digest('p15.request.v3', request) : undefined;
  return (
    !!stamp &&
    stamp.bootId === bootId &&
    stamp.observedAt <= now &&
    stamp.until > now &&
    proof?.level === 'isolated' &&
    request.targetId === stamp.targetId &&
    (set ? fp?.ok === true && set.has(fp.value) : request.args?.['binding'] === stamp.binding) &&
    Object.keys(request.args).length === 1
  );
}

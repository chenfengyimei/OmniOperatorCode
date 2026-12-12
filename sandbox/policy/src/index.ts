import { digest, fail, ok, validate, type Result } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';

/** All inputs except the requested policy come from the trusted host. */
export interface Authority {
  readonly host: S.Policy;
  readonly grant: S.Policy;
  readonly registration: S.Workspace;
  readonly inputDigest: string;
  readonly providerIdentity: string;
  readonly bootId: string;
  readonly spaceId: string;
  readonly validUntil: number;
}
export interface Snapshot {
  readonly policy: S.Policy;
  readonly digest: string;
  readonly fingerprint: string;
  readonly bootId: string;
  readonly spaceId: string;
  readonly providerIdentity: string;
  readonly until: number;
}

const includesPath = (roots: string[], path: string) =>
  roots.some((r) => r === '.' || r === path || path.startsWith(r + '/'));
function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}
function equal(left: unknown, right: unknown) {
  const a = digest('sb.binding.v1', left),
    b = digest('sb.binding.v1', right);
  return a.ok && b.ok && a.value === b.value;
}

function narrow(p: S.Policy, max: S.Policy): boolean {
  const prog = p.program,
    allowed = max.program;
  if (
    p.backendId !== max.backendId ||
    p.backendRevision !== max.backendRevision ||
    p.revision !== max.revision ||
    prog.executable !== allowed.executable ||
    prog.executableDigest !== allowed.executableDigest ||
    prog.cwd !== allowed.cwd ||
    !equal(prog.args, allowed.args) ||
    prog.environment.some((k) => !allowed.environment.includes(k))
  )
    return false;
  if (p.network.routes.some((r) => !max.network.routes.some((entry) => equal(r, entry)))) return false;
  for (const ref of p.credentials) {
    const current = max.credentials.find(
      (c) => c.id === ref.id && c.routeId === ref.routeId && c.revision === ref.revision,
    );
    if (!current) return false;
    ref.until = Math.min(ref.until, current.until);
  }
  for (const key of Object.keys(max.budget) as (keyof S.Budget)[]) {
    const ceiling = max.budget[key];
    if (ceiling !== undefined) p.budget[key] = Math.min(ceiling, p.budget[key] ?? ceiling);
  }
  return true;
}
function scope(w: S.Workspace, limit: S.Workspace) {
  if (
    w.identity !== limit.identity ||
    w.revision !== limit.revision ||
    w.targetId !== limit.targetId ||
    w.readable.some((p) => !includesPath(limit.readable, p)) ||
    w.writable.some((p) => !includesPath(limit.writable, p))
  )
    return false;
  w.denied = [...new Set([...w.denied, ...limit.denied])].sort();
  return true;
}
const time = (n: number) => Number.isSafeInteger(n) && n >= 0;

export function compilePolicy(issuer: Authority, request: unknown, now: number): Result<Snapshot> {
  const requested = S.validate('sb03', request),
    host = S.validate('sb03', issuer.host),
    grant = S.validate('sb03', issuer.grant),
    registered = S.validate('sb04', issuer.registration);
  const { spaceId, bootId, inputDigest, providerIdentity, validUntil } = issuer;
  if (!requested.ok || !host.ok || !grant.ok || !registered.ok || !time(now) || !time(validUntil))
    return fail('INVALID');
  if (now >= validUntil) return fail('STALE');
  const p = requested.value,
    w = p.workspace;
  const original = S.policyDigest(p);
  if (
    !original.ok ||
    !validate('Id', bootId).ok ||
    !validate('Id', spaceId).ok ||
    !validate('Digest', inputDigest).ok ||
    !validate('Digest', providerIdentity).ok
  )
    return fail('INVALID');
  const required = new Set<S.Feature>(['read', 'tree', 'offline', 'stop', ...p.requirements.features]);
  for (const limit of [host.value, grant.value]) {
    if (!narrow(p, limit) || !scope(w, limit.workspace)) return fail('DENIED');
    for (const key of limit.requirements.features) required.add(key);
  }
  if (
    !scope(w, registered.value) ||
    w.writable.length > 1 ||
    !includesPath(w.readable, p.program.cwd) ||
    includesPath(w.denied, p.program.cwd) ||
    w.writable.some((path) => !includesPath(w.readable, path)) ||
    [...w.readable, ...w.writable].some((path) => includesPath(w.denied, path))
  )
    return fail('DENIED');
  if (w.writable.length) required.add('write');
  if (p.network.routes.length) required.add('gateway');
  if (p.credentials.length) required.add('broker');
  for (const key of Object.keys(p.budget) as (keyof S.Budget)[]) required.add(key);
  p.requirements.features = [...required].sort();
  const until = Math.min(validUntil, ...p.credentials.map((c) => c.until));
  if (now >= until) return fail('STALE');
  const computed = S.policyDigest(p);
  if (!computed.ok) return computed;
  const limits = [host.value, grant.value, registered.value].map((v) => digest('sb.limit.v1', v));
  const sources: string[] = [];
  for (const limit of limits) {
    if (!limit.ok) return limit;
    sources.push(limit.value);
  }
  const fingerprint = digest('sb.approval.v1', {
    sources,
    spaceId,
    bootId,
    providerIdentity,
    validUntil,
    inputDigest,
    requested: original.value,
    policy: computed.value,
  });
  if (!fingerprint.ok) return fingerprint;
  return ok(
    freeze({
      policy: p,
      digest: computed.value,
      fingerprint: fingerprint.value,
      bootId,
      spaceId,
      providerIdentity,
      until,
    }),
  );
}

/** The observation must come directly from the configured provider, never from a caller. */
export function matchCapabilities(s: Snapshot, observed: unknown, now: number): Result<void> {
  const parsed = S.validate('sb10', observed);
  if (!parsed.ok || !time(now)) return fail('INVALID');
  const o = parsed.value;
  if (o.kind === 'mock') return fail('ISOLATION');
  if (!o.available) return fail('UNAVAILABLE');
  if (
    now >= s.until ||
    now < o.observedAt ||
    now >= o.until ||
    o.bootId !== s.bootId ||
    o.identity !== s.providerIdentity ||
    o.backendId !== s.policy.backendId ||
    o.revision !== s.policy.backendRevision
  )
    return fail('STALE');
  const supported = new Set(o.checks.filter((c) => c.level === 'verified').map((c) => c.feature));
  return s.policy.requirements.features.every((f) => supported.has(f)) ? ok(undefined) : fail('ISOLATION');
}

export function recheck(
  fingerprint: string,
  issuer: Authority,
  request: unknown,
  observed: unknown,
  now: number,
): Result<Snapshot> {
  const fresh = compilePolicy(issuer, request, now);
  if (!fresh.ok) return fresh;
  if (fresh.value.fingerprint !== fingerprint) return fail('STALE');
  const check = matchCapabilities(fresh.value, observed, now);
  return check.ok ? fresh : check;
}

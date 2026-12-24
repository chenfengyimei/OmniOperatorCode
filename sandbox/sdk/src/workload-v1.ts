import {
  digest,
  fail,
  ok,
  validate,
  type Code,
  type Digest,
  type Result,
  type Signal,
} from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';
import { compilePolicy, matchCapabilities, type Authority, type Snapshot } from '@omnioperator/sb-policy';
import { createSandbox, type Assembly, type Host } from './index.js';
import { validateWorkloadProfile, workloadDigest, type WorkloadProfile } from './profile.js';
import { superviseServices, type ServicePort } from './service.js';

import { taskCache, type CachePort, type TaskCache } from './cache.js';

export * from './profile.js';
export type { CachePort, TaskCache } from './cache.js';
export type { ServicePort, Phase } from './service.js';

export interface WorkloadAssembly extends Assembly {
  readonly workload: WorkloadProfile;
  readonly service?: ServicePort;
  readonly cachePort?: CachePort;
  readonly inputs?: {
    verify(): Result<{ identity: Digest; manifestDigest: Digest; lockDigest: Digest }>;
  };
}
type Reason =
  | 'authority'
  | 'dependencies'
  | 'service'
  | 'capacity'
  | 'enforcement'
  | 'provider'
  | 'scope'
  | 'workload';
export type Refusal = { ok: false; code: Code; reason: Reason; feature?: S.Feature };
export type Assessment = Refusal | { ok: true; snapshot: Snapshot };
export interface WorkloadHost extends Omit<Host, 'sandbox'> {
  readonly cache?: TaskCache;
  preflight(policy: S.Policy): Promise<Assessment>;
  prepare(policy: S.Policy): Result<S.Prepared>;
  run(attempt: S.Attempt, prepared: S.Prepared, signal: Signal): Promise<Result<S.Evidence>>;
  inspect: S.Sandbox['inspect'];
}

const reject = (code: Code, reason: Reason, feature?: S.Feature): Refusal => ({
  ok: false,
  code,
  reason,
  ...(feature ? { feature } : {}),
});
const keys = (budget: S.Budget) => Object.keys(budget) as (keyof S.Budget)[];

// Add constraints to the host side only. V1 still fingerprints the unmodified request,
// authority, input digest and effective policy, and still owns both permission gates.
function bind(
  options: WorkloadAssembly,
  request: S.Policy,
): Refusal | { ok: true; issuer: Authority; snapshot: Snapshot } {
  const { workload: w, service, inputs } = options;
  const issuer = options.authority(structuredClone(request));
  if (!issuer.ok) return reject(issuer.error.code, 'authority');
  const host = S.validate('sb03', issuer.value.host);
  if (!host.ok || !validate('Digest', issuer.value.inputDigest).ok) return reject('INVALID', 'authority');
  const profile = workloadDigest(w);
  if (!profile.ok) return reject(profile.error.code, 'workload');
  if (w.dependencies) {
    const files = inputs?.verify();
    if (!files?.ok) return reject(files?.error.code ?? 'ISOLATION', 'dependencies');
    if (
      files.value.identity !== request.workspace.identity ||
      files.value.manifestDigest !== w.dependencies.manifestDigest ||
      files.value.lockDigest !== w.dependencies.lockDigest
    )
      return reject('STALE', 'dependencies');
  }
  if (w.dependencies && request.workspace.writable.some((root) => root !== 'out'))
    return reject('DENIED', 'dependencies');
  if (w.kind === 'service') {
    if (
      !service ||
      !validate('Digest', service.identity).ok ||
      service.ids.length !== w.services.length ||
      w.services.some((spec, i) => spec.id !== service.ids[i])
    )
      return reject('ISOLATION', 'service');
  }
  const input = digest('sb.approved.inputs.v1', {
    input: issuer.value.inputDigest,
    host: host.value,
    workload: profile.value,
    service: service?.identity ?? null,
  });
  if (!input.ok) return reject('INVALID', 'workload');
  for (const key of keys(w.budget)) {
    const ceiling = w.budget[key];
    if (ceiling === undefined) continue;
    if ((request.budget[key] ?? ceiling) > ceiling) return reject('LIMIT', 'workload', key);
    host.value.budget[key] = Math.min(host.value.budget[key] ?? ceiling, ceiling);
  }
  host.value.requirements.features = [
    ...new Set([...host.value.requirements.features, ...w.features]),
  ].sort();
  const source = { ...issuer.value, host: host.value, inputDigest: input.value };
  const compiled = compilePolicy(source, request, options.now());
  if (!compiled.ok) return reject(compiled.error.code, 'scope');
  const { policy } = compiled.value;
  if (compiled.value.bootId !== options.bootId || compiled.value.providerIdentity !== options.identity)
    return reject('STALE', 'provider');
  const ticket = options.registry.access(policy.workspace, policy.program.cwd, 'read');
  if (!ticket.ok || ticket.value.kind !== 'directory' || !options.registry.revalidate(ticket.value).ok)
    return reject('STALE', 'scope');
  const b = policy.budget;
  for (const key of new Set([...keys(b), ...keys(options.capacity)])) {
    const amount = b[key],
      maximum = options.capacity[key];
    if (amount === undefined || maximum === undefined || options.enforcement[key] !== 'enforced')
      return reject('ISOLATION', 'enforcement', key);
    if (amount > maximum) return reject('LIMIT', 'capacity', key);
  }
  if (
    w.kind === 'service' &&
    w.services.reduce((n, s) => n + s.readinessMs, 0) + Math.max(...w.services.map((s) => s.shutdownMs)) >=
      b.wallMs
  )
    return reject('LIMIT', 'service', 'wallMs');
  return { ok: true, issuer: source, snapshot: compiled.value };
}

export async function createWorkloadHost(input: WorkloadAssembly): Promise<Result<WorkloadHost>> {
  const profile = validateWorkloadProfile(input.workload);
  if (!profile.ok) return profile;
  const options = Object.freeze({
    ...input,
    capacity: structuredClone(input.capacity),
    enforcement: { ...input.enforcement },
    workload: profile.value,
  });
  const { workload, service, provider } = options;
  if ((workload.kind === 'service') !== !!service || !!workload.dependencies !== !!options.inputs)
    return fail('ISOLATION');
  if (!!workload.cacheBytes !== !!options.cachePort) return fail('ISOLATION');
  const cache =
    options.cachePort && workload.cacheBytes
      ? taskCache(options.cachePort, workload.cacheBytes, (request) => {
          const current = bind(options, request);
          return current.ok ? current.snapshot : undefined;
        })
      : undefined;
  const backend = service ? superviseServices(options, workload.services, service) : provider;
  const host = await createSandbox({
    ...options,
    permit(attempt, fp, stage) {
      if (service) {
        const minimum =
          workload.services.reduce((n, s) => n + s.readinessMs, 0) +
          Math.max(...workload.services.map((s) => s.shutdownMs));
        if (attempt.until - options.now() <= minimum) return fail('TIMEOUT');
      }
      return options.permit(attempt, fp, stage);
    },
    provider: {
      describeCapabilities: () => backend.describeCapabilities(),
      health: () => backend.health(),
      inspect: (a) => backend.inspect(a),
      create: (a, p) => backend.create(a, p),
      execute: (h, s) => backend.execute(h, s),
      destroy: (h) => backend.destroy(h),
      cancel: (h) => backend.cancel(h),
      async probe(bootId) {
        const result = await backend.probe(bootId);
        if (!result.ok || !workload.dependencies) return result;
        if (result.value.platform + '-' + result.value.arch !== workload.dependencies.platform)
          return fail('ISOLATION');
        return result;
      },
    },
    authority(request) {
      const current = bind(options, request);
      return current.ok ? ok(current.issuer) : fail(current.code);
    },
  });
  if (!host.ok) return host;
  const { sandbox: s, ...control } = host.value;
  const result: WorkloadHost = {
    ...control,
    ...(cache ? { cache: cache.cache } : {}),
    async close() {
      cache?.close();
      return control.close();
    },
    prepare(request) {
      const handle = s.prepare(request);
      if (cache && handle.ok) {
        const fp = control.fingerprint(handle.value);
        if (!fp.ok) return fp;
        cache.prepare(handle.value, request, fp.value);
      }
      return handle;
    },
    inspect: s.inspect,
    async preflight(request) {
      try {
        const validated = S.validate('sb03', request);
        if (!validated.ok) return reject(validated.error.code, 'scope');
        const current = bind(options, validated.value);
        if (!current.ok) return current;
        const observed = await s.probe(options.bootId);
        if (!observed.ok) return reject(observed.error.code, 'provider');
        const match = matchCapabilities(current.snapshot, observed.value, options.now());
        if (!match.ok) {
          const missing = current.snapshot.policy.requirements.features.find(
            (key) => !observed.value.checks.some((c) => c.feature === key && c.level === 'verified'),
          );
          return reject(match.error.code, 'provider', missing);
        }
        return { ok: true, snapshot: current.snapshot };
      } catch {
        return reject('UNAVAILABLE', 'provider');
      }
    },
    async run(a, prepared, signal) {
      if (signal.aborted) return fail('CANCELLED');
      const complete = cache?.consume(prepared);
      const created = await s.create(a, prepared);
      if (!created.ok) return created;
      const handle = created.value;
      const report = await s.execute(handle, signal).catch(() => fail('UNKNOWN'));
      const proof = await s.destroy(handle);
      if (!proof.ok) return fail('BLOCKED');
      if (!report.ok) return report;
      const e = proof.value;
      if (e.status !== 'ok') return fail(e.code ?? 'UNKNOWN');
      if (report.value.exitCode !== 0) return fail('UNAVAILABLE');
      complete?.(e);
      return proof;
    },
  };
  return ok(Object.freeze(result));
}

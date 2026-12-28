import { fail, ok, digest, type Result } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';
import { Environments, type Operations } from '@omnioperator/sb-core';
import { compilePolicy, recheck, type Authority, type Snapshot } from '@omnioperator/sb-policy';
import { ProcessSupervisor } from '@omnioperator/sb-process';
import { ResourcePool, type Enforcement, type Occupancy } from '@omnioperator/sb-resources';
import { RecoveryLog, type Inspector, type Journal } from '@omnioperator/sb-recovery';
import type { WorkspaceRegistry } from '@omnioperator/sb-workspace';

export interface Assembly {
  readonly bootId: string;
  readonly identity: string;
  readonly provider: S.Provider;
  readonly registry: WorkspaceRegistry;
  readonly journal: Journal;
  readonly inspector: Inspector;
  readonly capacity: S.Budget;
  readonly enforcement: Enforcement;
  now(): number;
  bound<T>(promise: Promise<Result<T>>, ms: number): Promise<Result<T>>;
  authority(request: S.Policy): Result<Authority>;
  permit(attempt: S.Attempt, fingerprint: string, stage: 'create' | 'execute'): Result<void>;
  resourceId?(handle: S.Handle): Result<string>;
}
export interface Host {
  readonly sandbox: S.Sandbox;
  fingerprint(prepared: S.Prepared): Result<string>;
  occupancy(): Occupancy;
  pending(): S.Registration[];
  close(): Promise<Result<void>>;
}
interface PreparedState {
  request: S.Policy;
  snapshot: Snapshot;
}

/** Intended only for the trusted composition root. Raw providers and credentials are never returned. */
export async function createSandbox(input: Assembly): Promise<Result<Host>> {
  const options = Object.freeze({ ...input });
  try {
    const { provider, bootId, identity, registry, now, bound } = options;
    const log = RecoveryLog.open(options.journal, bootId, now);
    if (!log.ok) return log;
    const store = log.value;
    const recovery = await store.recover({ stop: (r) => bound(options.inspector.stop(r), 15000) });
    if (!recovery.ok) return recovery;
    const envs = new Environments();
    const supervisor = new ProcessSupervisor(provider);
    const pool = new ResourcePool(options.capacity, options.enforcement);
    const prepared = new WeakMap<S.Prepared, PreparedState>();
    let unresolved = store.pending().filter((r) => !r.evidence?.stopped).length;
    const probe = async (boot: string): Promise<Result<S.Observation>> => {
      if (envs.closed) return fail('CLOSED');
      if (boot !== bootId) return fail('STALE');
      try {
        const live = await bound(provider.probe(boot), 15000);
        if (!live.ok) return live;
        const checked = S.validate('sb10', live.value);
        if (!checked.ok || checked.value.bootId !== bootId || checked.value.identity !== identity)
          return fail('STALE');
        return checked;
      } catch {
        return fail('UNAVAILABLE');
      }
    };
    function prepare(request: S.Policy): Result<S.Prepared> {
      if (envs.closed) return fail('CLOSED');
      const p = S.validate('sb03', request);
      if (!p.ok) return p;
      try {
        const issuer = options.authority(structuredClone(p.value));
        if (!issuer.ok) return issuer;
        const policy = compilePolicy(issuer.value, p.value, now());
        if (!policy.ok) return policy;
        const snapshot = policy.value;
        if (snapshot.providerIdentity !== identity || snapshot.bootId !== bootId) return fail('STALE');
        const handle = Object.freeze({ digest: snapshot.digest }) as S.Prepared;
        prepared.set(handle, { request: p.value, snapshot });
        return ok(handle);
      } catch {
        return fail('DENIED');
      }
    }
    async function gate(
      a: S.Attempt,
      state: PreparedState,
      stage: 'create' | 'execute',
    ): Promise<Result<void>> {
      const { snapshot: s, request } = state;
      if (
        a.policyDigest !== s.digest ||
        s.spaceId !== a.spaceId ||
        a.bootId !== bootId ||
        a.targetId !== s.policy.workspace.targetId ||
        a.backendId !== s.policy.backendId ||
        a.backendRevision !== s.policy.backendRevision ||
        a.until > s.until
      )
        return fail('DENIED');
      const observed = await probe(bootId);
      if (!observed.ok) return observed;
      const issuer = options.authority(structuredClone(request));
      if (!issuer.ok) return issuer;
      const current = recheck(s.fingerprint, issuer.value, request, observed.value, now());
      if (!current.ok) return current;
      const root = registry.access(s.policy.workspace, s.policy.program.cwd, 'read');
      if (!root.ok || root.value.kind !== 'directory' || !registry.revalidate(root.value).ok)
        return fail('STALE');
      if (envs.closed || now() >= a.until) return fail('TIMEOUT');
      return options.permit(structuredClone(a), s.fingerprint, stage);
    }
    async function allocate(a: S.Attempt, state: PreparedState): Promise<Result<Operations>> {
      const valid = await gate(a, state, 'create');
      if (!valid.ok) return valid;
      const policy = state.snapshot.policy;
      const logged = store.begin(a, identity);
      if (!logged.ok) return logged;
      const admit = pool.admit(a, policy, now());
      if (!admit.ok) {
        const marker = digest('sb.not-created.v1', a);
        const rejected: S.Evidence = {
          attempt: a,
          status: 'error',
          effect: 'none',
          code: admit.error.code,
          stopped: false,
        };
        if (
          !marker.ok ||
          !store.result(rejected).ok ||
          !store.stopped({ ...rejected, stopped: true, stopDigest: marker.value }).ok
        )
          return fail('AUDIT');
        return admit;
      }
      function hold() {
        store.held(a);
        unresolved++;
        return fail('BLOCKED');
      }
      let created: Result<S.Handle>;
      try {
        created = await bound(provider.create(structuredClone(a), policy), 15000);
      } catch {
        return hold();
      }
      if (!created.ok) {
        hold();
        return created;
      }
      const backend = created.value;
      const managed = supervisor.bind(a, backend);
      // A conflicting backend handle may belong to another attempt. Never destroy it here.
      if (!managed.ok) return hold();
      const processHandle = managed.value;
      let recorded = false;
      async function dispose(): Promise<Result<S.Evidence>> {
        const stopped = await bound(supervisor.destroy(processHandle), 15000);
        if (!stopped.ok) return stopped;
        const proof = stopped.value;
        if (!recorded) {
          const { stopDigest: _, ...receipt } = proof;
          if (!store.result({ ...receipt, stopped: false }).ok) return fail('AUDIT');
          recorded = true;
        }
        if (!store.stopped(proof).ok) return fail('AUDIT');
        if (!pool.release(proof).ok) return fail('BLOCKED');
        return ok(proof);
      }
      // From this point the supervisor owns the handle, even if registration
      // fails or the attempt expires while the provider is creating it.
      let ready: Result<void>;
      try {
        const resource = options.resourceId?.(backend);
        ready = resource && !resource.ok ? resource : store.ready(a, resource?.value);
      } catch {
        ready = fail('UNAVAILABLE');
      }
      if (!ready.ok) {
        const cleanup = await dispose();
        if (!cleanup.ok) return hold();
        return ready;
      }
      return ok({
        async run(signal, cancelled) {
          if (cancelled()) return fail('CANCELLED');
          const allowed = await gate(a, state, 'execute');
          if (!allowed.ok) return allowed;
          if (cancelled()) return fail('CANCELLED');
          if (!store.running(a).ok) return fail('AUDIT');
          const result = await bound(supervisor.execute(processHandle, signal), policy.budget.wallMs + 15000);
          if (!result.ok) return result;
          const e = result.value.evidence;
          if (e.stopped || e.status === 'pending' || !store.result(e).ok) return fail('UNKNOWN');
          recorded = true;
          return result;
        },
        cancel: () => bound(supervisor.cancel(processHandle), 6000),
        async dispose() {
          const cleanup = await dispose();
          if (!cleanup.ok) store.held(a);
          return cleanup;
        },
      });
    }
    const sandbox: S.Sandbox = {
      prepare,
      probe,
      describeCapabilities: () => (envs.closed ? [] : provider.describeCapabilities().slice()),
      async health() {
        if (envs.closed) return ok('closed');
        if (unresolved) return ok('degraded');
        return bound(provider.health(), 5000);
      },
      async create(attempt, handle) {
        const state = prepared.get(handle);
        if (!state) return fail('DENIED');
        prepared.delete(handle);
        const a = S.validate('sb01', attempt);
        if (!a.ok) return a;
        return envs.create(() => allocate(a.value, state));
      },
      execute: (h, signal) => envs.execute(h, signal),
      cancel: (h) => envs.cancel(h),
      destroy: (h) => envs.destroy(h),
      async inspect(a) {
        const valid = S.validate('sb01', a);
        if (!valid.ok) return valid;
        const r = store.lookup(valid.value);
        return r.ok ? ok(r.value?.evidence) : r;
      },
    };
    const host: Host = {
      sandbox: Object.freeze(sandbox),
      fingerprint(handle) {
        const state = prepared.get(handle);
        return state && !envs.closed ? ok(state.snapshot.fingerprint) : fail('DENIED');
      },
      occupancy: () => pool.occupancy(),
      pending: () => store.pending(),
      async close() {
        const result = await envs.close();
        return result.ok && !unresolved && supervisor.active() === 0 && pool.occupancy().concurrent === 0
          ? ok(undefined)
          : fail('BLOCKED');
      },
    };
    return ok(Object.freeze(host));
  } catch {
    return fail('UNAVAILABLE');
  }
}

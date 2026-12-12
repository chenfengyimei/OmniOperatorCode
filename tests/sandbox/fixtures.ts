import { fail, ok, type Result, type Signal } from '@omnioperator/protocols';
import * as SB from '@omnioperator/sb-contracts';
export const hash = 'a'.repeat(64);
export function unwrap<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
}
export const signal: Signal = {
  aborted: false,
  onCancel() {
    return () => {};
  },
};
export function fixtures(): SB.RecordsByProtocol {
  const workspace: SB.Workspace = {
    targetId: 'root',
    revision: 1,
    identity: hash,
    readable: ['.'],
    writable: [],
    denied: ['private'],
  };
  const program: SB.Program = {
    executable: 'fixture',
    executableDigest: hash,
    cwd: '.',
    args: ['check', '输入 文件'],
    environment: [],
  };
  const requirements: SB.Requirements = {
    features: ['read', 'tree', 'stop', 'offline', 'wallMs', 'outputBytes', 'concurrent'],
  };
  const policy: SB.Policy = {
    revision: 1,
    backendId: 'fake',
    backendRevision: 1,
    mode: 'read-only',
    requirements,
    workspace,
    program,
    budget: { wallMs: 5000, outputBytes: 4096, concurrent: 1 },
    network: { mode: 'offline', routes: [] },
    credentials: [],
  };
  const attempt: SB.Attempt = {
    operationId: 'op',
    bootId: 'boot',
    spaceId: 'space',
    targetId: 'root',
    environmentId: 'env',
    backendId: 'fake',
    backendRevision: 1,
    fence: 1,
    policyDigest: unwrap(SB.policyDigest(policy)),
    deadline: 5000,
    until: 3000,
  };
  const environment: SB.Environment = { attempt, state: 'ready', revision: 2 };
  const evidence: SB.Evidence = {
    attempt,
    status: 'ok',
    effect: 'none',
    resultDigest: hash,
    stopped: true,
    stopDigest: hash,
  };
  return {
    sb01: attempt,
    sb02: requirements,
    sb03: policy,
    sb04: workspace,
    sb05: environment,
    sb06: program,
    sb07: policy.budget,
    sb08: {
      mode: 'gateway',
      routes: [
        { id: 'docs', host: 'fixture.test', port: 443, method: 'GET', path: '/doc', credential: 'ref' },
      ],
    },
    sb09: { id: 'ref', revision: 1, routeId: 'docs', until: 1000 },
    sb10: {
      backendId: 'fake',
      revision: 1,
      bootId: 'boot',
      kind: 'mock',
      platform: 'darwin',
      arch: 'arm64',
      identity: hash,
      observedAt: 1,
      until: 1001,
      available: true,
      checks: [{ feature: 'read', level: 'unavailable' }],
    },
    sb11: evidence,
    sb12: {
      environment: { ...environment, state: 'destroyed', revision: 5 },
      recordedAt: 2500,
      providerIdentity: hash,
      evidence,
    },
  };
}

// Only a lifecycle test double. No execution path touches host files, processes or credentials.
export class MockProvider implements SB.Provider {
  readonly calls = { execute: 0, cancel: 0, destroy: 0 };
  private environments = new WeakMap<SB.Handle, SB.Environment>();
  private history = new Map<string, SB.Evidence>();
  describeCapabilities() {
    return [];
  }
  async health() {
    return ok('ready' as const);
  }
  async probe(bootId: string) {
    return SB.validate('sb10', { ...fixtures().sb10, bootId });
  }
  async create(attempt: SB.Attempt, policy: SB.Policy) {
    const parsed = SB.validate('sb01', attempt),
      key = SB.policyDigest(policy);
    if (!parsed.ok || !key.ok || key.value !== parsed.value.policyDigest) return fail('INVALID');
    if (this.history.has(attempt.operationId)) return fail('CONFLICT');
    const handle = Object.freeze({}) as SB.Handle;
    this.environments.set(handle, { attempt: parsed.value, state: 'ready', revision: 2 });
    this.history.set(attempt.operationId, {
      attempt: parsed.value,
      status: 'pending',
      effect: 'unknown',
      stopped: false,
    });
    return ok(handle);
  }
  async execute(handle: SB.Handle, signal: Signal) {
    const env = this.environments.get(handle);
    if (!env) return fail('DENIED');
    if (env.state !== 'ready') return fail('CONFLICT');
    if (signal.aborted) return fail('CANCELLED');
    this.environments.set(handle, unwrap(SB.transition(env, 'running', env.revision)));
    this.calls.execute++;
    const result: SB.Evidence = {
      attempt: env.attempt,
      status: 'ok',
      effect: 'none',
      resultDigest: hash,
      stopped: false,
    };
    this.history.set(env.attempt.operationId, result);
    return ok({ evidence: structuredClone(result), exitCode: 0 });
  }
  async cancel(handle: SB.Handle) {
    const env = this.environments.get(handle);
    if (!env) return fail('DENIED');
    if (env.state !== 'stopping' && env.state !== 'destroyed') {
      this.environments.set(handle, unwrap(SB.transition(env, 'stopping', env.revision)));
      this.calls.cancel++;
    }
    return ok(undefined);
  }
  async destroy(handle: SB.Handle) {
    let env = this.environments.get(handle);
    if (!env) return fail('DENIED');
    if (env.state !== 'destroyed') {
      if (env.state !== 'stopping') env = unwrap(SB.transition(env, 'stopping', env.revision));
      this.environments.set(handle, unwrap(SB.transition(env, 'destroyed', env.revision)));
      const before = this.history.get(env.attempt.operationId);
      if (!before) return fail('UNKNOWN');
      this.history.set(env.attempt.operationId, { ...before, stopped: true, stopDigest: hash });
      this.calls.destroy++;
    }
    return SB.validate('sb11', this.history.get(env.attempt.operationId));
  }
  async inspect(attempt: SB.Attempt) {
    const entry = this.history.get(attempt.operationId);
    if (!entry) return ok(undefined);
    return SB.sameAttempt(entry.attempt, attempt) ? SB.validate('sb11', entry) : fail('STALE');
  }
}

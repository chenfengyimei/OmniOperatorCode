import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { fail, ok, validate, type Result, type Signal } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';
import { developmentResources } from './input-limits.js';
import { claim, type Controller } from './lease-v1.js';
import { digest, runtimeIdentity, snapshot } from './windows-input.js';
import { launch, launcherIdentity, probe } from './windows-launch.js';

const backendId = 'windows-appcontainer';
const revision = 1;
const limits = Object.freeze({
  wallMs: 60 * 60_000,
  outputBytes: 8 * 1024 * 1024,
  memoryBytes: developmentResources.memoryBytes,
  processes: 64,
});
const features: S.Feature[] = [
  'read',
  'write',
  'tree',
  'offline',
  'stop',
  'wallMs',
  'concurrent',
  'outputBytes',
  'memoryBytes',
  'processes',
];
export interface WindowsOptions {
  readonly root: string;
  readonly inputs: readonly string[];
  readonly nodePath: string;
  readonly executableDigest: string;
  readonly bootId: string;
  readonly spaceId: string;
  readonly targetId: string;
}
export interface WindowsCandidate {
  readonly provider: S.Provider;
  readonly inputDigest: string;
  readonly identity: string;
  readonly workspace: S.Workspace;
  prepareQualification(): Promise<Result<void>>;
  resourceId(handle: S.Handle): Result<string>;
}
type Run = {
  readonly attempt: S.Attempt;
  readonly policy: S.Policy;
  readonly id: string;
  proof: S.Evidence;
  supervision?: Controller;
  stop?: () => void;
  cleaned: boolean;
  result?: Promise<Result<S.Report>>;
  consumed: boolean;
  removed: boolean;
  aborted: boolean;
};

export async function openWindows(input: WindowsOptions): Promise<Result<WindowsCandidate>> {
  if (process.platform !== 'win32' || process.arch !== 'x64') return fail('ISOLATION');
  try {
    if (
      !validate('Id', input.bootId).ok ||
      !validate('Id', input.spaceId).ok ||
      !validate('Id', input.targetId).ok
    )
      return fail('INVALID');
    if (!validate('Digest', input.executableDigest).ok) return fail('DENIED');
    input = Object.freeze({ ...input, inputs: Object.freeze([...input.inputs]) });
    const manifest = snapshot(input.root, input.inputs);
    const runtime = runtimeIdentity(input.nodePath, input.executableDigest);
    const identity = digest(
      JSON.stringify([
        backendId,
        revision,
        input.nodePath,
        input.executableDigest,
        runtime,
        launcherIdentity,
      ]),
    );
    const checked = await probe(input);
    if (!checked.ok) return checked;
    if (snapshot(input.root, input.inputs).inputDigest !== manifest.inputDigest) return fail('STALE');
    const provider = new WindowsProvider(input, identity, manifest, runtime);
    return ok({
      provider,
      identity,
      inputDigest: manifest.inputDigest,
      resourceId: (handle) => provider.resourceId(handle),
      prepareQualification: () => provider.prepareQualification(),
      workspace: {
        targetId: input.targetId,
        revision: 1,
        identity: manifest.identity,
        readable: ['.'],
        writable: [],
        denied: [],
      },
    });
  } catch {
    return fail('UNAVAILABLE');
  }
}

class WindowsProvider implements S.Provider {
  readonly #input: WindowsOptions;
  readonly #identity: string;
  readonly #inputDigest: string;
  readonly #runtime: string;
  readonly #workspace: string;
  readonly #development: boolean;
  readonly #names = new Set<string>();
  #fence = 0;
  #expires = performance.now() + 60_000;
  readonly #handles = new WeakMap<S.Handle, Run>();
  readonly #history = new Map<string, S.Evidence>();
  #active: Run | undefined;
  #qualifying: Promise<Result<void>> | undefined;
  constructor(
    input: WindowsOptions,
    identity: string,
    manifest: ReturnType<typeof snapshot>,
    runtime: string,
  ) {
    this.#input = input;
    this.#runtime = runtime;
    this.#workspace = manifest.identity;
    this.#development = manifest.development;
    this.#identity = identity;
    this.#inputDigest = manifest.inputDigest;
  }
  describeCapabilities() {
    return features.slice();
  }
  resourceId(handle: S.Handle): Result<string> {
    const run = this.#handles.get(handle);
    return run && !run.removed ? ok(run.id) : fail('STALE');
  }
  #current() {
    try {
      return performance.now() < this.#expires && this.#snapshotCurrent();
    } catch {
      return false;
    }
  }
  #snapshotCurrent() {
    return snapshot(this.#input.root, this.#input.inputs).inputDigest === this.#inputDigest;
  }
  async health() {
    return ok(this.#current() ? ('ready' as const) : ('degraded' as const));
  }
  async probe(bootId: string) {
    if (bootId !== this.#input.bootId || !this.#current()) return fail('UNAVAILABLE');
    const now = Date.now();
    return S.validate('sb10', {
      backendId,
      revision,
      bootId,
      platform: 'win32',
      arch: 'x64',
      kind: 'native',
      identity: this.#identity,
      observedAt: now,
      until: now + Math.min(2000, Math.floor(this.#expires - performance.now())),
      available: true,
      checks: features.map((feature) => ({ feature, level: 'verified', proof: this.#identity })),
    });
  }
  async prepareQualification() {
    if (this.#active) return fail('BUSY');
    if (this.#current() && performance.now() < this.#expires - 15_000) return ok(undefined);
    if (this.#qualifying) return this.#qualifying;
    this.#qualifying = (async (): Promise<Result<void>> => {
      try {
        if (!this.#snapshotCurrent() || !this.#runtimeCurrent()) return fail('STALE');
        const result = await probe(this.#input);
        if (!result.ok) return result;
        if (!this.#snapshotCurrent() || !this.#runtimeCurrent()) return fail('STALE');
        this.#expires = performance.now() + 60_000;
        return ok(undefined);
      } catch {
        return fail('STALE');
      }
    })();
    try {
      return await this.#qualifying;
    } finally {
      this.#qualifying = undefined;
    }
  }
  #runtimeCurrent() {
    return runtimeIdentity(this.#input.nodePath, this.#input.executableDigest) === this.#runtime;
  }
  #validate(attempt: S.Attempt, policy: S.Policy): Result<void> {
    const digestValue = S.policyDigest(policy);
    if (
      !digestValue.ok ||
      digestValue.value !== attempt.policyDigest ||
      attempt.bootId !== this.#input.bootId ||
      attempt.spaceId !== this.#input.spaceId ||
      attempt.targetId !== this.#input.targetId ||
      policy.backendId !== backendId ||
      attempt.backendId !== backendId ||
      policy.backendRevision !== revision ||
      attempt.backendRevision !== revision ||
      policy.workspace.identity !== this.#workspace ||
      policy.workspace.targetId !== this.#input.targetId ||
      policy.workspace.revision !== 1 ||
      policy.program.executable !== 'node' ||
      policy.program.executableDigest !== this.#input.executableDigest ||
      policy.program.cwd !== '.' ||
      policy.program.args.length < 1 ||
      policy.program.args[0] !== 'start.mjs' ||
      policy.program.environment.some((name) => !['CI', 'TZ', 'LANG'].includes(name)) ||
      policy.workspace.readable.length !== 1 ||
      policy.workspace.readable[0] !== '.' ||
      policy.workspace.denied.length ||
      policy.workspace.writable.length > 1 ||
      (policy.workspace.writable.length === 1 && policy.workspace.writable[0] !== 'out') ||
      policy.network.mode !== 'offline' ||
      policy.network.routes.length ||
      policy.credentials.length ||
      policy.budget.concurrent !== 1 ||
      policy.budget.cpuMs !== undefined ||
      policy.budget.scratchBytes !== undefined ||
      policy.budget.wallMs > limits.wallMs ||
      policy.budget.outputBytes > limits.outputBytes ||
      (policy.budget.memoryBytes !== undefined &&
        (policy.budget.memoryBytes < 64 * 1024 * 1024 || policy.budget.memoryBytes > limits.memoryBytes)) ||
      (policy.budget.processes !== undefined &&
        (policy.budget.processes < 1 || policy.budget.processes > limits.processes)) ||
      policy.requirements.features.some((feature) => !features.includes(feature)) ||
      !this.#current() ||
      attempt.until <= Date.now()
    )
      return fail('ISOLATION');
    return ok(undefined);
  }
  async create(attempt: S.Attempt, policy: S.Policy) {
    const a = S.validate('sb01', attempt),
      p = S.validate('sb03', policy);
    if (!a.ok || !p.ok) return fail('INVALID');
    if (this.#active || this.#qualifying) return fail('BLOCKED');
    if (this.#history.has(a.value.operationId) || this.#names.has(a.value.environmentId))
      return fail('CONFLICT');
    if (a.value.fence <= this.#fence) return fail('STALE');
    const valid = this.#validate(a.value, p.value);
    if (!valid.ok) return valid;
    let supervision: Controller | undefined;
    try {
      supervision = claim(this, a.value);
    } catch {
      return fail('STALE');
    }
    if (supervision && p.value.budget.processes === 1) return fail('ISOLATION');
    const handle = Object.freeze({}) as S.Handle;
    const proof: S.Evidence = { attempt: a.value, status: 'pending', effect: 'unknown', stopped: false };
    const run: Run = {
      attempt: a.value,
      policy: p.value,
      id: randomUUID().replaceAll('-', ''),
      proof,
      ...(supervision && { supervision }),
      cleaned: false,
      consumed: false,
      removed: false,
      aborted: false,
    };
    this.#fence = a.value.fence;
    this.#names.add(a.value.environmentId);
    this.#handles.set(handle, run);
    this.#history.set(a.value.operationId, proof);
    this.#active = run;
    return ok(handle);
  }
  async execute(handle: S.Handle, signal: Signal): Promise<Result<S.Report>> {
    const run = this.#handles.get(handle);
    if (!run || run.removed || run.consumed || run.aborted) return fail('CONFLICT');
    const valid = this.#validate(run.attempt, run.policy);
    if (!valid.ok) return valid;
    if (signal.aborted) return fail('CANCELLED');
    const started = performance.now();
    let job: ReturnType<typeof launch>;
    try {
      if (!this.#runtimeCurrent()) return fail('STALE');
      if (signal.aborted || run.aborted) return fail('CANCELLED');
      job = launch(
        {
          nodePath: this.#input.nodePath,
          root: this.#input.root,
          development: this.#development,
          policy: run.policy,
          until: run.attempt.until,
          ...(run.supervision && { supervision: run.supervision }),
        },
        signal,
      );
    } catch {
      return fail('UNAVAILABLE');
    }
    run.consumed = true;
    run.stop = job.stop;
    run.result = job.result.then(({ code, reason, bytes, resultDigest, stopped }): Result<S.Report> => {
      run.cleaned = stopped;
      let validOutput = false;
      try {
        validOutput = stopped && this.#snapshotCurrent();
      } catch {
        /* reject unsafe output */
      }
      const usage = { wallMs: Math.ceil(performance.now() - started), outputBytes: bytes };
      const write = run.policy.workspace.writable.length > 0;
      run.proof =
        code === 0 && !reason && validOutput
          ? {
              attempt: run.attempt,
              status: 'ok',
              effect: write ? 'applied' : 'none',
              resultDigest,
              stopped: false,
              usage,
            }
          : {
              attempt: run.attempt,
              status: 'error',
              effect: write ? 'unknown' : 'none',
              code: write ? 'UNKNOWN' : (reason ?? (code === 124 ? 'TIMEOUT' : 'UNAVAILABLE')),
              stopped: false,
              usage,
            };
      this.#history.set(run.attempt.operationId, run.proof);
      const evidence = S.validate('sb11', run.proof);
      return evidence.ok
        ? ok({ evidence: evidence.value, ...(code !== null && { exitCode: code }) })
        : fail('UNKNOWN');
    });
    return run.result;
  }
  async cancel(handle: S.Handle) {
    const run = this.#handles.get(handle);
    if (!run) return fail('DENIED');
    run.aborted = true;
    if (!run.cleaned) run.stop?.();
    return ok(undefined);
  }
  async destroy(handle: S.Handle): Promise<Result<S.Evidence>> {
    const run = this.#handles.get(handle);
    if (!run) return fail('DENIED');
    await this.cancel(handle);
    if (run.result) await run.result;
    if (run.removed) return S.validate('sb11', run.proof);
    if (run.consumed && !run.cleaned) return fail('BLOCKED');
    run.removed = true;
    if (run.proof.status === 'pending')
      run.proof = {
        attempt: run.attempt,
        status: 'error',
        effect: run.consumed ? 'unknown' : 'none',
        code: run.consumed ? 'UNKNOWN' : 'CANCELLED',
        stopped: false,
      };
    run.proof = {
      ...run.proof,
      stopped: true,
      stopDigest: digest(
        JSON.stringify([this.#identity, run.id, run.attempt, run.consumed ? 'job-empty' : 'never-started']),
      ),
    };
    this.#history.set(run.attempt.operationId, run.proof);
    if (this.#active === run && run.proof.effect !== 'unknown') this.#active = undefined;
    return S.validate('sb11', run.proof);
  }
  async inspect(attempt: S.Attempt) {
    const a = S.validate('sb01', attempt);
    if (!a.ok) return a;
    const proof = this.#history.get(a.value.operationId);
    return proof
      ? S.sameAttempt(proof.attempt, a.value)
        ? S.validate('sb11', proof)
        : fail('STALE')
      : ok(undefined);
  }
}

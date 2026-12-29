import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fail, ok, validate, type Code, type Result, type Signal } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';
import { directoryIdentity } from './workspace.js';
import { inputLimits, developmentResources } from './input-limits.js';
import { windowsHelperScript } from './windows-helper.js';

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
const digest = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const validName = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,119}$/;
let helperDirectory: string | undefined;

function helperPath() {
  if (process.platform !== 'win32') throw Error('UNAVAILABLE');
  if (helperDirectory) return join(helperDirectory, 'run.ps1');
  helperDirectory = mkdtempSync(join(tmpdir(), 'omni-windows-helper-'));
  const file = join(helperDirectory, 'run.ps1');
  writeFileSync(file, windowsHelperScript, { flag: 'wx', mode: 0o600, flush: true });
  return file;
}

function systemPowerShell() {
  const system = process.env['SystemRoot'];
  if (!system || !/^[a-z]:\\Windows$/i.test(system)) throw Error('UNAVAILABLE');
  return join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function helperEnvironment() {
  const system = process.env['SystemRoot'];
  if (!system) throw Error('UNAVAILABLE');
  return {
    SystemRoot: system,
    SystemDrive: process.env['SystemDrive'] ?? system.slice(0, 2),
    TEMP: process.env['TEMP'] ?? join(system, 'Temp'),
    TMP: process.env['TMP'] ?? process.env['TEMP'] ?? join(system, 'Temp'),
    USERPROFILE: process.env['USERPROFILE'] ?? join(system, 'Temp'),
    PATH: join(system, 'System32'),
  };
}

function runHelper(
  mode: 'probe' | 'run',
  node: string,
  root: string,
  memory = limits.memoryBytes,
  args: string[] = [],
) {
  const encoded = args.map((value) => Buffer.from(value, 'utf8').toString('base64')).join(',');
  return {
    file: systemPowerShell(),
    args: [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      helperPath(),
      mode,
      node,
      root,
      String(Math.min(limits.memoryBytes, Math.max(64 * 1024 * 1024, memory))),
      ...(mode === 'run' ? [encoded] : []),
    ],
  };
}

function snapshot(root: string, inputs: readonly string[]) {
  const base = lstatSync(root);
  if (
    !base.isDirectory() ||
    realpathSync(root) !== root ||
    inputs.length === 0 ||
    inputs.length > inputLimits.count
  )
    throw Error('workspace');
  const allowed = new Set(inputs);
  if (allowed.size !== inputs.length || allowed.has('out') || inputs.some((name) => !validName.test(name)))
    throw Error('manifest');
  const entries = readdirSync(root);
  if (entries.length !== allowed.size + 1 || entries.some((name) => name !== 'out' && !allowed.has(name)))
    throw Error('scope');
  const out = join(root, 'out');
  const outStat = lstatSync(out);
  if (!outStat.isDirectory() || realpathSync(out) !== out) throw Error('output');
  let total = 0;
  const files = inputs.toSorted().map((name) => {
    const file = join(root, name);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > inputLimits.file)
      throw Error('file');
    total += stat.size;
    if (total > inputLimits.total) throw Error('total');
    return [name, digest(readFileSync(file))] as const;
  });
  return {
    identity: directoryIdentity(root),
    inputDigest: digest(JSON.stringify([directoryIdentity(root), directoryIdentity(out), files])),
  };
}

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
  process?: ReturnType<typeof spawn>;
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
    if (!validate('Digest', input.executableDigest).ok || realpathSync(input.nodePath) !== input.nodePath)
      return fail('DENIED');
    const stat = lstatSync(input.nodePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return fail('DENIED');
    const manifest = snapshot(input.root, input.inputs);
    if (digest(readFileSync(input.nodePath)) !== input.executableDigest) return fail('STALE');
    const identity = digest(
      JSON.stringify([
        backendId,
        revision,
        input.nodePath,
        input.executableDigest,
        digest(windowsHelperScript),
      ]),
    );
    const probe = runHelper('probe', input.nodePath, input.root);
    const checked = spawnSync(probe.file, probe.args, {
      cwd: input.root,
      env: helperEnvironment(),
      windowsHide: true,
      stdio: 'ignore',
      timeout: 15000,
    });
    if (checked.status !== 0) return fail('UNAVAILABLE');
    const provider = new WindowsProvider(input, identity, manifest.inputDigest);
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
  #expires = performance.now() + 60_000;
  readonly #handles = new WeakMap<S.Handle, Run>();
  readonly #history = new Map<string, S.Evidence>();
  #active: Run | undefined;
  #qualifying: Promise<Result<void>> | undefined;
  constructor(input: WindowsOptions, identity: string, inputDigest: string) {
    this.#input = Object.freeze({ ...input, inputs: Object.freeze([...input.inputs]) });
    this.#identity = identity;
    this.#inputDigest = inputDigest;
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
    this.#qualifying = new Promise<Result<void>>((resolve) => {
      let finished = false;
      const finish = (result: Result<void>) => {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        resolve(result);
      };
      const probe = runHelper('probe', this.#input.nodePath, this.#input.root);
      const child = spawn(probe.file, probe.args, {
        cwd: this.#input.root,
        env: helperEnvironment(),
        windowsHide: true,
        stdio: 'ignore',
      });
      const timeout = setTimeout(() => {
        child.kill();
        finish(fail('TIMEOUT'));
      }, 15000);
      child.once('error', () => finish(fail('UNAVAILABLE')));
      child.once('close', (code) => {
        if (code !== 0) return finish(fail('UNAVAILABLE'));
        try {
          if (!this.#snapshotCurrent()) return finish(fail('STALE'));
          this.#expires = performance.now() + 60_000;
          finish(ok(undefined));
        } catch {
          finish(fail('STALE'));
        }
      });
    });
    try {
      return await this.#qualifying;
    } finally {
      this.#qualifying = undefined;
    }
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
      policy.workspace.identity !== directoryIdentity(this.#input.root) ||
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
    if (this.#active) return fail('BLOCKED');
    const valid = this.#validate(a.value, p.value);
    if (!valid.ok) return valid;
    const handle = Object.freeze({}) as S.Handle;
    const proof: S.Evidence = { attempt: a.value, status: 'pending', effect: 'unknown', stopped: false };
    const run: Run = {
      attempt: a.value,
      policy: p.value,
      id: randomUUID().replaceAll('-', ''),
      proof,
      consumed: false,
      removed: false,
      aborted: false,
    };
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
    run.consumed = true;
    const launch = runHelper(
      'run',
      this.#input.nodePath,
      this.#input.root,
      run.policy.budget.memoryBytes,
      run.policy.program.args,
    );
    const child = spawn(launch.file, launch.args, {
      cwd: this.#input.root,
      env: helperEnvironment(),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    run.process = child;
    const started = performance.now();
    run.result = new Promise<Result<S.Report>>((resolve) => {
      let reason: Code | undefined;
      let bytes = 0;
      const output = createHash('sha256');
      const timeout = setTimeout(
        () => {
          reason ??= 'TIMEOUT';
          child.kill();
        },
        Math.max(1, Math.min(run.policy.budget.wallMs, run.attempt.until - Date.now())),
      );
      const stop = () => {
        reason ??= 'CANCELLED';
        if (child.exitCode === null) child.kill();
      };
      const unlink = signal.onCancel(stop);
      for (const stream of [child.stdout, child.stderr])
        stream.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > run.policy.budget.outputBytes) {
            reason ??= 'LIMIT';
            child.kill();
          } else output.update(chunk);
        });
      child.once('error', () => {
        reason ??= 'UNAVAILABLE';
      });
      child.once('close', (code) => {
        clearTimeout(timeout);
        unlink();
        const usage = { wallMs: Math.ceil(performance.now() - started), outputBytes: bytes };
        run.proof =
          code === 0 && !reason
            ? {
                attempt: run.attempt,
                status: 'ok',
                effect: run.policy.workspace.writable.length ? 'applied' : 'none',
                resultDigest: output.digest('hex'),
                stopped: false,
                usage,
              }
            : {
                attempt: run.attempt,
                status: 'error',
                effect: run.policy.workspace.writable.length ? 'unknown' : 'none',
                code: run.policy.workspace.writable.length ? 'UNKNOWN' : (reason ?? 'UNAVAILABLE'),
                stopped: false,
                usage,
              };
        this.#history.set(run.attempt.operationId, run.proof);
        const evidence = S.validate('sb11', run.proof);
        resolve(
          evidence.ok
            ? ok({ evidence: evidence.value, ...(code !== null ? { exitCode: code } : {}) })
            : fail('UNKNOWN'),
        );
      });
    });
    return run.result;
  }
  async cancel(handle: S.Handle) {
    const run = this.#handles.get(handle);
    if (!run) return fail('DENIED');
    run.aborted = true;
    if (run.process?.exitCode === null) run.process.kill();
    return ok(undefined);
  }
  async destroy(handle: S.Handle): Promise<Result<S.Evidence>> {
    const run = this.#handles.get(handle);
    if (!run) return fail('DENIED');
    await this.cancel(handle);
    if (run.result) await run.result;
    if (run.removed) return S.validate('sb11', run.proof);
    run.removed = true;
    if (run.proof.status === 'pending')
      run.proof = {
        attempt: run.attempt,
        status: 'error',
        effect: run.consumed ? 'unknown' : 'none',
        code: run.consumed ? 'UNKNOWN' : 'CANCELLED',
        stopped: false,
      };
    run.proof = { ...run.proof, stopped: true, stopDigest: digest(this.#identity + run.id) };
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

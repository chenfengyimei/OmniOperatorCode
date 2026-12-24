import { fail, ok, type Result, type Signal } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { directoryIdentity as rootIdentity } from './workspace.js';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { identity, launchArgs, qualify, runner, fileHash, sha } from './darwin.js';

export interface NativeOptions {
  readonly root: string;
  readonly bootId: string;
  readonly targetId: string;
  readonly spaceId: string;
}
export interface NativeCandidate {
  readonly provider: S.Provider;
  readonly workspace: S.Workspace;
  readonly programs: Readonly<Record<string, string>>;
}
const paths = new Map([
  ['read', '/bin/cat'],
  ['write', '/usr/bin/touch'],
  ['wait', '/bin/sleep'],
]);
const features: S.Feature[] = [
  'read',
  'write',
  'tree',
  'offline',
  'stop',
  'wallMs',
  'concurrent',
  'outputBytes',
];
export interface ReadonlySession {
  readonly executable: string;
  readonly binary: string;
  readonly filename: string;
  readonly args: readonly string[];
  verify(): boolean;
  open(a: S.Attempt, write: (query: string) => void, end: () => void): void;
  receive(chunk: Buffer): void;
  closed(): void;
}
const revision = 1;
type Run = {
  attempt: S.Attempt;
  policy: S.Policy;
  file: string;
  phase: S.Environment;
  proof: S.Evidence;
  abort?: () => void;
  launched?: Promise<Result<S.Report>>;
  exited: boolean;
};

export async function openCandidate(
  options: NativeOptions,
  session?: ReadonlySession,
): Promise<Result<NativeCandidate>> {
  if (process.platform !== 'darwin') return fail('ISOLATION');
  const config = Object.freeze({ ...options });
  try {
    const ws: S.Workspace = {
      targetId: config.targetId,
      revision: 1,
      identity: rootIdentity(config.root),
      readable: ['.'],
      writable: [],
      denied: [],
    };
    if (!S.validate('sb04', ws).ok) return fail('INVALID');
    const programs = Object.freeze(
      session
        ? { [session.executable]: fileHash(session.binary) }
        : Object.fromEntries([...paths].map(([id, path]) => [id, fileHash(path)])),
    );
    const probe = await qualify();
    const provider = new NativeProvider(config, ws.identity, programs, probe, session);
    if (!(await provider.probe(config.bootId)).ok) return fail('UNAVAILABLE');
    return ok({ provider, workspace: ws, programs });
  } catch {
    return fail('UNAVAILABLE');
  }
}

class NativeProvider implements S.Provider {
  #handles = new WeakMap<S.Handle, Run>();
  #runs = new Map<string, Run>();
  #expires = performance.now() + 60_000;
  #wall = Date.now();
  #config: NativeOptions;
  #session: ReadonlySession | undefined;
  #rootIdentity: string;
  #programs: Readonly<Record<string, string>>;
  #binding: { identity: string; proof: string };
  constructor(
    config: NativeOptions,
    root: string,
    programs: Readonly<Record<string, string>>,
    binding: { identity: string; proof: string },
    session?: ReadonlySession,
  ) {
    this.#session = session;
    this.#config = config;
    this.#rootIdentity = root;
    this.#programs = programs;
    this.#binding = binding;
  }
  describeCapabilities() {
    return this.#session ? features.filter((f) => f !== 'write') : features.slice();
  }
  #current() {
    try {
      return (
        performance.now() < this.#expires &&
        Date.now() >= this.#wall &&
        Date.now() < this.#wall + 60_000 &&
        identity() === this.#binding.identity &&
        rootIdentity(this.#config.root) === this.#rootIdentity
      );
    } catch {
      return false;
    }
  }
  async health() {
    return ok(this.#current() ? ('ready' as const) : ('degraded' as const));
  }
  async probe(bootId: string) {
    if (bootId !== this.#config.bootId || !this.#current()) return fail('UNAVAILABLE');
    const now = Date.now();
    return S.validate('sb10', {
      backendId: this.#session?.executable ?? 'macos-seatbelt',
      revision,
      bootId,
      platform: 'darwin',
      arch: process.arch,
      kind: 'native',
      identity: this.#binding.identity,
      observedAt: now,
      until: Math.min(now + 1000, this.#wall + 60_000),
      available: true,
      checks: this.describeCapabilities().map((feature) => ({
        feature,
        level: 'verified',
        proof: this.#binding.proof,
      })),
    });
  }
  #resolve(a: S.Attempt, p: S.Policy): Result<string> {
    const backendId = this.#session?.executable ?? 'macos-seatbelt';
    const key = S.policyDigest(p);
    if (
      !key.ok ||
      key.value !== a.policyDigest ||
      a.bootId !== this.#config.bootId ||
      a.spaceId !== this.#config.spaceId ||
      a.targetId !== this.#config.targetId ||
      a.targetId !== p.workspace.targetId ||
      p.workspace.identity !== this.#rootIdentity ||
      a.backendId !== backendId ||
      a.backendRevision !== revision ||
      p.backendId !== backendId ||
      p.backendRevision !== revision ||
      p.revision !== 1 ||
      p.workspace.revision !== 1
    )
      return fail('DENIED');
    if (!this.#current()) return fail('UNAVAILABLE');
    if (a.until <= Date.now()) return fail('TIMEOUT');
    const { program, workspace, budget } = p;
    const file = this.#session
      ? program.executable === this.#session.executable
        ? this.#session.binary
        : undefined
      : paths.get(program.executable);
    const write = program.executable === 'write';
    if (
      !file ||
      program.executableDigest !== this.#programs[program.executable] ||
      program.environment.length ||
      program.cwd !== '.' ||
      program.args.length !== 1 ||
      p.mode !== (write ? 'workspace-write' : 'read-only') ||
      workspace.readable.length !== 1 ||
      workspace.readable[0] !== '.' ||
      workspace.denied.length ||
      (write
        ? workspace.writable.length !== 1 || workspace.writable[0] !== '.'
        : workspace.writable.length > 0) ||
      p.network.mode !== 'offline' ||
      p.credentials.length ||
      p.requirements.features.some((f) => !this.describeCapabilities().includes(f)) ||
      Object.keys(budget).some((k) => !['wallMs', 'concurrent', 'outputBytes'].includes(k)) ||
      budget.concurrent !== 1
    )
      return fail('ISOLATION');
    const arg = program.args[0] ?? '';
    if (
      program.executable === 'wait'
        ? !/^\d{1,3}(?:\.\d{1,3})?$/.test(arg)
        : !/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,79}$/.test(arg)
    )
      return fail('DENIED');
    try {
      if (this.#session && (arg !== this.#session.filename || !this.#session.verify())) return fail('STALE');
      if (fileHash(file) !== program.executableDigest) return fail('STALE');
      if (program.executable !== 'wait') {
        const st = lstatSync(join(this.#config.root, arg), { throwIfNoEntry: false });
        if (st && (!st.isFile() || st.nlink !== 1)) return fail('DENIED');
      }
    } catch {
      return fail('UNAVAILABLE');
    }
    return ok(file);
  }
  async create(attempt: S.Attempt, policy: S.Policy) {
    const a = S.validate('sb01', attempt),
      p = S.validate('sb03', policy);
    if (!a.ok || !p.ok) return fail('INVALID');
    const resolved = this.#resolve(a.value, p.value);
    if (!resolved.ok) return resolved;
    for (const run of this.#runs.values()) {
      if (
        run.attempt.operationId === a.value.operationId ||
        run.attempt.environmentId === a.value.environmentId
      )
        return fail('CONFLICT');
      if (run.phase.state !== 'destroyed' || run.proof.effect === 'unknown') return fail('BLOCKED');
      if (run.attempt.fence >= a.value.fence) return fail('STALE');
    }
    const handle = Object.freeze({}) as S.Handle;
    const run: Run = {
      attempt: a.value,
      policy: p.value,
      file: resolved.value,
      exited: true,
      phase: { attempt: a.value, revision: 2, state: 'ready' },
      proof: { attempt: a.value, status: 'pending', effect: 'unknown', stopped: false },
    };
    this.#handles.set(handle, run);
    this.#runs.set(a.value.operationId, run);
    return ok(handle);
  }
  #move(run: Run, to: S.EnvironmentState) {
    const next = S.transition(run.phase, to, run.phase.revision);
    if (!next.ok) return false;
    run.phase = next.value;
    return true;
  }
  async execute(handle: S.Handle, signal: Signal): Promise<Result<S.Report>> {
    const run = this.#handles.get(handle);
    if (!run) return fail('DENIED');
    if (run.phase.state !== 'ready') return fail('CONFLICT');
    const verified = this.#resolve(run.attempt, run.policy);
    if (!verified.ok) return verified;
    if (signal.aborted) return fail('CANCELLED');
    if (!this.#move(run, 'running')) return fail('CONFLICT');
    run.launched = this.#start(run, signal);
    return run.launched;
  }
  #start(run: Run, signal: Signal): Promise<Result<S.Report>> {
    const { attempt, policy, file } = run;
    const cwd = this.#config.root,
      write = policy.mode === 'workspace-write';
    const session = this.#session;
    const argv = launchArgs(
      file,
      [cwd],
      write ? [cwd] : [],
      session ? [...session.args] : policy.program.args,
    );
    const limit = Math.min(policy.budget.wallMs, attempt.until - Date.now());
    if (limit <= 0) return Promise.resolve(fail('TIMEOUT'));
    const start = performance.now();
    return new Promise((resolve) => {
      let error: 'CANCELLED' | 'TIMEOUT' | 'LIMIT' | 'UNAVAILABLE' | undefined;
      const output = createHash('sha256');
      let bytes = 0,
        started = false;
      const child = session
        ? spawn(runner, argv, { cwd, env: {}, stdio: ['pipe', 'pipe', 'pipe'] })
        : spawn(runner, argv, { cwd, env: {}, stdio: ['ignore', 'pipe', 'pipe'] });
      run.exited = false;
      child.once('spawn', () => {
        started = true;
      });
      function stop(code: NonNullable<typeof error>) {
        if (error) return;
        error = code;
        if (!run.exited) child.kill('SIGKILL');
      }
      const input = child.stdin;
      if (session && input) {
        input.on('error', () => stop('UNAVAILABLE'));
        session.open(
          attempt,
          (query) => {
            if (!input.write(query)) stop('UNAVAILABLE');
          },
          () => input.end(),
        );
      }
      run.abort = () => stop('CANCELLED');
      const timer = setTimeout(() => stop('TIMEOUT'), limit);
      child.once('error', () => stop('UNAVAILABLE'));
      for (const stream of [child.stdout, child.stderr]) {
        stream.on('error', () => stop('UNAVAILABLE'));
        stream.on('data', (data: Buffer) => {
          bytes += data.length;
          if (bytes > policy.budget.outputBytes) stop('LIMIT');
          else if (!error) {
            output.update(data);
            if (stream === child.stdout) session?.receive(data);
          }
        });
      }
      const unlink = signal.onCancel(run.abort);
      if (signal.aborted) run.abort();
      child.once('close', (code) => {
        clearTimeout(timer);
        run.exited = true;
        session?.closed();
        unlink();
        const usage = { wallMs: Math.ceil(performance.now() - start), outputBytes: bytes };
        if (code !== 0 || error) {
          const unknown = write && started;
          run.proof = {
            attempt,
            status: 'error',
            effect: unknown ? 'unknown' : 'none',
            stopped: false,
            code: unknown ? 'UNKNOWN' : (error ?? 'UNAVAILABLE'),
            usage,
          };
        } else
          run.proof = {
            attempt,
            status: 'ok',
            effect: write ? 'applied' : 'none',
            resultDigest: output.digest('hex'),
            stopped: false,
            usage,
          };
        resolve(ok({ evidence: structuredClone(run.proof), ...(code !== null ? { exitCode: code } : {}) }));
      });
    });
  }
  async cancel(handle: S.Handle) {
    const run = this.#handles.get(handle);
    if (!run) return fail('DENIED');
    if (run.phase.state === 'destroyed' || run.phase.state === 'stopping') return ok(undefined);
    if (!this.#move(run, 'stopping')) return fail('CONFLICT');
    run.abort?.();
    return ok(undefined);
  }
  async destroy(handle: S.Handle): Promise<Result<S.Evidence>> {
    const run = this.#handles.get(handle);
    if (!run) return fail('DENIED');
    await this.cancel(handle);
    if (run.launched) await run.launched;
    if (!run.exited) return fail('BLOCKED');
    if (run.phase.state !== 'destroyed') {
      if (!this.#move(run, 'destroyed')) return fail('CONFLICT');
      if (run.proof.status === 'pending')
        run.proof = {
          attempt: run.attempt,
          status: 'error',
          effect: 'none',
          stopped: false,
          code: 'CANCELLED',
        };
      run.proof = {
        ...run.proof,
        stopped: true,
        stopDigest: sha(this.#binding.proof + JSON.stringify(run.attempt)),
      };
    }
    return S.validate('sb11', run.proof);
  }
  async inspect(attempt: S.Attempt) {
    const a = S.validate('sb01', attempt);
    if (!a.ok) return a;
    const run = this.#runs.get(a.value.operationId);
    if (!run) return ok(undefined);
    if (!S.sameAttempt(run.attempt, a.value)) return fail('STALE');
    return S.validate('sb11', run.proof);
  }
}

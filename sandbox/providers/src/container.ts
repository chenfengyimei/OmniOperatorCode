import { fail, ok, digest, validate, type Result, type Signal } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';
import {
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { developmentResources, inputLimits } from './input-limits.js';
import { inputDigest } from './input-digest.js';
import { directoryIdentity } from './workspace.js';
import { claim, type Controller } from './lease-v1.js';
import * as E from './engine.js';

export interface GatewayBinding {
  readonly identity: string;
  check(): Promise<Result<string>>;
  checkBroker?(): Promise<Result<string>>;
  open(attempt: S.Attempt, policy: S.Policy, signal: Signal): Result<E.Channel>;
}
export interface ContainerOptions {
  readonly gateway?: GatewayBinding;
  readonly root: string;
  readonly inputs: readonly string[];
  readonly image: string;
  readonly executableDigest: string;
  readonly bootId: string;
  readonly spaceId: string;
  readonly targetId: string;
}
export interface ContainerCandidate {
  // Preparation cannot issue an observation, permit or execution handle.
  prepareQualification?(): Promise<Result<void>>;
  resourceId(handle: S.Handle): Result<string>;
  readonly provider: S.Provider;
  readonly inputDigest: string;
  readonly workspace: S.Workspace;
  readonly identity: string;
}
const features: S.Feature[] = [
  'read',
  'write',
  'tree',
  'offline',
  'stop',
  'wallMs',
  'concurrent',
  'outputBytes',
  'cpuMs',
  'memoryBytes',
  'processes',
  'scratchBytes',
];
const backendId = 'linux-container';
const revision = 1;
const filename = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,119}$/;
export function snapshot(o: Pick<ContainerOptions, 'root' | 'inputs'>) {
  const ws = directoryIdentity(o.root);
  const base = lstatSync(o.root);
  if (
    base.uid !== process.getuid?.() ||
    (base.mode & 0o077) !== 0 ||
    o.inputs.length === 0 ||
    o.inputs.length > inputLimits.count
  )
    throw Error('unowned workspace');
  const allowed = new Set(o.inputs);
  if (allowed.size !== o.inputs.length || allowed.has('out') || o.inputs.some((n) => !filename.test(n)))
    throw Error('invalid manifest');
  const files = readdirSync(o.root);
  if (files.length !== allowed.size + 1 || files.some((n) => n !== 'out' && !allowed.has(n)))
    throw Error('scope mismatch');
  const out = join(o.root, 'out'),
    outId = directoryIdentity(out);
  if (lstatSync(out).uid !== base.uid || lstatSync(out).dev !== base.dev) throw Error('output binding');
  let total = 0;
  let development = false;
  function check(parent: string, n: string) {
    const file = join(parent, n),
      s = lstatSync(file);
    if (
      !filename.test(n) ||
      !s.isFile() ||
      s.nlink !== 1 ||
      s.uid !== base.uid ||
      s.dev !== base.dev ||
      s.size >
        (development &&
        ((parent === o.root && n === 'candidate.json') || (parent === out && n === 'candidate-state.json'))
          ? inputLimits.total
          : parent === o.root
            ? inputLimits.file
            : 16777216)
    )
      throw Error('unsafe input');
    return { path: file, stat: s };
  }
  const entry = allowed.has('start.mjs') ? check(o.root, 'start.mjs') : undefined;
  const start = entry && inputDigest(entry.path, entry.stat);
  development =
    allowed.size === 2 &&
    allowed.has('candidate.json') &&
    start === E.sha(readFileSync(new URL('./development-guest.js', import.meta.url)));
  const outputs = readdirSync(out);
  const state = development && outputs.includes('candidate-state.json');
  // Development candidates may materialize the same large project envelope
  // as their sealed inputs. Ordinary workloads retain the smaller output
  // surface used by the frozen provider contract.
  if (outputs.length > (development ? inputLimits.count : 128) + Number(state)) throw Error('excess outputs');
  // Only the pinned repository workload can have a managed subtree. A normal
  // developer command never mounts a persistent Git database.
  for (const n of outputs) {
    if (n !== 'managed') {
      check(out, n);
      continue;
    }
    if (
      o.inputs.length !== 1 ||
      start !== E.sha(readFileSync(new URL('./repository-guest.js', import.meta.url)))
    )
      throw Error('wrong repository entry');
    let count = 0,
      size = 0;
    function verify(path: string, depth: number) {
      const stat = lstatSync(path);
      if (
        ++count > inputLimits.count ||
        depth > 60 ||
        stat.dev !== base.dev ||
        stat.uid !== base.uid ||
        stat.isSymbolicLink()
      )
        throw Error('unsafe repository');
      if (stat.isDirectory()) {
        for (const child of readdirSync(path)) verify(join(path, child), depth + 1);
      } else {
        size += stat.size;
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > inputLimits.file || size > inputLimits.total)
          throw Error('unsafe object');
      }
    }
    verify(join(out, n), 0);
  }
  const entries = o.inputs.toSorted().map((n) => {
    const { path, stat } = check(o.root, n);
    if (!development || n !== 'start.mjs') total += stat.size;
    if (total > inputLimits.total) throw Error('manifest too large');
    const hash = inputDigest(path, stat);
    if (n === 'start.mjs' && hash !== start) throw Error('changed entry');
    return [n, hash];
  });
  return { development, identity: ws, inputDigest: E.sha(JSON.stringify([ws, outId, entries])) };
}
const always = { aborted: false, onCancel: () => () => {} };
function identityOf(o: ContainerOptions) {
  return E.sha(JSON.stringify([E.engine(o.image), o.gateway?.identity ?? null, !!o.gateway?.checkBroker]));
}
async function qualify(o: ContainerOptions) {
  let gatewayProof: string | null = null;
  if (o.gateway) {
    const check = await o.gateway.check();
    if (!check.ok || !validate('Digest', check.value).ok || !validate('Digest', o.gateway.identity).ok)
      throw Error('unverified gateway');
    gatewayProof = check.value;
    if (o.gateway.checkBroker) {
      const verified = await o.gateway.checkBroker();
      if (!verified.ok || !validate('Digest', verified.value).ok) throw Error('unverified broker');
      gatewayProof = E.sha(check.value + verified.value);
    }
  }
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'omni-qualify-')));
  const label = randomBytes(32).toString('hex');
  const program: S.Program = {
    executable: 'node',
    executableDigest: o.executableDigest,
    cwd: '.',
    args: ['probe.mjs'],
    environment: [],
  };
  let id: string | undefined;
  try {
    mkdirSync(join(root, 'out'));
    writeFileSync(
      join(root, 'probe.mjs'),
      `
import fs from 'node:fs';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
if (process.getuid()===0 || Object.keys(os.networkInterfaces()).some(name=>name!=='lo')) process.exit(10);
if (!fs.readFileSync('/proc/self/status','utf8').match(/^NoNewPrivs:\\s+1$/m)) process.exit(11);
for(const path of ['/work/blocked','/blocked']){
 try{fs.writeFileSync(path,'x');process.exit(12)}catch(e){if(e.code!=='EROFS'&&e.code!=='EACCES')throw e}
}
if(fs.existsSync('/var/run/docker.sock'))process.exit(13);
const group=(n)=>fs.readFileSync('/sys/fs/cgroup/'+n,'utf8').trim();
if(group('cpu.max')!=='100000 100000'||group('memory.max')!=='268435456'||group('memory.swap.max')!=='0'||group('pids.max')!=='64')process.exit(15);
const tmp=fs.statfsSync('/tmp');
if(tmp.bsize*tmp.blocks!==16777216||tmp.type!==0x01021994)process.exit(16);
fs.writeFileSync('/tmp/check','ok',{flag:'wx'});
if(fs.readFileSync('/tmp/check','utf8')!=='ok')process.exit(17);
if(spawnSync(process.execPath,['--version']).status!==0)process.exit(14);
fs.writeFileSync('/work/out/marker','ok');
process.stdout.write(createHash('sha256').update(fs.readFileSync(process.execPath)).digest('hex'));
`,
    );
    id = E.command(E.createArgs(o.image, 'omni-' + label, label, root, program, true, E.limits));
    const state = E.inspect(id, label);
    if (
      state.State.Status !== 'created' ||
      !E.verifyBudget(state.HostConfig, E.limits) ||
      state.HostConfig.Privileged ||
      !state.HostConfig.ReadonlyRootfs ||
      state.HostConfig.NetworkMode !== 'none'
    )
      throw Error('invalid config');
    const result = await E.start(id, label, E.limits, Date.now() + 10000, always).result;
    if (
      result.code ||
      result.exitCode !== 0 ||
      result.digest !== E.sha(o.executableDigest) ||
      readFileSync(join(root, 'out', 'marker'), 'utf8') !== 'ok'
    )
      throw Error('probe failed');
    return E.sha(
      JSON.stringify([
        o.image,
        o.executableDigest,
        result.digest,
        gatewayProof,
        E.sha(readFileSync(join(root, 'probe.mjs'))),
      ]),
    );
  } finally {
    if (id) {
      E.kill(id, label);
      E.remove(id, label);
    }
    rmSync(root, { recursive: true, force: true });
  }
}

export async function openContainer(input: ContainerOptions): Promise<Result<ContainerCandidate>> {
  if (process.platform !== 'linux') return fail('ISOLATION');
  try {
    const o = Object.freeze({ ...input, inputs: Object.freeze([...input.inputs]) });
    if (
      !validate('Id', o.bootId).ok ||
      !validate('Id', o.spaceId).ok ||
      !validate('Id', o.targetId).ok ||
      !validate('Digest', o.executableDigest).ok
    )
      return fail('INVALID');
    const manifest = snapshot(o);
    const identity = identityOf(o);
    const proof = await qualify(o);
    if (identity !== identityOf(o)) return fail('STALE');
    const provider = new ContainerProvider(o, identity, manifest, proof);
    return ok({
      provider,
      prepareQualification: () => provider.prepareQualification(),
      resourceId: (handle) => provider.resourceId(handle),
      inputDigest: manifest.inputDigest,
      identity,
      workspace: {
        targetId: o.targetId,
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

type Run = {
  supervision?: Controller;
  a: S.Attempt;
  p: S.Policy;
  id: string;
  label: string;
  proof: S.Evidence;
  consumed: boolean;
  aborted: boolean;
  removed: boolean;
  process?: ReturnType<typeof E.start>;
  launched?: Promise<Result<S.Report>>;
  closing?: Promise<Result<S.Evidence>> | undefined;
};
class ContainerProvider implements S.Provider {
  #o: ContainerOptions;
  #identity: string;
  #manifest: ReturnType<typeof snapshot>;
  #proof: string;
  #expires = performance.now() + 60000;
  #active: Run | undefined;
  #qualifying: Promise<Result<void>> | undefined;
  #fence = 0;
  #handles = new WeakMap<S.Handle, Run>();
  #history = new Map<string, S.Evidence>();
  #names = new Set<string>();
  constructor(o: ContainerOptions, identity: string, manifest: ReturnType<typeof snapshot>, proof: string) {
    this.#o = o;
    this.#identity = identity;
    this.#manifest = manifest;
    this.#proof = proof;
  }
  resourceId(handle: S.Handle): Result<string> {
    const run = this.#handles.get(handle);
    return run && !run.removed && E.hex(run.id) ? ok(run.id) : fail('STALE');
  }
  describeCapabilities() {
    const verified = features.slice();
    if (this.#o.gateway) verified.push('gateway');
    if (this.#o.gateway?.checkBroker) verified.push('broker');
    return verified;
  }
  #current() {
    try {
      return (
        this.#manifest.inputDigest === snapshot(this.#o).inputDigest && this.#identity === identityOf(this.#o)
      );
    } catch {
      return false;
    }
  }
  async health() {
    return ok(
      this.#current() && performance.now() < this.#expires ? ('ready' as const) : ('degraded' as const),
    );
  }
  // A cold qualification launches and removes a probe container. Do that
  // before the kernel starts its one-second freshness clock. The normal
  // probe still recomputes the manifest and engine identity at both gates.
  async prepareQualification(): Promise<Result<void>> {
    if (this.#qualifying) return this.#qualifying;
    if (performance.now() < this.#expires - 15000) return ok(undefined);
    if (this.#active) return fail('BUSY');
    this.#qualifying = this.#refresh();
    try {
      return await this.#qualifying;
    } finally {
      this.#qualifying = undefined;
    }
  }
  async #refresh(): Promise<Result<void>> {
    try {
      if (!this.#current()) return fail('STALE');
      const proof = await qualify(this.#o);
      if (this.#active || !this.#current()) return fail('STALE');
      this.#proof = proof;
      this.#expires = performance.now() + 60000;
      return ok(undefined);
    } catch {
      return fail('UNAVAILABLE');
    }
  }
  async probe(bootId: string) {
    if (this.#o.bootId !== bootId || !this.#current()) return fail('UNAVAILABLE');
    if (this.#qualifying || performance.now() >= this.#expires - (this.#active ? 0 : 5000)) {
      const ready = await this.prepareQualification();
      if (!ready.ok) return ready;
    }
    const now = Date.now();
    return S.validate('sb10', {
      backendId,
      revision,
      bootId,
      platform: 'linux',
      arch: process.arch,
      kind: 'container',
      identity: this.#identity,
      observedAt: now,
      until: now + Math.min(2000, Math.floor(this.#expires - performance.now())),
      available: true,
      checks: this.describeCapabilities().map((feature) => ({
        feature,
        level: 'verified',
        proof: this.#proof,
      })),
    });
  }
  #validate(a: S.Attempt, p: S.Policy): Result<void> {
    const key = S.policyDigest(p);
    if (
      !key.ok ||
      key.value !== a.policyDigest ||
      a.bootId !== this.#o.bootId ||
      a.spaceId !== this.#o.spaceId ||
      a.targetId !== this.#o.targetId ||
      p.workspace.targetId !== a.targetId ||
      p.workspace.identity !== this.#manifest.identity ||
      p.workspace.revision !== 1 ||
      p.backendId !== backendId ||
      a.backendId !== backendId ||
      p.backendRevision !== revision ||
      a.backendRevision !== revision ||
      p.revision !== 1
    )
      return fail('DENIED');
    const { program, workspace, budget } = p;
    const entry = program.args[0];
    if (
      !entry ||
      !this.#o.inputs.includes(entry) ||
      !entry.endsWith('.mjs') ||
      !['node', 'check'].includes(program.executable) ||
      program.executableDigest !== this.#o.executableDigest ||
      program.cwd !== '.' ||
      (program.executable === 'check' && program.args.length !== 1) ||
      program.environment.some((k) => !['CI', 'TZ', 'LANG'].includes(k))
    )
      return fail('DENIED');
    const write = workspace.writable.length > 0;
    if (
      workspace.readable.length !== 1 ||
      workspace.readable[0] !== '.' ||
      workspace.denied.length ||
      (write && (workspace.writable.length !== 1 || workspace.writable[0] !== 'out')) ||
      (p.network.mode !== 'offline' && !this.#o.gateway) ||
      (p.credentials.length > 0 && !this.#o.gateway?.checkBroker) ||
      p.requirements.features.some((f) => !this.describeCapabilities().includes(f)) ||
      budget.concurrent !== 1 ||
      (budget.cpuMs !== undefined && (budget.cpuMs < 10 || budget.cpuMs > E.limits.cpuMs)) ||
      (budget.memoryBytes !== undefined &&
        (budget.memoryBytes < 33554432 ||
          budget.memoryBytes >
            (this.#manifest.development ? developmentResources.memoryBytes : E.limits.memoryBytes) ||
          budget.memoryBytes % 4096 !== 0)) ||
      (budget.processes !== undefined &&
        (budget.processes < 8 ||
          budget.processes >
            (this.#manifest.development ? developmentResources.linuxTasks : E.limits.processes))) ||
      (budget.scratchBytes !== undefined &&
        (budget.scratchBytes >
          (this.#manifest.development ? developmentResources.scratchBytes : E.limits.scratchBytes) ||
          budget.scratchBytes % 4096 !== 0)) ||
      budget.wallMs > E.limits.wallMs ||
      budget.outputBytes > E.limits.outputBytes
    )
      return fail('ISOLATION');
    if (performance.now() >= this.#expires || !this.#current()) return fail('STALE');
    if (a.until <= Date.now()) return fail('TIMEOUT');
    return ok(undefined);
  }
  async create(attempt: S.Attempt, policy: S.Policy): Promise<Result<S.Handle>> {
    const parsed = S.validate('sb01', attempt),
      checked = S.validate('sb03', policy);
    if (!parsed.ok || !checked.ok) return fail('INVALID');
    const a = parsed.value,
      p = checked.value;
    if (this.#active) return fail('BLOCKED');
    if (this.#history.has(a.operationId) || this.#names.has(a.environmentId)) return fail('CONFLICT');
    if (a.fence <= this.#fence) return fail('STALE');
    const live = this.#validate(a, p);
    if (!live.ok) return live;
    const key = digest('sb.container.v1', a);
    if (!key.ok) return key;
    const label = key.value;
    const handle = Object.freeze({}) as S.Handle;
    const proof: S.Evidence = { attempt: a, status: 'pending', effect: 'unknown', stopped: false };
    const run: Run = { a, p, id: '', label, consumed: false, aborted: false, removed: false, proof };
    this.#active = run;
    this.#fence = a.fence;
    this.#names.add(a.environmentId);
    this.#history.set(a.operationId, proof);
    try {
      const supervision = claim(this, a);
      if (supervision) run.supervision = supervision;
      run.id = E.command(
        E.createArgs(
          this.#o.image,
          'omni-' + label,
          label,
          this.#o.root,
          p.program,
          p.workspace.writable.length > 0,
          p.budget,
          p.network.mode === 'gateway',
          supervision,
        ),
      );
      const { State, HostConfig } = E.inspect(run.id, label);
      if (
        State.Status !== 'created' ||
        !E.verifyBudget(HostConfig, p.budget) ||
        HostConfig.Privileged ||
        !HostConfig.ReadonlyRootfs ||
        HostConfig.NetworkMode !== 'none'
      )
        throw Error('invalid container');
      this.#handles.set(handle, run);
      return ok(handle);
    } catch {
      return fail('BLOCKED');
    }
  }
  async execute(handle: S.Handle, signal: Signal): Promise<Result<S.Report>> {
    const run = this.#handles.get(handle);
    if (!run) return fail('DENIED');
    if (run.consumed || run.aborted || run.removed) return fail('CONFLICT');
    const live = this.#validate(run.a, run.p);
    if (!live.ok) return live;
    if (signal.aborted) return fail('CANCELLED');
    run.consumed = true;
    try {
      const channel =
        run.p.network.mode === 'gateway'
          ? this.#o.gateway?.open(structuredClone(run.a), structuredClone(run.p), signal)
          : undefined;
      if (channel && !channel.ok) return channel;
      if (!channel && run.p.network.mode === 'gateway') return fail('DENIED');
      try {
        run.process = E.start(
          run.id,
          run.label,
          run.p.budget,
          run.a.until,
          signal,
          channel?.value,
          run.supervision,
        );
      } catch {
        channel?.value.close();
        return fail('UNKNOWN');
      }
      run.launched = run.process.result.then((result) => this.#finish(run, result));
      return await run.launched;
    } catch {
      return fail('UNKNOWN');
    }
  }
  #finish(run: Run, result: E.Exit): Result<S.Report> {
    const write = run.p.workspace.writable.length > 0;
    const usage = { wallMs: result.wallMs, outputBytes: result.bytes, ...result.sampled };
    run.proof =
      result.code || result.exitCode !== 0
        ? {
            attempt: run.a,
            status: 'error',
            effect: write ? 'unknown' : 'none',
            code: write ? 'UNKNOWN' : (result.code ?? 'UNAVAILABLE'),
            stopped: false,
            usage,
          }
        : {
            attempt: run.a,
            status: 'ok',
            effect: write ? 'applied' : 'none',
            resultDigest: result.digest,
            stopped: false,
            usage,
          };
    this.#history.set(run.a.operationId, run.proof);
    const evidence = S.validate('sb11', run.proof);
    if (!evidence.ok) return fail('UNKNOWN');
    return ok({
      evidence: evidence.value,
      ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
    });
  }
  async cancel(handle: S.Handle) {
    const run = this.#handles.get(handle);
    if (!run) return fail('DENIED');
    run.aborted = true;
    run.process?.cancel();
    return ok(undefined);
  }
  async destroy(handle: S.Handle): Promise<Result<S.Evidence>> {
    const run = this.#handles.get(handle);
    if (!run) return fail('DENIED');
    if (run.removed) return S.validate('sb11', run.proof);
    run.closing ??= this.#close(handle, run);
    const response = await run.closing;
    if (!response.ok) run.closing = undefined;
    return response.ok ? S.validate('sb11', response.value) : response;
  }
  async #close(handle: S.Handle, run: Run): Promise<Result<S.Evidence>> {
    await this.cancel(handle);
    if (run.launched) await run.launched;
    try {
      E.kill(run.id, run.label);
      E.remove(run.id, run.label);
      run.removed = true;
      if (run.proof.status === 'pending')
        run.proof = {
          attempt: run.a,
          status: 'error',
          effect: run.consumed ? 'unknown' : 'none',
          code: run.consumed ? 'UNKNOWN' : 'CANCELLED',
          stopped: false,
        };
      run.proof = { ...run.proof, stopped: true, stopDigest: E.sha(this.#identity + run.id + run.label) };
      this.#history.set(run.a.operationId, run.proof);
      if (run.proof.effect !== 'unknown') this.#active = undefined;
      return S.validate('sb11', run.proof);
    } catch {
      return fail('BLOCKED');
    }
  }
  async inspect(attempt: S.Attempt) {
    const parsed = S.validate('sb01', attempt);
    if (!parsed.ok) return parsed;
    const proof = this.#history.get(parsed.value.operationId);
    if (!proof) return ok(undefined);
    return S.sameAttempt(proof.attempt, parsed.value) ? S.validate('sb11', proof) : fail('STALE');
  }
}

/** Recovery-only port, issued to an exclusive host after a boot change. */
export function containerInspector(options: ContainerOptions) {
  const o = Object.freeze({ ...options });
  return {
    async stop(record: S.Registration) {
      const checked = S.validate('sb12', record);
      if (!checked.ok) return checked;
      const { environment, resourceId, providerIdentity } = checked.value;
      const a = environment.attempt;
      if (
        a.bootId === o.bootId ||
        a.backendId !== backendId ||
        a.backendRevision !== revision ||
        a.spaceId !== o.spaceId ||
        a.targetId !== o.targetId ||
        (resourceId && !E.hex(resourceId))
      )
        return fail('STALE');
      const key = digest('sb.container.v1', a);
      if (!key.ok) return key;
      try {
        if (identityOf(o) !== providerIdentity) return fail('STALE');
        const label = key.value;
        const list = () =>
          E.command([
            'container',
            'ls',
            '--all',
            '--no-trunc',
            '--filter',
            'label=omni.attempt=' + label,
            '--format',
            '{{.ID}}',
          ]);
        const id = list();
        if (id) {
          if (!E.hex(id) || (resourceId && resourceId !== id)) return fail('STALE');
          const { Name, Image } = E.inspect(id, label);
          if (Name !== '/omni-' + label || Image !== o.image) return fail('STALE');
          E.kill(id, label);
          E.remove(id, label);
        } else if (resourceId && !E.absent(resourceId)) return fail('BLOCKED');
        if (list() !== '' || identityOf(o) !== providerIdentity) return fail('BLOCKED');
        return ok({
          attempt: a,
          stopDigest: E.sha(providerIdentity + label + (resourceId ?? id) + 'removed'),
        });
      } catch {
        return fail('BLOCKED');
      }
    },
  };
}

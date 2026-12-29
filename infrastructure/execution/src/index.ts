import { connectQualification } from './qualification-v1.js';
import { subscription } from './lease-v1.js';
import { offer, type Controller } from '@omnioperator/sb-providers/lease-v1';
import * as P from '@omnioperator/protocols';
import { sealSet } from '@omnioperator/protocols/isolation-v3';
import { catalog, takeConfiguration, type Catalog } from './development-v1.js';
import { sealProbe } from '@omnioperator/protocols/isolation-v2';
import * as S from '@omnioperator/sb-contracts';
import { attachSettlementReader } from '@omnioperator/sb-recovery/settlement';
import { compilePolicy, matchCapabilities, type Authority, type Snapshot } from '@omnioperator/sb-policy';
import { createSandbox, type Assembly, type Host } from '@omnioperator/sb-sdk';
import {
  bounded,
  containerInspector,
  openContainer,
  openNative,
  openWindows,
  type ContainerOptions,
  type NativeOptions,
  type WindowsOptions,
} from '@omnioperator/sb-providers';

type Source =
  | { readonly kind: 'linux-container'; readonly options: Omit<ContainerOptions, 'bootId'> }
  | { readonly kind: 'macos-seatbelt'; readonly options: Omit<NativeOptions, 'bootId'> }
  | { readonly kind: 'windows-appcontainer'; readonly options: Omit<WindowsOptions, 'bootId'> };
export interface ExecutionPlan extends Pick<Assembly, 'registry' | 'journal' | 'capacity'> {
  readonly version: '2.0.0';
  readonly source: Source;
  readonly identity: string;
  readonly inputDigest: string;
  readonly policy: S.Policy;
  limits(): P.Result<Pick<Authority, 'host' | 'grant' | 'registration' | 'validUntil'>>;
}
export interface Descriptor {
  readonly name: string;
  readonly version: string;
  readonly targetId: string;
  readonly args: Readonly<{ binding: string }>;
  readonly isolation: 'isolated';
}
export interface Execution {
  readonly descriptor: Descriptor;
  readonly definition: {
    declaration: P.Declaration;
    validator: {
      input: string;
      output: string;
      accepts(value: P.JsonObject): boolean;
      returns(value: P.Json): boolean;
    };
  };
  readonly binding: {
    backendId: string;
    revision: number;
    issue(dispatch: P.Dispatch): P.Permit;
    adapter: P.Backend;
  };
  close(): P.Reply<void>;
}
type Ports = Pick<Assembly, 'provider' | 'inspector' | 'resourceId'> & {
  readonly workspace: S.Workspace;
  prepareQualification?(): P.Reply<void>;
};

async function qualify(plan: ExecutionPlan, bootId: string): P.Reply<Ports> {
  const { source } = plan;
  if (source.kind === 'linux-container') {
    const settings = { ...source.options, bootId, inputs: [...source.options.inputs] };
    const opened = await openContainer(settings);
    if (!opened.ok) return opened;
    const { provider, resourceId, inputDigest, identity } = opened.value;
    if (inputDigest !== plan.inputDigest || identity !== plan.identity) return P.fail('STALE');
    return P.ok({
      provider,
      resourceId,
      ...(opened.value.prepareQualification
        ? { prepareQualification: opened.value.prepareQualification }
        : {}),
      inspector: containerInspector(settings),
      workspace: opened.value.workspace,
    });
  }
  if (source.kind === 'windows-appcontainer') {
    const candidate = await openWindows({ ...source.options, bootId });
    if (!candidate.ok) return candidate;
    if (candidate.value.inputDigest !== plan.inputDigest || candidate.value.identity !== plan.identity)
      return P.fail('STALE');
    return P.ok({
      provider: candidate.value.provider,
      inspector: {
        async stop() {
          return P.fail('BLOCKED');
        },
      },
      resourceId: candidate.value.resourceId,
      workspace: candidate.value.workspace,
      prepareQualification: candidate.value.prepareQualification,
    });
  }
  if (source.kind !== 'macos-seatbelt') return P.fail('ISOLATION');
  const candidate = await openNative({ ...source.options, bootId });
  if (!candidate.ok) return candidate;
  return P.ok({
    provider: candidate.value.provider,
    inspector: {
      async stop() {
        return P.fail('BLOCKED');
      },
    },
    workspace: candidate.value.workspace,
  });
}
type Ticket = {
  supervision?: Controller;
  attempt: S.Attempt;
  fingerprint: string;
  binding: string;
  step: 'create' | 'created' | 'execute' | 'running' | 'closed';
  signal?: P.Signal;
};
type Entry = { ticket: Ticket } & (
  | { handle: S.Handle }
  | { refusal: { outcome: P.Outcome; proof: P.StopProof } }
);

// An allocation or pre-launch rejection can be settled only if SB12
// independently confirms both no effect and a stop for this exact SB01.
function refusal(a: S.Attempt, evidence: S.Evidence | undefined, code: P.Code) {
  if (
    evidence?.status !== 'error' ||
    evidence.effect !== 'none' ||
    !S.sameAttempt(a, evidence.attempt) ||
    code === 'UNKNOWN'
  )
    return;
  const proof = stopped(evidence);
  const outcome = P.validate('Outcome', {
    operationId: a.operationId,
    bootId: a.bootId,
    fence: a.fence,
    status: 'error',
    effect: 'none',
    code,
  });
  return proof.ok && outcome.ok ? { proof: proof.value, outcome: outcome.value } : undefined;
}

function stopped(e: S.Evidence): P.Result<P.StopProof> {
  if (!e.stopped || !e.stopDigest) return P.fail('BLOCKED');
  const { backendId, operationId, bootId, fence } = e.attempt;
  return P.validate('StopProof', { backendId, operationId, bootId, fence, stopped: true });
}

function connect(
  host: Host,
  plan: ExecutionPlan,
  s: Snapshot,
  descriptor: Descriptor,
  now: () => number,
  active: Map<string, Ticket>,
  development?: Catalog,
  provider?: object,
): P.Result<Execution> {
  const { backendId, backendRevision: revision } = s.policy;
  const {
    targetId,
    args: { binding },
  } = descriptor;
  const sandbox = host.sandbox;
  const tickets = new WeakMap<P.Permit, P.Dispatch>(),
    environments = new WeakMap<P.Environment, Entry>();
  const accepts = (v: P.JsonObject) =>
    Object.keys(v).length === 1 &&
    (development ? !!development.resolve(v['binding']) : v['binding'] === binding);
  const input = P.digest('p15.v2.input', { binding: 'Digest' }),
    output = P.digest('p15.v2.output', 'Digest');
  if (!input.ok) return input;
  if (!output.ok) return output;
  const declaration = P.validate('Declaration', {
    name: descriptor.name,
    version: descriptor.version,
    isolation: 'isolated',
    approval: true,
    effect: s.policy.workspace.writable.length ? 'write' : 'read',
    input: input.value,
    output: output.value,
  });
  if (!declaration.ok) return declaration;
  // Concurrent submissions may share one in-flight observation for this binding.
  // Never cache it after settlement or reuse a signed probe across requests.
  let observing: P.Reply<S.Observation> | undefined;
  const adapter: P.Backend = {
    async probe() {
      observing ??= sandbox.probe(s.bootId).finally(() => {
        observing = undefined;
      });
      const current = await observing;
      if (!current.ok) return current;
      const o = current.value;
      const time = now(),
        verified = matchCapabilities(s, o, time);
      if (!verified.ok) return verified;
      const fresh = sandbox.prepare(plan.policy);
      if (!fresh.ok) return fresh;
      const fp = host.fingerprint(fresh.value);
      if (!fp.ok || fp.value !== s.fingerprint) return P.fail('STALE');
      if (
        host
          .pending()
          .some(
            (r) =>
              r.environment.attempt.targetId === targetId &&
              (r.environment.state === 'held' || r.environment.state === 'destroyed'),
          )
      )
        return P.fail('BLOCKED');
      if (development)
        return sealSet(
          { backendId, revision, kind: 'isolated', available: true },
          {
            bootId: s.bootId,
            targetId,
            observedAt: o.observedAt,
            until: Math.min(o.until, s.until, o.observedAt + 1000),
          },
          development.requests(),
        );
      return sealProbe(
        { backendId, revision, kind: 'isolated', available: true },
        {
          version: '2.0.0',
          bootId: s.bootId,
          targetId,
          binding,
          observedAt: o.observedAt,
          until: Math.min(o.until, s.until, o.observedAt + 1000),
        },
      );
    },
    async create(raw, permit) {
      const original = tickets.get(permit);
      tickets.delete(permit);
      if (!original || original !== raw) return P.fail('DENIED');
      const parsed = P.validate('Dispatch', raw);
      if (!parsed.ok) return parsed;
      const d = parsed.value;
      const { lease, capability, operationId } = d;
      if (
        lease.bootId !== s.bootId ||
        lease.spaceId !== s.spaceId ||
        lease.targetId !== targetId ||
        d.targetId !== targetId ||
        lease.operationId !== operationId ||
        lease.state !== 'held' ||
        capability.name !== descriptor.name ||
        capability.version !== descriptor.version ||
        !accepts(d.args) ||
        active.has(operationId)
      )
        return P.fail('DENIED');
      const item = development?.resolve(d.args['binding']);
      if (development && (!item || item.fingerprint !== d.fingerprint)) return P.fail('DENIED');
      const hard = Math.min(d.deadline, s.until, item?.intent.expires ?? s.until);
      const watch = provider && item?.policy.network.mode === 'offline' && lease.until < hard;
      const until = watch ? hard : Math.min(lease.until, hard);
      if (!(now() < lease.until)) return P.fail('TIMEOUT');
      if (now() >= until) return P.fail('TIMEOUT');
      const prepared = sandbox.prepare(item?.policy ?? plan.policy);
      if (!prepared.ok) return prepared;
      const fingerprint = host.fingerprint(prepared.value);
      if (!fingerprint.ok || (!development && fingerprint.value !== s.fingerprint)) return P.fail('STALE');
      const attempt: S.Attempt = {
        operationId,
        environmentId: operationId,
        spaceId: s.spaceId,
        targetId,
        bootId: s.bootId,
        fence: lease.fence,
        policyDigest: prepared.value.digest,
        deadline: d.deadline,
        until,
        backendId,
        backendRevision: revision,
      };
      const ticket: Ticket = {
        attempt,
        step: 'create',
        fingerprint: fingerprint.value,
        binding: String(d.args['binding']),
      };
      if (watch && provider) ticket.supervision = offer(provider, attempt, lease);
      active.set(operationId, ticket);
      const created = await sandbox.create(attempt, prepared.value);
      const env = Object.freeze({}) as P.Environment;
      if (!created.ok) {
        active.delete(operationId);
        if (ticket.step !== 'created') return created;
        const record = await sandbox.inspect(attempt);
        const rejected = record.ok && refusal(attempt, record.value, created.error.code);
        if (!rejected) return created;
        // This private P15 reference carries only the two recorded receipts.
        // No SB handle exists and no provider action may be issued through it.
        environments.set(env, { ticket, refusal: rejected });
      } else environments.set(env, { ticket, handle: created.value });
      return P.ok(env);
    },
    async execute(env, signal) {
      const entry = environments.get(env);
      if (entry?.ticket.step !== 'created') return P.fail('DENIED');
      const { ticket } = entry;
      ticket.step = 'execute';
      if ('refusal' in entry) return P.ok(entry.refusal.outcome);
      const a = ticket.attempt;
      ticket.signal = signal;
      const report =
        signal.aborted || now() >= a.until ? P.fail('TIMEOUT') : await sandbox.execute(entry.handle, signal);
      if (!report.ok) {
        // Only a gate refusal before the execute permit was consumed can be
        // resolved here. Never infer the effect of a dispatched write from a stop.
        if (ticket.step !== 'execute') return report;
        const released = await sandbox.destroy(entry.handle);
        const rejected = released.ok && refusal(a, released.value, report.error.code);
        return rejected ? P.ok(rejected.outcome) : report;
      }
      const e = report.value.evidence;
      if (!S.sameAttempt(a, e.attempt) || e.stopped || e.status === 'pending') return P.fail('UNKNOWN');
      return P.validate('Outcome', {
        operationId: a.operationId,
        bootId: a.bootId,
        fence: a.fence,
        status: e.status,
        effect: e.effect,
        ...(e.status === 'ok' ? { result: e.resultDigest } : { code: e.code ?? 'UNKNOWN' }),
      });
    },
    async cancel(env) {
      const entry = environments.get(env);
      if (!entry) return P.fail('DENIED');
      entry.ticket.step = 'closed';
      return 'refusal' in entry ? P.ok(undefined) : sandbox.cancel(entry.handle);
    },
    async destroy(env) {
      const entry = environments.get(env);
      if (!entry) return P.fail('DENIED');
      const { ticket } = entry;
      ticket.step = 'closed';
      if ('refusal' in entry) return P.ok(entry.refusal.proof);
      const result = await sandbox.destroy(entry.handle);
      if (!result.ok) return result;
      if (!S.sameAttempt(ticket.attempt, result.value.attempt)) return P.fail('STALE');
      const proof = stopped(result.value);
      if (proof.ok) active.delete(ticket.attempt.operationId);
      return proof;
    },
    async inspect(id) {
      const log = plan.journal.load();
      if (!log.ok) return log;
      const record = log.value.findLast((r) => r.environment.attempt.operationId === id);
      if (!record) return P.ok(undefined);
      const a = record.environment.attempt;
      if (
        record.providerIdentity !== s.providerIdentity ||
        a.backendId !== backendId ||
        a.backendRevision !== revision ||
        a.spaceId !== s.spaceId ||
        a.targetId !== targetId
      )
        return P.fail('STALE');
      const checked = await sandbox.inspect(a);
      if (!checked.ok) return checked;
      if (!checked.value?.stopped) return P.ok(undefined);
      return stopped(checked.value);
    },
  };
  return P.ok({
    descriptor,
    definition: {
      declaration: declaration.value,
      validator: {
        input: input.value,
        output: output.value,
        accepts,
        returns: (value) => P.validate('Digest', value).ok,
      },
    },
    binding: {
      backendId,
      revision,
      adapter: Object.freeze(adapter),
      issue(dispatch) {
        const permit = Object.freeze({}) as P.Permit;
        tickets.set(permit, dispatch);
        return permit;
      },
    },
    close: () => host.close(),
  });
}

/** Capture policy data before the first await. Only the trusted limits port stays live. */
export function capture(plan: ExecutionPlan): P.Result<ExecutionPlan> {
  try {
    if (plan.version !== '2.0.0') return P.fail('VERSION');
    const parsed = S.validate('sb03', plan.policy);
    if (!parsed.ok) return parsed;
    const source = plan.source;
    if (
      source.kind !== 'macos-seatbelt' &&
      source.kind !== 'linux-container' &&
      source.kind !== 'windows-appcontainer'
    )
      return P.fail('ISOLATION');
    const o = source.options;
    if (
      !P.validate('Id', o.spaceId).ok ||
      o.targetId !== parsed.value.workspace.targetId ||
      source.kind !== parsed.value.backendId ||
      !P.validate('Digest', plan.identity).ok ||
      !P.validate('Digest', plan.inputDigest).ok
    )
      return P.fail('DENIED');
    const fixed: Source =
      source.kind === 'linux-container'
        ? { kind: 'linux-container', options: { ...source.options, inputs: [...source.options.inputs] } }
        : source.kind === 'macos-seatbelt'
          ? { kind: 'macos-seatbelt', options: { ...source.options } }
          : {
              kind: 'windows-appcontainer',
              options: { ...source.options, inputs: [...source.options.inputs] },
            };
    return P.ok({
      version: plan.version,
      identity: plan.identity,
      inputDigest: plan.inputDigest,
      capacity: structuredClone(plan.capacity),
      source: fixed,
      journal: plan.journal,
      registry: plan.registry,
      limits: plan.limits.bind(plan),
      policy: parsed.value,
    });
  } catch {
    return P.fail('INVALID');
  }
}

export async function openExecution(
  plan: ExecutionPlan,
  bootId: string,
  config: P.Digest,
  now: () => number,
  wasReleased: (proof: P.StopProof, space: string, target: string, revision: number) => boolean,
): P.Reply<Execution> {
  let host: Host | undefined;
  let connected = false;
  try {
    const configuration = takeConfiguration(plan);
    const fixed = capture(plan);
    if (!fixed.ok) return fixed;
    const p = fixed.value;
    const { spaceId, targetId } = p.source.options;
    const authority = (): P.Result<Authority> => {
      const current = p.limits();
      return current.ok
        ? P.ok({
            ...current.value,
            bootId,
            spaceId,
            providerIdentity: p.identity,
            inputDigest: p.inputDigest,
          })
        : current;
    };
    const allowed = authority();
    if (!allowed.ok) return allowed;
    const compiled = compilePolicy(allowed.value, p.policy, now());
    if (!compiled.ok) return compiled;
    const snapshot = compiled.value;
    const profile = P.digest('p15.v2.binding', {
      config,
      policy: snapshot.digest,
      approval: snapshot.fingerprint,
    });
    if (!profile.ok) return profile;
    const development = configuration ? catalog(configuration, snapshot, profile.value, now) : undefined;
    const candidate = await bounded(qualify(p, bootId), 15000);
    if (!candidate.ok) return candidate;
    if (
      candidate.value.workspace.targetId !== p.policy.workspace.targetId ||
      candidate.value.workspace.revision !== p.policy.workspace.revision ||
      candidate.value.workspace.identity !== p.policy.workspace.identity
    )
      return P.fail('STALE');
    const active = new Map<string, Ticket>();
    const journal: Assembly['journal'] = {
      load: () => p.journal.load(),
      append: (record) => p.journal.append(record),
    };
    attachSettlementReader(journal, (record) => {
      const a = record.environment.attempt;
      if (
        a.bootId === bootId ||
        a.spaceId !== spaceId ||
        a.targetId !== targetId ||
        !record.evidence ||
        record.providerIdentity !== p.identity ||
        a.backendId !== snapshot.policy.backendId ||
        a.backendRevision !== snapshot.policy.backendRevision
      )
        return false;
      const proof = stopped(record.evidence);
      return proof.ok && wasReleased(proof.value, spaceId, targetId, a.backendRevision);
    });
    const opened = await createSandbox({
      ...candidate.value,
      bootId,
      identity: p.identity,
      now,
      bound: bounded,
      authority(request) {
        const a = authority();
        return development &&
          a.ok &&
          JSON.stringify(request.program.args) !== JSON.stringify(p.policy.program.args)
          ? development.authority(a.value, request)
          : a;
      },
      capacity: p.capacity,
      registry: p.registry,
      journal,
      enforcement: Object.fromEntries(Object.keys(snapshot.policy.budget).map((k) => [k, 'enforced'])),
      permit(a, fp, stage) {
        const ticket = active.get(a.operationId);
        if (
          !ticket ||
          fp !== ticket.fingerprint ||
          (development && !development.resolve(ticket.binding)) ||
          !S.sameAttempt(ticket.attempt, a) ||
          ticket.step !== stage ||
          ticket.signal?.aborted ||
          now() >= a.until
        )
          return P.fail('DENIED');
        ticket.step = stage === 'create' ? 'created' : 'running';
        return P.ok(undefined);
      },
    });
    if (!opened.ok) return opened;
    host = opened.value;
    const observed = await host.sandbox.probe(bootId);
    if (!observed.ok) return observed;
    const matched = matchCapabilities(snapshot, observed.value, now());
    if (!matched.ok) return matched;
    const descriptor: Descriptor = Object.freeze({
      name: 'sandbox.run',
      version: development ? '3.0.0' : '2.0.0',
      targetId,
      args: Object.freeze({ binding: profile.value }),
      isolation: 'isolated',
    });
    const link = development ? subscription(plan) : undefined;
    if (link)
      link.receive = (lease) => {
        const ticket = active.get(lease.operationId);
        if (
          !ticket?.supervision ||
          ticket.step === 'closed' ||
          ticket.signal?.aborted ||
          !development?.resolve(ticket.binding)
        )
          return;
        ticket.supervision.update(lease);
      };
    const wired = connect(
      host,
      p,
      snapshot,
      descriptor,
      now,
      active,
      development,
      link ? candidate.value.provider : undefined,
    );
    if (wired.ok && development && configuration) {
      const warm = candidate.value.prepareQualification;
      connectQualification(configuration.allowed, async (binding) => {
        if (!warm || !development.resolve(binding)) return P.fail('DENIED');
        const ready = await bounded(warm(), 15000);
        if (!ready.ok) return ready;
        return development.resolve(binding) ? P.ok(undefined) : P.fail('DENIED');
      });
      configuration.ready(development.port);
    }
    connected = wired.ok;
    return wired;
  } catch {
    return P.fail('UNAVAILABLE');
  } finally {
    if (host && !connected) await host.close();
  }
}

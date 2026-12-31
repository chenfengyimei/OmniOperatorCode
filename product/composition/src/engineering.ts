import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { proposeIntegration } from '@omnioperator/coding-pack/governance-v1';
import { observedActions } from '@omnioperator/coding-pack/project-v2';
import { openTaskWorkbench } from '@omnioperator/coding-pack/workbench-v1';
import { bindScope, type FileEntry, hash, type Scope } from '@omnioperator/cp-core';
import { createCodingHost } from '@omnioperator/engineering-host';
import { snapshotInput } from '@omnioperator/engineering-host/snapshot-v1';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { type Options, openProject } from '@omnioperator/owa-composition';
import { control } from '@omnioperator/owa-composition/control-v1';
import { withWorkScope, workResult } from '@omnioperator/owa-composition/module-v1';
import { validate as checkRecord } from '@omnioperator/pd-contracts';
import { cleanText, requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { fail, type Result } from '@omnioperator/protocols';
import { bindingOf, type ExecutionRef, openContent } from '@omnioperator/protocols/isolation-v4';
import { gateway, type ModelSource } from '@omnioperator/rt-gateway';
import { bindObjective } from '@omnioperator/rt-gateway/turn-v1';
import type { ModelBinding as ModelSettings } from '@omnioperator/wb-contracts';
import { developerCriteria, engineeringLimits, maxEngineeringSlots } from './build-budget.js';
import { additionalChecks, extendedRegression, insideDirectories } from './build-files.js';
import { manifestBinding } from './build-inputs.js';
import { summarizeCases } from './cases.js';
import { teamDriver } from './development-team.js';
import { diagnosticOutput, diagnostics, workerToolNames } from './diagnostics.js';
import { BuildStopped, buildCapacity, pinnedEntries } from './engineering-capacity.js';
import { jobPlatform, prepareJob } from './engineering-isolation.js';
import { inputBinding, outputBinding, type Plan } from './engineering-plan.js';
import { acquireJobRuntime } from './engineering-runtime.js';
import { engineeringValidator } from './engineering-validator.js';
import { observationTool, type ExecutionObservation } from './execution-receipts.js';
import { observationPrompt, workerPrompt } from './harness-prompts.js';
import { engineeringSource } from './main.js';
import { projectMcp } from './mcp.js';
import { scopeSuffix } from './model-context.js';
import { observeTask, observeWorker } from './observed-work.js';
import { materialize, openSource } from './snapshot.js';
import { engineeringFloor, engineeringLeaseMs } from './turn-budget.js';
import { type FailedTest, suiteController } from './verification.js';
import type { Issued, Proof } from './worker-receipts.js';
import { workerStops } from './worker-stops.js';
import { approvedWorkerHistory, observeMessages } from './worker-thread.js';

export { fitsInstruction } from './build-budget.js';
export {
  BuildStopped,
  buildCapacity,
  pinnedEntries,
  requireCapacity,
  requiredRequests,
} from './engineering-capacity.js';
export type { Plan } from './engineering-plan.js';
export { checkReference, inputBinding, outputBinding, prepareBuild } from './engineering-plan.js';

// Creation roots are a separate candidate-only grant. Original files use
// the exact read and write lists, including during restoration.
type WorkerScope = Scope & { create?: string[] };

function take<T>(r: Result<T>): T {
  if (!r.ok) throw Error('REVIEW');
  return r.value;
}

export function prepareTeam(
  db: Journal,
  id: string,
  plan: Plan,
  meter: Instrument,
  s: ModelSettings,
  live: () => boolean,
) {
  if (plan.spec.commandOnly) return;
  return teamDriver(db, id, plan, meter, s, proposeIntegration, live);
}

// OW planning may ask once more with a fixed repair suffix. Only replace
// the top-level field of the exact serialized plan, never arbitrary text.
export function expandPlan(raw: string, reference: string, text: string) {
  const suffix = ' Correct invalid structure or references.';
  const end = raw.endsWith(suffix) ? suffix : '';
  const body = raw.slice(0, raw.length - end.length);
  let plan: { kind: unknown; objective: unknown; criteria: unknown; profiles: unknown; instruction: unknown };
  try {
    plan = JSON.parse(body);
  } catch {
    throw Error('DENIED');
  }
  requireThat(
    plan?.kind === 'plan' &&
      plan.objective === reference &&
      typeof plan.criteria === 'string' &&
      Array.isArray(plan.profiles) &&
      typeof plan.instruction === 'string' &&
      JSON.stringify({
        kind: plan.kind,
        objective: reference,
        criteria: plan.criteria,
        profiles: plan.profiles,
        instruction: plan.instruction,
      }) === body,
    'DENIED',
  );
  return JSON.stringify({ ...plan, objective: text }) + end;
}
export type Instrument = {
  context?: import('./model-context.js').PromptContext;
  assigned?: () => void;
  guidance?: import('./team-tasks.js').Guidance;
  reserve?: import('./team-tasks.js').Reserve;
  available?: () => number;
  credential?: () => string;
  failure?: (reason: string, rejected?: boolean) => void;
  started: () => void;
  usage: (n: number) => void;
  valid: () => boolean;
};

export async function build(
  directory: string,
  db: Journal,
  id: string,
  objective: string,
  s: ModelSettings,
  plan: Plan,
  instrument: Instrument,
  signal: AbortSignal,
  upstream?: ModelSource,
) {
  const { spec, content, chunks } = plan;
  requireThat(!spec.direct || (!spec.mandate && !spec.independentReview), 'DENIED');
  const { image, executableDigest } = spec;
  const observation = spec.commandOnly ? observationTool(spec) : undefined;
  const commands: ExecutionObservation[] = [];
  const platform = jobPlatform(directory, spec);
  const ticket = checkRecord('pd12', db.need('approval', id));
  requireThat(
    ticket.run === id &&
      ticket.project === db.project &&
      ticket.action === 'execute' &&
      ticket.state === 'approved' &&
      ticket.expires > Date.now(),
    'DENIED',
  );
  // Reconstruct the pinned source from the already authenticated content
  // parts before opening the container. This lets the guest receive one
  // immutable snapshot while the later channel read still verifies the same
  // parts and tree digest.
  const initialEntries = pinnedEntries(plan);
  const writablePaths = new Set(spec.writable);
  const creatable = insideDirectories(spec.createRoots);
  // A small host/guest clock offset must not put a valid grant beyond
  // the kernel's one-day identity bound. Never extend either signed date.
  const expires = Math.min(spec.expires, ticket.expires, Date.now() + engineeringLeaseMs);
  const live = () =>
    Date.now() < expires &&
    !signal.aborted &&
    instrument.valid() &&
    db.get<number>('workspace', 'revision') === spec.workspaceRevision;
  requireThat(live(), 'DENIED');
  if (spec.mirror && !upstream) {
    const trust = db.need<{ trust: number }>('binding', id).trust;
    const src = openSource(db, spec.mirror, live);
    const summary = await materialize(
      join(directory, 'snapshots', String(trust)),
      id,
      spec.mirror,
      src.entries,
      live,
      async (keys) => src.read(keys),
    );
    src.verify();
    db.atomic(() => db.put('materialized', id, { ...summary, run: id, trust }));
  }
  await delay(0, undefined, { signal });
  const job = await prepareJob(
    directory,
    id,
    spec,
    platform,
    (size) => snapshotInput(initialEntries, size),
    signal,
  );
  const { output, source, identity } = job;
  const ref: ExecutionRef = {
    version: '4.0.0',
    project: db.project,
    job: id,
    snapshot: spec.base,
    manifest: spec.manifest,
    workspaceRevision: spec.workspaceRevision,
    guest: hash(identity),
    bootId: source.options.bootId,
    generation: db.generation,
    toolchain: hash([image, executableDigest, spec.suite]),
    inputs: inputBinding(spec),
    outputs: outputBinding(spec),
    delivery: hash(['candidate-only', id]),
    approval: ticket.digest,
    until: expires,
  };
  const binding = take(bindingOf(ref));
  db.atomic(() => db.put('execution-ref', id, { ref, binding }));
  const channel = take(
    openContent(ref, content, {
      now: Date.now,
      current: (value) =>
        value === binding && live() && db.get<number>('workspace', 'revision') === spec.workspaceRevision,
      read: (name, start, length) => {
        const bytes = chunks.get(name);
        requireThat(bytes, 'DENIED');
        return bytes.subarray(start, start + length);
      },
    }),
  );
  let entries: FileEntry[];
  try {
    await delay(0, undefined, { signal });
    entries = [];
    let processed = 0;
    for (const [i, file] of content.entries()) {
      const name = spec.files[i];
      requireThat(name && hash(['content', name]) === file.name, 'CONFLICT');
      const parts = [];
      for (const part of file.parts) {
        const data = take(channel.read(part));
        parts.push(data);
        processed += data.length;
        if (processed >= 4 * 1024 * 1024) {
          await delay(0, undefined, { signal });
          processed = 0;
        }
      }
      const text = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(parts));
      // pinnedEntries has already proved the whole tree. Exact equality
      // binds each authenticated block without hashing that tree a second time.
      requireThat(initialEntries[i]?.[0] === name && initialEntries[i]?.[1] === text, 'CONFLICT');
      entries.push([name, text]);
    }
    requireThat(entries.length === initialEntries.length, 'CONFLICT');
    await delay(0, undefined, { signal });
  } finally {
    channel.close();
  }
  const prior = new Map(entries);
  const backendId = source.kind;
  const subject = { spaceId: id, principalId: 'worker' };
  let primary: ReturnType<typeof createCodingHost> | undefined;
  let workbench: ReturnType<typeof openTaskWorkbench> | undefined;
  const auxKeys = new Set<string>();
  const seen = new Set<string>();
  let active = '',
    assigned = '',
    scope: WorkerScope | undefined;
  const baseTools = observation ? [] : ['read', 'edit', 'test'];
  const execution = platform.kind === 'windows-appcontainer' ? 'windows-powershell' : 'linux-bash';
  const tools = [...workerToolNames(execution, s.provider, spec.extras, spec)];
  requireThat(
    spec.extras.every((name) => tools.includes(name)),
    'DENIED',
  );
  const resources = new AsyncDisposableStack();
  try {
    const { journal, pack, candidate, kernel } = acquireJobRuntime(resources, job, spec, {
      id,
      expires,
      baseTools,
      live,
      current: () => ({ active, assigned, generation: db.generation }),
    });
    // Only this loop can approve operations for this fresh job. Read back
    // their exact keys instead of decoding the whole project's tool history.
    function issued() {
      return [...seen].map((key) => {
        const op = db.get<Issued>('operation', key);
        requireThat(op?.key === key, 'REVIEW');
        return op;
      });
    }
    function stops(records: Issued[], facts: Proof[], extras: Proof[], outcome: 'report' | 'stopped') {
      return workerStops(
        { run: id, assignment: assigned, backend: backendId, identity, auxiliary: auxKeys },
        records,
        take(journal.load()),
        facts,
        extras,
        outcome,
      );
    }
    resources.defer(async () => {
      await workbench?.close();
    });
    resources.defer(async () => {
      await kernel.kernel.close();
    });
    take(await kernel.kernel.start());
    const api = take(kernel.kernel.management()),
      admin = take(api.admin('approval', id));
    const connected = take(await api.connect(take(api.admin('identity', id)), subject, expires));
    // Keep the expensive container refresh outside K06. This does not start
    // an operation, relax the fresh probe or authorize a retry of a write.
    const client: typeof connected = {
      ...connected,
      async submit(grantId, request) {
        const binding = request.args['binding'];
        if (typeof binding !== 'string' || !live()) return fail('DENIED');
        const ready = await kernel.prepareQualification(binding);
        if (!ready.ok) return fail('ISOLATION');
        if (!live()) return fail('DENIED');
        return connected.submit(grantId, request);
      },
    };
    const grant = take(
      await api.grant(take(api.admin('grants', id)), {
        subject,
        action: 'invoke',
        capability: { name: 'sandbox.run', version: '3.0.0', generation: 1 },
        approval: true,
        targetId: 'root',
        until: expires,
      }),
    );
    const capacity = spec.verification ? undefined : buildCapacity(spec, s, ticket.digest);
    const { perRun, limits } = capacity ?? engineeringLimits(s, spec.context?.window);
    const requests = spec.mandate?.kinds ?? [];
    const replacing = requests.includes('takeover');
    const checks = new Map<string, string>();
    function confirm(kind: (typeof requests)[number], facts: unknown) {
      requireThat(live() && requests.includes(kind) && !checks.has(kind), 'REVIEW');
      checks.set(kind, hash([id, kind, ticket.digest, facts]));
    }
    // The scheduler conservatively holds a cancelled attempt's entire
    // reservation. Provision for that attempt before starting, never reclaim
    // unknown usage. Tool access and project spend remain independently gated.
    const slots = replacing ? maxEngineeringSlots : spec.independentReview ? 3 : 2;
    const budget = {
      // OWA reserves each profile separately before release. Model spending
      // still uses the one product hold and the user's per-turn limits.
      tokens: slots * perRun.tokens,
      costMicros: slots * perRun.costMicros,
      steps: slots * perRun.steps,
      tools: slots * perRun.tools,
    };
    const actual = spec.verification
      ? suiteController(s.model, spec.direct)
      : (upstream ??
        engineeringSource(
          s,
          db.project,
          id,
          spec.extras,
          { ...spec, execution },
          instrument.credential,
          instrument.failure,
          observeMessages(db, id, spec.files, true, instrument.assigned, initialEntries),
          db.get<{ text: string }>('input', id)?.text ?? objective,
          !spec.verification
            ? approvedWorkerHistory(db, id, objective.slice(spec.context?.historyUnits ?? 0))
            : undefined,
          prepareTeam(db, id, plan, instrument, s, live),
          instrument,
        ));
    // A bridge has a single authenticated model lane. Workers may overlap
    // computation, but metering and stream replies must stay paired.
    let lane = Promise.resolve();
    const source: ModelSource = {
      model: s.model,
      async *stream(req, inner) {
        const turn = Promise.withResolvers<void>();
        const previous = lane;
        lane = turn.promise;
        await previous;
        try {
          requireThat(live() && !inner.aborted, 'DENIED');
          const current = AbortSignal.any([inner, signal]);
          const prepared = upstream ? req : await projectMcp(req, spec, db, id, live, current);
          requireThat(live() && !current.aborted, 'DENIED');
          if (!spec.verification && upstream) instrument.started();
          for await (const f of actual.stream(prepared, current)) {
            if (upstream && !spec.verification && f.kind === 'usage' && f.usage)
              instrument.usage(f.usage.input + f.usage.output);
            yield f;
          }
        } finally {
          turn.resolve();
        }
      },
    };
    let reviewerId = '',
      previousReviewer = '';
    const reviewAccess = new Set<string>();
    let held = false,
      stopped = false;
    // Hold the original reviewer before any provider dispatch. This profile
    // has no tools, grants, physical workspace or ability to claim K12 leases.
    const heldSource: ModelSource = {
      model: s.model,
      async *stream(_, cancel) {
        held = true;
        if (!cancel.aborted)
          await new Promise<void>((resolve) =>
            cancel.addEventListener('abort', () => resolve(), { once: true }),
          );
        stopped = cancel.aborted;
        if (!stopped) throw Error('REVIEW');
        return;
      },
    };
    const approved = bindObjective(
      cleanText(objective.slice(spec.context?.historyUnits ?? 0)) + scopeSuffix(spec),
    );
    const runtime = runtimeAdapter({ memory: true, maxWorkers: 2 }, (assignment, profile, ws) => {
      requireThat(!spec.direct || profile === 'developer', 'DENIED');
      const main = profile === 'main';
      const reviewer = spec.independentReview && profile === 'reviewer';
      const hold = reviewer && replacing && !previousReviewer;
      const system = reviewer
        ? 'Independent reviewer. Inspect the acceptance criteria only. Do not claim to have run code. Give a concrete regression check and its expected result. Return only JSON {"summary":"a concrete check with expected behavior","remaining":[],"artifacts":[],"requests":[],"risks":[]}.'
        : main && spec.independentReview
          ? 'Plan exactly TWO independent parallel tasks. Keep local, profile, criteria and requires exactly as shown. No prose or Markdown. Return only this JSON array with both objectives filled in. [{"local":"repair","profile":"developer","objective":"briefly summarize the change, paths and constraints","criteria":"pass unit","requires":[]},{"local":"review","profile":"reviewer","objective":"propose a regression check with expected behavior for this change","criteria":"independent verification strategy","requires":[]}]'
          : main && observation
            ? 'Delegate only the requested read-only execution. Replace the objective and return only this JSON array. [{"local":"check","profile":"developer","objective":"describe the requested command or fixed check","criteria":"report the actual result and exit code","requires":[]}]'
            : main
              ? 'Return only this one-task JSON array. Replace only the objective with a concrete task in the user’s language. End at the closing bracket. [{"local":"repair","profile":"developer","objective":"describe the requested change and checks","criteria":"pass unit","requires":[]}]'
              : observation
                ? observationPrompt
                : workerPrompt;
      const agent = {
        id: assignment,
        identity: subject,
        bindings: [],
        config: {
          definition: { id: 'coding', revision: 1, model: s.model, system, tools: [] },
          limits: { ...limits },
          outputFloor: engineeringFloor(s.provider, limits.output),
          price: { input: s.rate, output: s.rate, cached: s.rate, revision: 1 },
          ...(main || reviewer
            ? {}
            : {
                continueOnLimit: true,
                requireToolUse: true,
                requireFinalTool: true,
                requiredTools: observation ? [observation] : spec.verification ? ['test'] : ['edit', 'test'],
              }),
        },
        gateway: gateway(hold ? heldSource : source, {
          binding: assignment,
          allow: (r) =>
            live() &&
            (!reviewer || reviewAccess.has(assignment)) &&
            (main || reviewer ? !r.tools.length : r.tools.every((t) => tools.includes(t.name))),
        }),
      };
      if (!reviewer) approved.bind(agent.gateway, main ? expandPlan : undefined);
      if (main) return agent;
      if (reviewer) {
        requireThat(!reviewerId && ws === 'analysis', 'DENIED');
        if (hold) previousReviewer = assignment;
        reviewerId = assignment;
        reviewAccess.add(assignment);

        const actor = { spaceId: id, principalId: replacing && !hold ? 'replacement' : 'reviewer' };
        return { ...agent, identity: actor };
      }
      requireThat(!assigned && profile === 'developer', 'DENIED');
      assigned = assignment;
      scope = {
        actor: subject.principalId,
        assignment,
        project: id,
        revision: 1,
        workspace: ws,
        generation: db.generation,
        tools:
          observation === 'bash'
            ? ['bash', 'shell', 'read']
            : diagnostics(spec).length
              ? [...tools, 'shell']
              : tools,
        expires,
        policy: manifestBinding([spec, binding]),
        read: spec.files,
        write: spec.writable,
        create: spec.createRoots,
      };
      active = bindScope(scope, Date.now, () => active).binding;
      const options = {
        ledger: candidate.ledger,
        scope,
        host: kernel,
        client,
        subject,
        now: Date.now,
        current: () => (live() ? active : ''),
        grantId: grant.id,
        targetId: 'root',
        outputs: output,
        entries: initialEntries,
        suites: { unit: spec.suite },
        ...(extendedRegression(spec.regression) && { extendedChecks: true }),
        ...(diagnostics(spec).length && { diagnosticOutput, diagnosticBytes: Math.max(3200, job.pageBytes) }),
        ...(observation === 'bash' && {
          observeDiagnostic: (item: ExecutionObservation) => commands.push(item),
          emptyDiagnostic: spec.emptyDiagnostic === true,
        }),
        additionalChecks: (files: string[]) =>
          additionalChecks(files, spec.checkBase ?? spec.files, spec.regression, execution, spec),
      };
      const base =
        !pack ||
        spec.verification ||
        spec.extras.length ||
        spec.createRoots?.length ||
        diagnostics(spec).length
          ? createCodingHost(options)
          : pack.attach(options);
      primary = base;
      // CP checks file readability internally for a diagnostic. That does
      // not expose a second user-callable tool to the observation Worker.
      const bindings = base.bindings.filter((binding) => tools.includes(binding.spec.name));
      if (spec.extras.length) {
        const service = spec.extensions.find((e) => e.kind !== 'skill');
        const file = 'services/' + service?.id + '.mjs';
        workbench = openTaskWorkbench(options, {
          activeTree: () =>
            base.inspect().pending.length
              ? ''
              : candidate.ledger.pending(ws).length
                ? spec.base
                : base.candidate().digest,
          allowed: (name) => live() && tools.includes(name) && spec.extras.includes(name),
          ...(service
            ? {
                mcp: {
                  server: file,
                  program: prior.get(file) ?? '',
                  tool: service.id,
                  schema: { type: 'object' },
                },
              }
            : {}),
        });
        bindings.push(
          ...workbench.bindings.filter(
            (b) => tools.includes(b.spec.name) && spec.extras.includes(b.spec.name),
          ),
        );
        requireThat(bindings.length === tools.length, 'DENIED');
      }
      return {
        ...agent,
        bindings,
        config: {
          ...agent.config,
          definition: { ...agent.config.definition, tools: bindings.map((b) => b.spec.name) },
        },
      };
    });
    function observations() {
      if (observation === 'bash') return commands.slice();
      requireThat(observation === 'test' && primary, 'REVIEW');
      return primary.facts().map(({ key, operationId, digest, kind, test }) => {
        requireThat(kind === 'test' && test, 'REVIEW');
        return { key, operationId, digest, candidate: test.candidate, exit: test.exit };
      });
    }
    let verified: string | undefined;
    let failed: FailedTest | undefined;
    let incomplete: 'NO_CHANGE' | 'NO_PROGRESS' | undefined;
    // A deterministic proof failure requires review. Waiting on a completed
    // worker until the entire host deadline cannot change its receipts.
    let validationFailed = false;
    const jobOptions: Options = {
      projectId: id,
      owner: 'owner',
      runtime,
      budget,
      perRun,
      // During takeover advance only after release() returns. An event tick
      // scheduled by the handoff transaction could otherwise race RT14.
      autonomous: !replacing,
      concurrency: spec.independentReview ? 2 : 1,
      profiles: [
        ...(spec.independentReview
          ? [
              {
                id: 'reviewer',
                role: 'reviewer',
                model: s.model,
                capabilities: [],
                workspace: 'analysis',
                window: limits.window,
                cost: 1,
                concurrency: 1,
                canPropose: false,
              },
            ]
          : []),
        {
          id: 'developer',
          role: 'developer',
          model: s.model,
          capabilities: tools,
          workspace: 'candidate',
          window: limits.window,
          cost: 1,
          concurrency: 1,
          canPropose: false,
        },
      ],
      authorize: () => live(),
      ...(replacing
        ? {
            transfer: async (old, next) => {
              const before = host.observe(old.id);
              requireThat(
                live() &&
                  held &&
                  stopped &&
                  old.id === previousReviewer &&
                  old.id === reviewerId &&
                  old.generation === 1 &&
                  next === 'reviewer' &&
                  before?.state === 'cancelled' &&
                  before.operations.length === 0,
                'REVIEW',
              );
              const revoked = reviewAccess.delete(old.id);
              reviewerId = '';
              return {
                assignmentId: old.id,
                generation: old.generation,
                revoked,
                stopped,
                effectsSettled: before.operations.length === 0,
                workspaceFree: !reviewAccess.size,
                replacementGranted: live() && revoked,
              };
            },
          }
        : {}),
      validator: engineeringValidator({
        id,
        spec,
        backendId,
        binding,
        entries,
        prior,
        writablePaths,
        creatable,
        journal: db,
        primary: () => primary,
        observations,
        scope: () => scope,
        restore: (key, workerScope) => candidate.restore(key, workerScope),
        issued,
        stopProofs: stops,
        auxiliaryKeys: auxKeys,
        requests,
        confirm,
        reviewerId: () => reviewerId,
        setVerified: (value) => {
          verified = value;
        },
        setFailed: (value) => {
          failed = value;
        },
        setIncomplete: (value) => {
          incomplete = value;
        },
        markValidationFailed: () => {
          validationFailed = true;
        },
      }),
    };
    // A recheck uses the existing fixed, zero-model controller. Its negative exit is an independent result.
    const scoped = capacity !== undefined;
    const host = openProject(
      scoped
        ? withWorkScope(jobOptions, {
            scope: () => capacity.scope,
            available: () => ({
              authorized: live() && ticket.expires > Date.now(),
              environment: backendId,
              requests: capacity.requests,
            }),
            snapshot(allocation) {
              requireThat(primary && assigned === allocation.id && live(), 'REVIEW');
              const head = primary.candidate();
              const currentNames = new Set(head.files.map(([name]) => name));
              requireThat(
                head.files.length >= prior.size && [...prior.keys()].every((file) => currentNames.has(file)),
                'REVIEW',
              );
              const changed = head.files
                .filter(([file, text]) => prior.get(file) !== text || !prior.has(file))
                .map(([file]) => file);
              requireThat(
                changed.every((file) => writablePaths.has(file) || (!prior.has(file) && creatable(file))),
                'REVIEW',
              );
              if (observation) {
                requireThat(!changed.length && head.digest === spec.base, 'REVIEW');
                return {
                  candidate: head.digest,
                  changed,
                  actions: observations().map(({ key, operationId, digest, candidate }) => ({
                    kind: 'read' as const,
                    target: candidate,
                    key,
                    operationId,
                    digest,
                  })),
                };
              }
              const actions = observedActions(primary).map((a) =>
                a.kind === 'test' && a.covers
                  ? { ...a, covers: a.covers.filter((file) => !prior.has(file)) }
                  : a,
              );
              return { candidate: head.digest, changed, actions };
            },
          })
        : jobOptions,
    );
    try {
      await host.ready;
      const c = host.connect();
      // Persist a status projection only. Goals, contracts, prompts and tool input
      // remain in their owning systems and never reach the HTTP read scope.
      const { explain } = control(host);
      let cursor = '';
      function observe() {
        const liveTasks = c.listTasks();
        const tasks = liveTasks.map(({ id: task, goalId, state, generation, revision, profile }) => ({
          run: id,
          id: task,
          goalId,
          state,
          generation,
          revision,
          profile,
        }));
        const workers = host.allocations().map(({ id: assignment, taskId, state, generation, attempt }) => ({
          run: id,
          id: assignment,
          taskId,
          state,
          generation,
          attempt,
        }));
        const summaries = tasks.map((t) => summarizeCases(t.id, explain(t.id), checks));
        const next = JSON.stringify([tasks, workers, summaries]);
        if (next === cursor) return;
        db.atomic(() => {
          for (const t of tasks) observeTask(db, t);
          for (const { id: task, goalRevision, planId, workstream, requires } of liveTasks) {
            db.put('web-dependencies', task, { task, run: id, goalRevision, planId, workstream, requires });
          }
          db.event({ kind: 'organization.changed', subject: id, run: id, revision: db.generation });
          for (const w of workers) observeWorker(db, w);
          for (const s of summaries) db.put('case-view', s.task, s);
        });
        cursor = next;
      }
      const goal = c.createGoal(id, {
        objective: approved.reference,
        criteria: observation
          ? 'Observe and report the requested execution and exit code. No edits.'
          : developerCriteria,
        deadline: expires,
        priority: 'normal',
        budget,
      });
      // A rejected, fully settled plan has no tool effects. The approved
      // developer owns the original scope, including the same module roster
      // and dependencies. Never replace an independent review or retry a denial.
      const singleDeveloper = () =>
        host.commitPlan(randomUUID(), goal.id, goal.revision, 0, [
          {
            local: spec.direct ? 'direct' : 'repair',
            profile: 'developer',
            objective: goal.objective,
            criteria: goal.criteria,
            requires: [],
          },
        ]);
      const result = spec.direct
        ? singleDeveloper()
        : await host.plan(randomUUID(), goal.id).catch((error: unknown) => {
            if (
              !(error instanceof Error) ||
              !['PLAN_REJECTED', 'DENIED', 'MODEL', 'BUDGET'].includes(error.message) ||
              spec.verification ||
              spec.independentReview ||
              !live() ||
              assigned ||
              c.listTasks().length ||
              host.allocations().length ||
              db.list<{ id: string }>('operation').some((op) => op.id === id)
            )
              throw error;
            if (error.message === 'PLAN_REJECTED') return singleDeveloper();
            // A real refusal is never a structural correction. Seal the
            // empty ledger so a confirmed pre-dispatch stop can be told
            // apart from losing the execution bridge mid-operation.
            requireThat(!candidate.ledger.pending('candidate').length, 'REVIEW');
            db.atomic(() => db.put('execution-evidence', id, { binding, proofs: [] }));
            throw new BuildStopped(error.message === 'BUDGET' ? 'BUDGET' : 'PLAN_REJECTED');
          });
      // The Web conversation uses this durable event to show the Main → Work
      // handoff in the original chat. The task projection remains the source
      // of truth for assignments, while this event gives the user a readable
      // milestone even before the first worker heartbeat arrives.
      db.atomic(() => {
        const run = db.need<{ session: string; revision: number }>('run', id);
        db.event({
          // Direct Work has no Main planner. Keep the same durable milestone
          // shape while using a label that matches the actual lane.
          kind: spec.direct ? 'model.dispatch' : 'model.plan',
          subject: id,
          run: id,
          session: run.session,
          revision: run.revision,
        });
      });
      const required = spec.independentReview ? 2 : 1;
      requireThat(
        result.tasks.length === required && new Set(c.listTasks().map((t) => t.profile)).size === required,
        'REVIEW',
      );
      const change = host.intervention.change;
      const tasksAtPlan = c.listTasks();
      const dev = tasksAtPlan.find((t) => t.profile === 'developer');
      requireThat(dev, 'REVIEW');
      const cases = requests
        .filter((k) => k !== 'takeover')
        .map((kind) => {
          const r = c.requestIntervention(
            randomUUID(),
            dev.id,
            dev.revision,
            kind,
            'owner requested ' + kind,
          );
          const target =
            kind === 'domain'
              ? 'acceptance'
              : kind === 'human'
                ? 'owner'
                : kind === 'review'
                  ? 'validator'
                  : 'reviewer';
          for (const phase of ['evaluating', 'approved', 'assigned', 'running'] as const)
            change(randomUUID(), r.id, phase, target);
          return r;
        });
      let transferred = false;
      while (live()) {
        if (replacing) await host.tick();
        if (replacing && !transferred && held) {
          const prior = c.listTasks().find((t) => t.profile === 'reviewer');
          requireThat(prior?.state === 'running' && prior.assignment === previousReviewer, 'REVIEW');
          const i = c.requestIntervention(
            randomUUID(),
            prior.id,
            prior.revision,
            'takeover',
            'owner requested independent reviewer replacement',
          );
          for (const phase of ['evaluating', 'approved', 'assigned', 'running'] as const)
            change(randomUUID(), i.id, phase, 'reviewer');
          const packet = await host.intervention.takeover(i.id, 'reviewer');
          requireThat(packet.previous === previousReviewer && packet.operations.length === 0, 'REVIEW');
          change(randomUUID(), i.id, 'verifying');
          change(randomUUID(), i.id, 'resolved', undefined, packet.digest);
          confirm('takeover', packet.digest);
          transferred = true;
          await host.tick();
        }
        observe();
        requireThat(!validationFailed, 'REVIEW');
        if (failed) {
          const [task] = c.listTasks();
          const [worker] = host.allocations();
          const decisions = c.getReport(goal.id).acceptance;
          requireThat(
            live() &&
              task?.id === dev.id &&
              task.state === 'replanning' &&
              worker?.id === assigned &&
              worker.state === 'settled' &&
              decisions.length === 1 &&
              decisions[0]?.taskId === dev.id &&
              decisions[0].verdict === 'rejected' &&
              !candidate.ledger.pending('candidate').length,
            'REVIEW',
          );
          return failed;
        }
        const tasks = c.listTasks();
        const developer = tasks.find((task) => task.id === dev.id && task.assignment === assigned);
        // A settled Worker can also terminate on an invalid report or a
        // runtime failure. Return a negative receipt only after matching every
        // issued operation to its stop evidence. Unknown effects stay fenced.
        if (incomplete || developer?.state === 'failed') {
          const allocations = host.allocations();
          requireThat(
            live() &&
              !spec.verification &&
              !spec.https &&
              !spec.extras.length &&
              !spec.independentReview &&
              developer &&
              (developer.state === 'failed' || developer.state === 'replanning') &&
              allocations.length === 1 &&
              allocations[0]?.id === assigned &&
              allocations[0].state === 'settled' &&
              primary &&
              !primary.inspect().pending.length &&
              !candidate.ledger.pending('candidate').length,
            'REVIEW',
          );
          const facts = primary.facts();
          const operations = issued();
          const auxiliary = [];
          for (const op of operations) {
            if (!auxKeys.has(op.key)) continue;
            const view = take(await client.byKey(op.key));
            requireThat(
              view.id === op.operation &&
                view.phase === 'settled' &&
                view.cleanup === 'clear' &&
                view.receipt?.effect !== 'unknown' &&
                view.receipt?.reason === 'succeeded' &&
                typeof view.receipt.result === 'string',
              'REVIEW',
            );
            auxiliary.push({ key: op.key, operationId: op.operation, digest: view.receipt.result });
          }
          const proofs = stops(operations, facts, auxiliary, 'stopped');
          const reason =
            developer.reason === 'budget-exhausted'
              ? 'BUDGET'
              : (incomplete ?? (facts.some((f) => f.kind === 'edit') ? 'NO_PROGRESS' : 'NO_CHANGE'));
          db.atomic(() => {
            db.put('execution-evidence', id, { binding, proofs });
            db.remove('review', id);
            db.remove('candidate', id);
          });
          throw new BuildStopped(reason);
        }
        const state = c.getGoal(goal.id).state;
        if (state === 'completed') break;
        requireThat(!['cancelled', 'failed', 'blocked'].includes(state), 'REVIEW');
        requireThat(
          !tasks.some((t) => ['failed', 'waiting-review', 'replanning', 'blocked'].includes(t.state)),
          'REVIEW',
        );
        if (assigned) {
          const item = candidate.ledger.pending('candidate')[0];
          const key = item?.key;
          if (item && primary && !primary.inspect().pending.includes(item.key)) auxKeys.add(item.key);
          if (key && !seen.has(key)) {
            const op = await client.byKey(key);
            if (op.ok && op.value.phase === 'waiting' && op.value.approvalId) {
              const a = take(api.approval(admin, op.value.approvalId));
              requireThat(live(), 'DENIED');
              db.atomic(() => {
                requireThat(!db.get('operation', key), 'REVIEW');
                db.put('operation', key, {
                  id,
                  key,
                  channel: auxKeys.has(key) ? 'auxiliary' : 'candidate',
                  assignment: assigned,
                  operation: op.value.id,
                  approval: a.id,
                  digest: a.fingerprint,
                });
              });
              seen.add(key);
              take(await api.decide(admin, a.id, a.fingerprint, true));
            }
          }
        }
        await delay(40);
      }
      requireThat(
        live() &&
          verified &&
          c.getGoal(goal.id).state === 'completed' &&
          c.getReport(goal.id).acceptance.length === required &&
          !candidate.ledger.pending('candidate').length,
        'REVIEW',
      );
      if (replacing)
        requireThat(
          transferred && reviewerId && reviewerId !== previousReviewer && !reviewAccess.has(previousReviewer),
          'REVIEW',
        );
      if (cases.length) {
        const proof = host
          .evidence()
          .find((e) => c.getArtifact(e.artifact).taskId === dev.id && e.state === 'verified');
        const reviewer = c.listTasks().find((t) => t.profile === 'reviewer' && t.state === 'completed');
        const advice = host
          .evidence()
          .find((e) => e.state === 'verified' && c.getArtifact(e.artifact).taskId === reviewer?.id);
        requireThat(
          proof &&
            advice &&
            reviewer &&
            reviewer.assignment === reviewerId &&
            reviewer.assignment !== assigned,
          'REVIEW',
        );
        if (requests.includes('assist')) confirm('assist', [advice.id, advice.digest, reviewer.generation]);
        if (requests.includes('review')) {
          requireThat(
            proof.author === 'validator' &&
              proof.validator === 'receipts' &&
              proof.environment === backendId &&
              proof.until > Date.now(),
            'REVIEW',
          );
          confirm('review', [proof.id, proof.digest, advice.digest]);
        }
        if (requests.includes('domain')) {
          const verdict = c
            .getReport(goal.id)
            .acceptance.find(
              (item) =>
                item.taskId === dev.id && item.verdict === 'accepted' && item.evidence.includes(proof.id),
            );
          requireThat(verdict, 'REVIEW');
          confirm('domain', [verdict.id, verdict.reviewer, verdict.checks]);
        }
        if (requests.includes('human')) {
          const decision = checkRecord('pd12', db.need('approval', id));
          requireThat(
            decision.action === 'execute' &&
              decision.state === 'approved' &&
              decision.revision >= 2 &&
              decision.digest === ticket.digest &&
              decision.expires > Date.now(),
            'REVIEW',
          );
          confirm('human', [decision.id, decision.revision, decision.state]);
        }
        requireThat(
          requests.every((kind) => checks.has(kind)),
          'REVIEW',
        );
        for (const i of cases) {
          change(randomUUID(), i.id, 'verifying');
          change(randomUUID(), i.id, 'resolved', undefined, proof.id);
        }
        observe();
      }
      if (scoped) {
        const outcome = workResult(host, goal.id);
        requireThat(
          outcome.state === 'completed' &&
            outcome.progress?.candidate === verified &&
            outcome.progress.complete &&
            outcome.rows.some((row) => row.assignment === assigned && row.accepted),
          'REVIEW',
        );
      }
      return observation ? 'Observed isolated execution' : 'Verified isolated candidate ' + verified;
    } finally {
      await host.close();
    }
  } finally {
    await resources.disposeAsync();
  }
}

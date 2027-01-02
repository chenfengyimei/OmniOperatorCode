import { join } from 'node:path';
import {
  type Conversation,
  type ProductApproval,
  type ProductInput,
  type ProductProject,
  type ProductRun,
  transition,
  validate,
} from '@omnioperator/pd-contracts';
import {
  cleanText,
  fault,
  pending,
  pendingStates,
  privateText,
  requireThat,
} from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { type ModelBinding as ModelSettings, pendingRunLimit } from '@omnioperator/wb-contracts';
import { blocksNewBuild } from './build-recovery.js';
import { hasTurnReference, requestedTarget, TargetError, targetFiles } from './build-target.js';
import {
  type Connections,
  runModel,
  type Selection,
  type TurnTuning,
  turnTuning,
  type Vault,
} from './connections.js';
import {
  budgetCenter,
  budgetStatus,
  pendingBudget,
  requestWorkers,
  resumeBudget,
} from './dispatch-budget.js';
import type { prepareBuild } from './engineering.js';
import { environmentLimit, environmentSnapshot } from './environment.js';
import { observationReport } from './execution-receipts.js';
import { sourceDelegation } from './external-delegation.js';
import { approvedExternal, externalCapabilities, producerFor } from './external-tools.js';
import { type ExternalInput, externalPrompt } from './external-prompt.js';
import { preparePullRequest, PullRequestError } from './external-pr.js';
import { addExternalTask, type StartTask } from './external-task.js';
import { nodeTestAnswer, nodeTestRequest } from './fixed-probes.js';
import { conversationHistory, localHistory } from './history.js';
import { type Inspection, inspectionReply, investigation, isInvestigation } from './investigation.js';
import { checksum, restricted } from './link.js';
import { mainRecords, superRecords } from './main-records.js';
import { explanation, reportInput } from './main-report.js';
import {
  historyLimit,
  type Measurement,
  objectiveLimit,
  type PromptContext,
  packHistory,
  promptBytes,
  promptParts,
  resumeHistory,
  scopeSuffix,
} from './model-context.js';
import { continuation } from './module-progress.js';
import {
  checkSave,
  completeSave,
  nextBatch,
  recoverBatch,
  requestSave,
  saveInstruction,
  saveResult,
} from './project-save.js';
import { candidateFacts } from './review.js';
import { changeRun, saveRun } from './run-lifecycle.js';
import { bindFamily, type Family } from './session-mode.js';
import { issueLease } from './terminal.js';
import { containsQuery, type QueryDisclosure, resumeQuery, queryDisclosure } from './query-disclosure.js';
import { approvalDigest, decisionDeadline } from './turn-approval.js';
import { availableInput, engineeringExpiry, turnBudget } from './turn-budget.js';
import { interruptCharge, projectUsage, turnMeter } from './turn-meter.js';
import { finishTurn } from './turn-outcome.js';
import { type FailedTest, observationSnapshot, pendingRecheck } from './verification.js';
import {
  type FollowUp,
  liveGuidance,
  queueTail,
  registerFollowUp,
  routeMessage,
  startedWork,
  unlink,
} from './work-queue.js';
import { chooseWorkers, roster, saveRoster } from './worker-directory.js';
import { checkWorkerMode, linkedId, workerContext, workerNote, workerRole } from './worker-thread.js';

export function coordinator(
  db: Journal,
  project: () => ProductProject,
  directory: string,
  models: Connections,
  vault?: Vault,
  externalChanged?: () => void,
) {
  const all = (session?: string) =>
    session === undefined ? db.list<ProductRun>('run') : db.sessionHistory(session);
  const queue = () => db.runsInStates(pendingStates);
  const approvals = () =>
    db
      .list<ProductApproval>('approval')
      .map((a) => (a.state === 'pending' ? { ...a, expires: approvalDeadline(a) } : a));
  const settings = () => db.get<ModelSettings>('settings', 'model');
  const get = (id: string) => db.need<ProductRun>('run', id);
  const context = (session: string) => {
    const p = project();
    return p.trusted ? conversationHistory(db, session, p.revision) : [];
  };
  const usage = () => projectUsage(db);
  function save(run: ProductRun) {
    return saveRun(db, run);
  }
  function change(
    old: ProductRun,
    state: ProductRun['state'],
    extra: { answer?: string; reason?: string } = {},
  ) {
    return changeRun(db, get, old, state, extra);
  }
  const home = (session: string) => db.get<{ session: string }>('worker-source', session)?.session ?? session;
  function submit(
    raw: ProductInput | ExternalInput,
    check?: import('./verification.js').Recheck,
    choice?: Selection,
    direct = false,
    workbench = false,
    saveToProject?: number,
    followUp?: FollowUp,
    family?: Family,
    budgetPrompt?: true,
    externalAccess?: true,
    pr = false,
  ) {
    const id = db.id();
    const trust = project().revision;
    const background = 'prompt' in raw;
    let input: ProductInput;
    if (background) {
      requireThat(!choice && raw.mode === 'ask' && !externalAccess && !check, 'DENIED');
      const { prompt, ...fields } = raw;
      // The selected model and the actual PD09 text are sealed together.
      // Only host-created notifications and reports can be excerpted here.
      models.bind(id, raw.session, models.eventSelection(raw.session, trust), trust, true);
      const window = db.get<TurnTuning>('turn-tuning', id)?.window ?? Infinity;
      input = { ...fields, text: externalPrompt(prompt, window, workerRole(db, trust, raw.session)) };
    } else input = raw;
    cleanText(input.text);
    requireThat(Array.from(input.text).length <= objectiveLimit);
    requireThat(db.need<Conversation>('conversation', input.session).state === 'open', 'CONFLICT');
    const pendingRuns = queue();
    requireThat(pendingRuns.length < pendingRunLimit, 'BUDGET');
    // Save follow-ups as queued PD runs. They acquire no approval or snapshot
    // until the preceding instruction has finished its independent recheck.
    if (!check) bindFamily(db, input.session, trust, input.mode, direct, family);
    let concurrent: ProductRun | undefined;
    if (!check && input.mode === 'build') {
      const others = pendingRuns.filter((r) => r.mode === 'build');
      const parents = others.map((r) => get(db.get<{ run: string }>('recheck', r.id)?.run ?? r.id));
      if (
        others.length &&
        workbench &&
        saveToProject !== undefined &&
        parents.every((r) => home(r.session) === home(input.session) && saveInstruction(db, r.id))
      ) {
        const last = queueTail(db, parents);
        requireThat(last, 'CONFLICT');
        concurrent = parents.find((r) => !db.get('run-after', r.id)) ?? parents[0];
        db.put('run-after', id, { id, run: last });
      } else
        requireThat(
          !others.some((r) => saveInstruction(db, db.get<{ run: string }>('recheck', r.id)?.run ?? r.id)) &&
            (saveToProject === undefined || others.length === 0),
          'CONFLICT',
        );
    }
    requireThat(!direct || (input.mode === 'build' && !check), 'DENIED');
    if (!check) checkWorkerMode(db, project().revision, input, direct);
    if (externalAccess)
      requireThat(
        workbench &&
          !check &&
          input.mode === 'ask' &&
          (family === 'super' ||
            (family === 'direct' && !!workerRole(db, project().revision, input.session))),
        'DENIED',
      );
    if (budgetPrompt)
      requireThat(
        workbench &&
          !direct &&
          !check &&
          family === 'super' &&
          input.mode === 'build' &&
          saveToProject !== undefined,
        'DENIED',
      );
    const inspect = workbench && input.mode === 'build' && !check && isInvestigation(input.text);
    if (check) {
      direct = db.need<{ direct?: true }>('binding', check.run).direct === true;
      db.put('recheck', id, check);
      db.put('verification', check.run, id);
    } else if (input.mode === 'build' && !direct && !inspect && !pr) {
      const order = db.get<import('./collaboration.js').Mandate>('next-intervention', input.session);
      if (order) {
        requireThat(order.trust === project().revision, 'DENIED');
        db.put('mandate', id, order);
        db.remove('next-intervention', input.session);
      }
    }
    const permission = check || background ? undefined : models.bind(id, input.session, choice, trust, pr);
    db.put('input', id, input);
    db.put('binding', id, {
      model: settings()?.revision ?? 0,
      trust,
      ...(permission && { permission, permissionGeneration: db.generation }),
      ...(direct ? { direct: true } : {}),
      ...(inspect && { inspect: true }),
      ...(pr && { pr: true }),
      ...(input.mode === 'build' && !inspect && !check && { policy: budgetCenter(db).policy }),
      ...(budgetPrompt && { budgetPrompt }),
      ...(externalAccess && { externalAccess }),
      ...(family === 'super' && input.mode === 'ask' && { discussion: true }),
      ...(workbench &&
        !inspect &&
        !pr &&
        input.mode === 'build' &&
        !direct &&
        !check && { mainReport: true }),
    });
    save({
      id,
      state: 'queued',
      project: db.project,
      revision: 1,
      key: input.key,
      created: db.now(),
      mode: input.mode,
      session: input.session,
    });
    if (saveToProject !== undefined) {
      requireThat(choice && workbench && !check && !inspect, 'DENIED');
      requestSave(db, get(id), trust, saveToProject);
      if (followUp) registerFollowUp(db, get(id), trust, followUp);
      else if (
        family &&
        concurrent &&
        (concurrent.session === input.session || home(input.session) === concurrent.session)
      ) {
        // A second send may beat the first thread refresh. Never depend on
        // the browser knowing the active run to preserve the user's order.
        registerFollowUp(db, get(id), trust, {
          target: concurrent.id,
          mode: !direct && !hasTurnReference(input.text) ? 'auto' : 'queue',
        });
      }
    }
    return id;
  }
  const externalTask: StartTask = (command, intent) => {
    const p = project();
    const receipt = addExternalTask(
      db,
      p,
      command,
      (input, direct) => {
        requireThat(settings(), 'UNAVAILABLE');
        const choice = models.eventSelection(input.session, p.revision);
        return get(
          submit(
            input,
            undefined,
            choice,
            direct,
            true,
            undefined,
            undefined,
            direct ? 'direct' : 'super',
            undefined,
            undefined,
            true,
          ),
        );
      },
      intent,
    );
    wake();
    return receipt;
  };
  function disclosure(
    run: ProductRun,
    text: string,
    s: ModelSettings,
    work?: ReturnType<typeof prepareBuild>,
    inspection?: Inspection,
    snapshot?: QueryDisclosure,
  ) {
    const existing = db.get<ProductApproval>('approval', run.id);
    const hash = approvalDigest(
      run,
      snapshot?.prompt ?? text,
      s,
      project().revision,
      work?.spec ?? inspection ?? snapshot?.query ?? null,
    );
    const source = db.get<{ run: string }>('recheck', run.id)?.run;
    const request = saveInstruction(db, source ?? run.id);
    const instruction = source && request?.job !== run.id ? undefined : request;
    if (instruction) {
      requireThat(work && !inspection && (!source || !!instruction.approved), 'DENIED');
      checkSave(db, project(), models, source ? get(source) : run, instruction);
      if (!source) requireThat(existing ? instruction.approved === hash : !instruction.approved, 'DENIED');
    }
    if (existing) {
      requireThat(
        existing.state === 'approved' && existing.digest === hash && existing.expires > db.now(),
        'DENIED',
      );
      return true;
    }
    db.atomic(() => {
      // checkSave already validated the parent grant, project, permission
      // and generation. Preserve that actual expiry even if the environment
      // was configured for a week. A restarted batch needs its own decision.
      const link = instruction && !source ? continuation(db, run, project().revision) : undefined;
      const parent = instruction && source ? source : (link?.renewed ?? link?.root);
      const inherited =
        parent && parent !== run.id ? db.need<ProductApproval>('approval', parent).expires : undefined;
      const now = db.now();
      const a = validate('pd12', {
        id: run.id,
        project: db.project,
        run: run.id,
        revision: 1,
        state: 'pending',
        action: work || inspection ? 'execute' : 'disclose',
        digest: hash,
        expires: work ? engineeringExpiry(now, work.spec, inherited) : now + 300000,
      });
      db.put('approval', run.id, a);
      db.put('disclosure', run.id, {
        ...(snapshot ?? { prompt: text }),
        model: s.model,
        endpoint: s.endpoint,
        ...(work ? { spec: work.spec } : {}),
        ...(inspection && { inspection }),
      });
      change(run, 'approval');
      if (
        instruction &&
        (source || instruction.full || (instruction.decision && continuation(db, run, project().revision)))
      ) {
        decide(run.id, a.revision, true);
        if (!source && db.need<ProductApproval>('approval', run.id).state === 'approved')
          db.put('save-request', run.id, { ...instruction, approved: a.digest });
      }
    });
    return false;
  }
  function approvalDeadline(a: ProductApproval) {
    const scope = db.get<{ spec?: { startBefore?: number } }>('disclosure', a.run)?.spec;
    return decisionDeadline(a.expires, scope);
  }
  function decide(id: string, revision: number, ok: boolean, decision?: string) {
    const a = db.need<ProductApproval>('approval', id);
    requireThat(a.state === 'pending' && a.revision === revision, 'CONFLICT');
    const state = approvalDeadline(a) <= db.now() ? 'expired' : ok ? 'approved' : 'rejected';
    if (state === 'approved' && a.action === 'execute') pendingRecheck(db, a.run, project().revision);
    if (decision) {
      const request = saveInstruction(db, id);
      requireThat(
        request && !request.full && !request.approved && a.action === 'execute' && state === 'approved',
        'DENIED',
      );
      db.put('save-request', id, { ...request, approved: a.digest, decision });
    } else if (state === 'approved' && saveInstruction(db, id)?.full === 0) {
      // A legacy approval covers execution only.
      db.remove('save-request', id);
    }
    transition('DecisionStatus', a.state, state);
    db.put('approval', id, { ...a, state, revision: revision + 1 });
    db.event({ kind: 'approval.' + state, subject: id, run: a.run, revision: revision + 1 });
    if (state === 'approved') issueLease(db, get(a.run), a.expires);
    change(get(a.run), state === 'approved' ? 'queued' : 'cancelled');
    return id;
  }
  const slots = new Map<
    string,
    { session: string; build: boolean; abort: AbortController; done: Promise<void> }
  >();
  const delegated = new Map<string, AbortController>();
  let scheduled = false;
  let closed = false;
  function cancel(run: ProductRun) {
    if (run.state === 'approval') return decide(run.id, 1, false);
    unlink(db, run);
    slots.get(run.id)?.abort.abort();
    delegated.get(run.id)?.abort();
    if (run.mode === 'build' && run.state === 'running') change(run, 'review', { reason: 'REVIEW' });
    else change(run, 'cancelled');
    return run.id;
  }
  function control(id: string, revision: number, action: 'pause' | 'resume' | 'cancel') {
    const r = get(id);
    requireThat(r.revision === revision, 'CONFLICT');
    if (action === 'cancel') return cancel(r);
    requireThat(action === 'pause' ? r.state === 'queued' : r.state === 'paused', 'CONFLICT');
    const next = change(r, action === 'pause' ? 'paused' : 'queued');
    if (action === 'resume') resumeBudget(db, r, next);
    return next.id;
  }
  function revoke() {
    for (const r of queue()) cancel(r);
  }
  db.atomic(() => {
    for (const r of db.runsInStates(['running']))
      change(r, 'review', { reason: r.mode === 'build' ? 'REVIEW' : 'MODEL_RESTART' });
    // A cancellation may have changed the run state before the last hold was settled.
    for (const id of db.reservedRuns()) interruptCharge(db, id);
  });
  // A process can stop between durable delivery and insertion of the
  // next run. Never let a stale or damaged link prevent opening the host.
  const last = db.latestBuild();
  if (last && (db.get('module-source', last) || db.get('recheck', last))) {
    const lastBuild = get(last);
    try {
      recoverBatch(db, project(), models, lastBuild, save);
    } catch {
      db.atomic(() =>
        db.event({
          kind: 'delivery.stopped',
          subject: lastBuild.id,
          run: lastBuild.id,
          session: lastBuild.session,
          revision: lastBuild.revision,
        }),
      );
    }
  }
  async function execute(run: ProductRun, abort: AbortController) {
    // Load execution modules only for a configured request. Recheck the queue
    // after the asynchronous import, before taking any authority snapshots.
    requireThat(settings(), 'UNAVAILABLE');
    const { modelCheck } = await import('./settings.js');
    const inspect = db.get<{ inspect?: true }>('binding', run.id)?.inspect === true;
    const engineering = run.mode === 'build' && !inspect ? await import('./engineering.js') : undefined;
    const mandate = db.get<import('./collaboration.js').Mandate>('mandate', run.id);
    const collaboration = mandate ? await import('./collaboration.js') : undefined;
    const bridge = engineering ? await import('./bridge.js') : undefined;
    const main = await import('./main.js');
    if (closed || abort.signal.aborted) return;
    const current = get(run.id);
    if (current.state !== 'queued' || current.revision !== run.revision) return;
    const after = db.get<{ run: string }>('run-after', run.id);
    if (after) {
      const previous = get(after.run);
      // Reordering while the execution modules were loading may have put
      // a different job first. Leave this one pending for the next wake.
      if (pending(previous)) return;
      requireThat(
        previous.state !== 'review' &&
          (previous.state !== 'completed' || saveResult(db, previous) === 'saved'),
        'CONFLICT',
      );
      db.atomic(() => db.remove('run-after', run.id));
    }
    const p = project();
    const binding = db.need<{
      model: number;
      trust: number;
      direct?: true;
      mainReport?: true;
      discussion?: true;
      externalAccess?: true;
      inspect?: true;
      pr?: true;
    }>('binding', run.id);
    requireThat(p.trusted && binding.trust === p.revision, 'DENIED');
    if (engineering) requireThat(!db.runsInStates(['review']).some((v) => blocksNewBuild(db, v)), 'REVIEW');
    const s = runModel(db, run.id);
    requireThat(s && s.revision === binding.model, 'UNAVAILABLE');
    modelCheck(s);
    const tuning = db.get<TurnTuning>('turn-tuning', run.id) ?? turnTuning(s);
    let projection = packHistory([], 0);
    let historyUnits = 0;
    let consultation = 16384;
    const check = engineering ? pendingRecheck(db, run.id, p.revision) : undefined;
    const link = continuation(db, check ? get(check.run) : run, p.revision);
    const input = db.need<ProductInput>('input', run.id);
    let text = (input.mode === 'plan' ? 'Return an actionable plan only.\n' : '') + input.text;
    if (mandate && collaboration) collaboration.checkMandate(directory, p, mandate);
    requireThat(inspect === (binding.inspect === true), 'CONFLICT');
    requireThat(!!binding.pr === !!db.get('external-task', run.id), 'DENIED');
    const pr = binding.pr
      ? preparePullRequest(
          db,
          p,
          directory,
          run,
          input,
          binding,
          availableInput(s, usage(), tuning.window),
          tuning.window,
        )
      : undefined;
    if (pr) {
      requireThat(!check && !link && !mandate && !saveInstruction(db, run.id), 'DENIED');
      if (pr.advice) {
        db.atomic(() => change(change(run, 'running'), 'completed', { answer: pr.advice }));
        return;
      }
    }
    const readOnly = inspect
      ? (pr?.readOnly ??
        investigation(
          db,
          p,
          input.text,
          !!binding.direct,
          availableInput(s, usage(), tuning.window),
          tuning.window,
        ))
      : undefined;
    if (readOnly) {
      requireThat(run.mode === 'build' && !engineering && !db.get('recheck', run.id) && !mandate, 'DENIED');
      text = readOnly.prompt;
      consultation = readOnly.consultation;
    }
    let work: ReturnType<typeof prepareBuild> | undefined;
    try {
      work =
        engineering && !readOnly
          ? engineering.prepareBuild(
              directory,
              p,
              db.get('workspace', 'index') ?? [],
              s,
              db.get<number>('workspace', 'revision') ?? 0,
              db.get<string[]>('workspace', 'identities') ?? [],
              db.get<string[][]>('workspace', 'chunks') ?? [],
              mandate,
              check
                ? {
                    check,
                    target: db.need<{ spec: ReturnType<typeof prepareBuild>['spec'] }>(
                      'disclosure',
                      check.run,
                    ).spec.target,
                    files: db.need<{ files: import('@omnioperator/cp-core').FileEntry[] }>(
                      'candidate',
                      check.run,
                    ).files,
                  }
                : undefined,
              input.text,
              db.get('workspace', 'delivered-config'),
              binding.direct,
              {
                journal: db,
                run: run.id,
                mainReport: binding.mainReport === true,
                tuning,
                allowBatch: !!saveInstruction(db, run.id),
                assigned:
                  check || link ? undefined : roster(db, p.revision, run.id)?.members.map((m) => m.files),
                continuation: link,
              },
            )
          : undefined;
    } catch (error) {
      if (pr && error instanceof Error && ['UNAVAILABLE', 'TARGET_SCOPE'].includes(error.message))
        throw new PullRequestError('PR_SETUP');
      throw error;
    }
    if (pr)
      requireThat(
        readOnly ||
          (work?.spec.commandOnly === 'test' && !work.spec.writable.length && !work.spec.createRoots.length),
        'DENIED',
      );
    // Use the same host capability inventory for admission and execution.
    const incoming = !!db.get('webhook-source', run.id);
    const producer = producerFor(db, run, p.revision);
    const conversation = work
      ? undefined
      : {
          workerContext:
            readOnly || incoming || producer
              ? ''
              : main.workerCapabilityContext(
                  environmentSnapshot(
                    directory,
                    p.id,
                    s,
                    db.now(),
                    p.revision,
                    db.get<number>('workspace', 'revision'),
                    db.get('workspace', 'delivered-config'),
                    db,
                  ),
                ),
          role: workerRole(db, p.revision, run.session) ?? (producer ? ('developer' as const) : undefined),
          ...(binding.discussion && { discussion: true as const }),
          ...(incoming && { incoming: true as const }),
          ...(producer && { reportSource: { attached: producer.attached } }),
          ...(readOnly && { inspect: true as const }),
          ...(readOnly?.pages && { snapshots: { pages: readOnly.pages, input: input.text } }),
        };
    const directoryRead = conversation?.discussion && !conversation.role && !readOnly && !incoming;
    const eventAccess = !!(
      binding.externalAccess &&
      !readOnly &&
      !incoming &&
      !producer &&
      conversation &&
      (conversation.role || directoryRead)
    );
    const priorDisclosure =
      directoryRead || eventAccess ? db.get<QueryDisclosure>('disclosure', run.id) : undefined;
    const scope = directoryRead && !priorDisclosure ? db.runHeaders(p.revision) : undefined;
    const supers = scope ? superRecords(db, p.revision, scope, run.id) : priorDisclosure?.supers;
    const snapshot = scope
      ? mainRecords(db, run.session, p.revision, scope, (r) => saveResult(db, r))
      : priorDisclosure?.records;
    const external = eventAccess
      ? priorDisclosure
        ? priorDisclosure.external
        : approvedExternal(db, p.revision, run.session, !!conversation?.role)
      : undefined;
    const records = snapshot?.length || supers?.length || external ? (snapshot ?? []) : undefined;
    if (priorDisclosure && containsQuery(priorDisclosure)) {
      requireThat(conversation && records, 'CONFLICT');
      ({ text, historyUnits, projection } = resumeQuery(priorDisclosure, input.text));
      const current = text.slice(historyUnits);
      if (!main.fitsConsultation(conversation, current, tuning.window))
        throw new TargetError('MODEL_CONTEXT');
      consultation = promptBytes(current) + main.consultationReserve + projection.bytes;
    } else if (!readOnly && !check) {
      const suffix = work ? scopeSuffix(work.spec) : '';
      const team =
        work && !work.spec.commandOnly
          ? chooseWorkers(db, p.revision, run, input.text, work.groups, linkedId(db, p.revision, run.session))
          : undefined;
      const resumed = link
        ? resumeHistory(
            db.need('disclosure', link.root),
            text,
            !!team && team.members[0]?.workerId === roster(db, p.revision, link.root)?.members[0]?.workerId,
          )
        : undefined;
      const worker =
        incoming || producer
          ? ''
          : resumed
            ? resumed.worker
            : work?.spec.commandOnly
              ? ''
              : workerContext(
                  db,
                  p.revision,
                  run.session,
                  text,
                  suffix,
                  work?.spec.target?.create ? undefined : team?.members[0]?.workerId,
                  work?.spec.target ? team?.members[0]?.files : undefined,
                  tuning.window - (work ? 6144 : main.consultationReserve),
                  work && engineering
                    ? (value) => engineering.fitsInstruction(work.spec, s, value)
                    : undefined,
                );
      if (team)
        db.atomic(() => {
          saveRoster(db, team);
          if (worker) db.put('worker-memory', run.id, true);
        });
      if (input.mode === 'ask' && !incoming && !producer) {
        const active = queue().filter(
          (r) => r.session === run.session && r.mode === 'build' && !db.get('recheck', r.id),
        );
        if (active.length) {
          const status = active.slice(0, 8).map((r) => {
            const offer = pendingBudget(db, r);
            return {
              state: r.state,
              workers: roster(db, p.revision, r.id)?.members.map((m) => m.workerId.slice(0, 8)) ?? [],
              ...(offer && {
                pendingWorkerLimit: {
                  current: offer.current,
                  requested: offer.requested,
                  expires: offer.expires,
                },
              }),
            };
          });
          const progress =
            'Current work in this session (status only, no results confirmed yet): ' +
            JSON.stringify(status) +
            '\n';
          if (
            Array.from(progress + worker + text).length <= objectiveLimit &&
            promptBytes(progress + worker + text) + main.consultationReserve <= tuning.window
          )
            text = progress + text;
        }
      }
      // A named target is a new assignment. Exclude unrelated history.
      const prior =
        pr || incoming || producer || link || work?.spec.target
          ? []
          : conversationHistory(db, run.session, p.revision, historyLimit).reverse();
      if (
        work &&
        prior[0] &&
        /^(?:继续|接着做|再试一次|重试|continue|retry)[。.！!\s]*$/i.test(text.trim())
      ) {
        const previous = requestedTarget(prior[0].input, () => db.get('workspace', 'index') ?? []);
        if (previous) {
          const writable = new Set(work.spec.writable);
          if (targetFiles(previous).some((file) => !writable.has(file)))
            throw new TargetError('TARGET_SCOPE');
        }
      }
      const current = worker + text;
      if (conversation && !main.fitsConsultation(conversation, current, tuning.window))
        throw new TargetError('MODEL_CONTEXT');
      const cap = availableInput(s, usage(), tuning.window);
      const overhead = promptBytes(current + suffix) + (work ? 12288 : main.consultationReserve);
      projection = resumed?.projection ?? packHistory(prior, Math.max(0, cap - overhead));
      const past = projection.history.join('');
      text = past + current;
      if (!work) consultation = overhead + projection.bytes;
      // Keep even short exchanges out of the mandatory objective. A later
      // tool result may need the room. The full approval remains sealed.
      historyUnits = past.length;
      if (work?.spec.context) work.spec.context.historyUnits = historyUnits;
    }
    if (work && engineering && !check) engineering.requireCapacity(work.spec, s);
    const {
      tokens: reserved,
      cost,
      fits,
    } = turnBudget(s, usage(), check ? 'verify' : work ? 'change' : 'inspect', consultation, tuning.window);
    requireThat(fits, 'BUDGET');
    if (work && !check && !work.spec.commandOnly && requestWorkers(db, run, input.text, work.spec)) return;
    if ((work || readOnly) && !disclosure(run, text, s, work, readOnly?.inspection)) return;
    let credential: string | undefined;
    if (!check && s.provider !== 'local') {
      if (!work && !readOnly) {
        const snapshot = records
          ? queryDisclosure(text, input.text, historyUnits, projection.omitted, records, supers, external)
          : undefined;
        if (!disclosure(run, text, s, undefined, undefined, snapshot)) return;
      }
      credential = models.key(run.id);
      requireThat(credential, 'UNAVAILABLE');
    }
    let draft = '';
    let modelFailure: string | undefined;
    let summary: string | undefined;
    let sentLength = 0;
    const valid = () => {
      if (closed || abort.signal.aborted || get(run.id).state !== 'running') return false;
      const current = project();
      return current.trusted && current.revision === p.revision && configured();
    };
    const account = turnMeter(db, run.id, s, {
      kind: check ? 'verify' : work ? 'change' : records ? 'query' : 'consult',
      tokens: reserved,
      cost,
      window: tuning.window,
      valid,
    });
    db.atomic(() => {
      account.begin();
      const active = change(run, 'running');
      if (work && !check && !work.spec.commandOnly && saveInstruction(db, run.id))
        startedWork(db, p.revision, active);
      if (readOnly)
        db.event({
          kind: 'inspection.started',
          subject: run.id,
          run: run.id,
          session: run.session,
          revision: active.revision,
        });
    });
    const finish = (answer?: string | FailedTest, error?: unknown) =>
      finishTurn(db, run.id, change, {
        account,
        trust: p.revision,
        check,
        ...(work?.spec.commandOnly && { observation: s }),
        ...(pr?.proof && { pr: pr.proof }),
        kind: work ? (work.spec.bridge ? 'bridge' : 'local') : readOnly ? 'inspect' : 'consult',
        answer,
        error,
        stopped: engineering && error instanceof engineering.BuildStopped ? error : undefined,
        failure: modelFailure,
        summary,
      });
    function configured() {
      if (!work) return true;
      try {
        return (
          checksum(restricted(join(directory, 'environment.json'), environmentLimit)) ===
          work.spec.configDigest
        );
      } catch {
        return false;
      }
    }
    const { remaining } = account;
    try {
      const context: PromptContext = {
        tuning,
        history: projection.history,
        remaining,
        ...(records && { queryRoom: account.queryRoom }),
        measure: (request, removed, input) => {
          const clipped = Math.max(0, removed - projection.excerpts);
          const report: Measurement = {
            run: run.id,
            window: tuning.window,
            kept: projection.kept - clipped,
            excerpts: Math.max(0, projection.excerpts - removed),
            omitted: projection.omitted + removed,
            ...promptParts(request),
            ...(input !== undefined && { input }),
          };
          // Pending messages and rechecks have no model usage of their own.
          // They must not displace the last measured request in this chat.
          db.atomic(() => db.put('context-usage', run.session, report));
        },
      };
      const meter = {
        context,
        available: account.available,
        reserve: account.reserve,
        credential: () => credential ?? '',
        failure: (reason: string, rejected = false) => {
          modelFailure ??= reason;
          if (rejected && !draft) account.rejected();
        },
        valid,
        started: () => {
          if (records) {
            requireThat(db.need<Conversation>('conversation', run.session).state === 'open', 'DENIED');
            if (s.provider !== 'local') {
              const approval = db.need<ProductApproval>('approval', run.id);
              requireThat(approval.state === 'approved' && approval.expires > db.now(), 'DENIED');
            }
          }
          account.started();
          // The new call supersedes diagnostics from earlier attempts only
          // after its own reservation has been accepted.
          modelFailure = undefined;
        },
        usage: account.usage,
      };
      const guidance =
        work && !work.spec.commandOnly && !check && saveInstruction(db, run.id)
          ? liveGuidance(db, p.revision, run, cancel, () => valid() && !account.pending)
          : undefined;
      let answer: string | FailedTest;
      if (work) {
        requireThat(engineering && (!work.spec.bridge || bridge), 'UNAVAILABLE');
        const execute = work.spec.bridge ? bridge?.remoteBuild : engineering.build;
        requireThat(execute, 'UNAVAILABLE');
        answer = await execute(
          directory,
          db,
          run.id,
          text,
          s,
          work,
          { ...meter, assigned: wake, ...(guidance && { guidance }) },
          abort.signal,
        );
        if (work.spec.commandOnly) {
          requireThat(!check && answer === 'Observed isolated execution', 'REVIEW');
          const { spec, observations } = observationSnapshot(db, run.id, p.revision);
          const { passed, status } = observationReport(spec, observations, input.text);
          const nodeTests =
            observations.length === 1 && spec.commandOnly === 'command' && nodeTestRequest(input.text);
          const note = passed || nodeTests ? workerNote(db, run.id) : '';
          const safe = note && explanation(note, input.text);
          answer = nodeTests
            ? nodeTestAnswer(note, observations[0]?.exit ?? null, status)
            : safe
              ? safe + '\n\n' + status
              : status;
        } else if (!check && typeof answer === 'string') {
          const facts = candidateFacts(db, run.id);
          requireThat(answer === 'Verified isolated candidate ' + facts.candidate, 'REVIEW');
          if (facts.mismatch) throw new engineering.BuildStopped(facts.mismatch);
          // One tool-free Main response, using the original approval and
          // remaining metered allowance. No retries or separate reservation.
          if (
            !facts.remaining.length &&
            work.spec.mainReport &&
            !binding.direct &&
            account.contacted &&
            !account.pending &&
            !modelFailure
          ) {
            try {
              const ticket = db.need<ProductApproval>('approval', run.id);
              const budget = Math.min(
                main.consultationTimeoutMs,
                Math.min(ticket.expires, work.spec.expires) - Date.now(),
              );
              const available = Math.min(tuning.window, context.remaining());
              const prompt = reportInput(db, run, input, facts, available);
              if (prompt && budget > 0 && meter.valid()) {
                const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(budget)]);
                const reply = await main.consult(db.project, run.id, prompt, {
                  settings: s,
                  tuning,
                  session: run.session,
                  workerContext: '',
                  report: true,
                  reservation: available,
                  signal,
                  credential: meter.credential,
                  usage: meter.usage,
                  delta: () => {},
                  failure: (_, rejected) => {
                    if (rejected) account.rejected();
                  },
                  started: () => {
                    requireThat(
                      !signal.aborted &&
                        meter.valid() &&
                        (s.provider === 'local' || models.key(run.id) === credential) &&
                        Date.now() < Math.min(ticket.expires, work.spec.expires) &&
                        db.get('workspace', 'revision') === work.spec.workspaceRevision &&
                        db.need<ProductApproval>('approval', run.id).state === 'approved' &&
                        ticket.digest === approvalDigest(run, text, s, p.revision, work.spec),
                      'DENIED',
                    );
                    db.atomic(() =>
                      db.event({
                        kind: 'main.reporting',
                        subject: run.id,
                        run: run.id,
                        session: run.session,
                        revision: run.revision + 1,
                      }),
                    );
                    meter.started();
                  },
                });
                if (!signal.aborted && meter.valid()) summary = explanation(reply, input.text);
              }
            } catch {
              // Keep the verified candidate. An interrupted request retains
              // its unknown usage, and the reply falls back to sealed facts.
            }
          }
        }
      } else {
        requireThat(conversation, 'CONFLICT');
        const capabilities =
          external && eventAccess
            ? externalCapabilities(
                db,
                p,
                run,
                external,
                !directoryRead,
                s.provider === 'local',
                valid,
                vault,
                externalChanged,
                externalTask,
              )
            : undefined;
        answer = await main.consult(db.project, run.id, text.slice(historyUnits), {
          settings: s,
          tuning,
          reservation: reserved,
          session: run.session,
          ...conversation,
          ...(records && {
            records,
            ...(supers && { supers }),
            ...capabilities,
            ...(capabilities &&
              directoryRead &&
              sourceDelegation(db, {
                parent: run,
                trust: p.revision,
                settings: s,
                tuning,
                main,
                records,
                capabilities,
                controllers: delegated,
                credential: meter.credential,
              })),
            reserveQuery: remaining,
            queried: (kind: string) =>
              db.atomic(() =>
                db.event({
                  kind,
                  subject: run.id,
                  session: run.session,
                  run: run.id,
                  revision: get(run.id).revision,
                }),
              ),
          }),
          signal: abort.signal,
          ...meter,
          delta: (chunk) => {
            draft += chunk;
            if (privateText(draft) || (draft.length > 32768 && Array.from(draft).length > 32768))
              abort.abort();
            else if (!abort.signal.aborted && chunk.trim()) {
              // A provider can send a blank line or indentation in its own
              // delta. Carry it into the next nonempty, screened event.
              const text = cleanText(draft.slice(sentLength));
              db.atomic(() =>
                db.event({
                  kind: 'run.text',
                  subject: run.id,
                  session: run.session,
                  run: run.id,
                  revision: run.revision + 1,
                  text,
                }),
              );
              sentLength = draft.length;
            }
          },
        });
      }
      requireThat(!abort.signal.aborted && configured(), 'DENIED');
      if (readOnly) {
        requireThat(typeof answer === 'string', 'REVIEW');
        answer = inspectionReply(input.text, answer, readOnly);
      }
      finish(answer);
    } catch (e) {
      finish(undefined, e);
    }
  }
  function wake() {
    if (closed || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (closed || slots.size >= 2) return;
      const active = [...slots.values()];
      const seen = new Set(active.map((slot) => slot.session));
      let building = active.some((slot) => slot.build);
      const rows = queue();
      const pendingIds = new Set(rows.map((r) => r.id));
      for (const r of rows) {
        const check = r.mode === 'build' && db.get<{ run: string }>('recheck', r.id);
        if (check) pendingIds.add(check.run);
      }
      const dispatching = new Set<string>();
      for (const run of rows) {
        if (slots.size >= 2) break;
        const build = run.mode === 'build';
        const lane = (build ? 'work:' : 'talk:') + run.session;
        if (budgetStatus(db, run) === 'waiting') {
          seen.add(lane);
          continue;
        }
        // Only wait for the preceding Main assignment, never its execution.
        // The first recorded developer request wakes the discussion lane.
        if (
          build &&
          (run.state === 'queued' || run.state === 'running') &&
          !db.get('run-after', run.id) &&
          !db.get('worker-thread', run.id) &&
          db.get<{ mainReport?: boolean }>('binding', run.id)?.mainReport
        )
          dispatching.add(run.session);
        if (seen.has(lane) || (!build && dispatching.has(run.session))) continue;
        const after = db.get<{ run: string }>('run-after', run.id);
        if (after && pendingIds.has(after.run)) continue;
        seen.add(lane);
        if (run.state !== 'queued' || (build && building)) continue;
        building ||= build;
        const abort = new AbortController();
        const done = execute(run, abort)
          .then(() => {
            if (closed || abort.signal.aborted || run.mode !== 'build' || get(run.id).state !== 'completed')
              return;
            const source = db.get<{ run: string }>('recheck', run.id)?.run;
            completeSave(
              db,
              project,
              directory,
              models,
              get(source ?? run.id),
              source ? run.id : undefined,
              (input, check) => {
                const id = db.command(input.key, [input, check], () => {
                  const req = saveInstruction(db, check.run);
                  requireThat(req?.approved && !req.job, 'CONFLICT');
                  const job = submit(input, check);
                  db.put('save-request', check.run, { ...req, job });
                  return job;
                });
                return get(id);
              },
            );
            if (source) nextBatch(db, project(), models, get(source), save);
          })
          .catch((e) => {
            db.atomic(() => {
              const r = get(run.id);
              if (r.state === 'queued') {
                // An unsaved predecessor must also block the rest of the
                // chain. A failed placeholder cannot release a later task.
                unlink(db, r);
                change(r, 'failed', {
                  reason:
                    e instanceof TargetError || e instanceof PullRequestError
                      ? e.reason
                      : e instanceof Error && e.message === 'SUPER_REQUIRED'
                        ? 'SUPER_REQUIRED'
                        : fault(e),
                });
              } else if (r.state === 'running')
                change(r, 'review', {
                  reason: db.get('bridge-lost', r.id) ? 'BRIDGE_LOST' : 'REVIEW',
                });
            });
          })
          .finally(() => {
            slots.delete(run.id);
            wake();
          });
        slots.set(run.id, { abort, session: lane, build, done });
      }
    });
  }
  function expire() {
    // A restart or a pause can precede the first wake. The durable queue is
    // the source of truth even while both execution slots are occupied.
    for (const run of db.runsInStates(['queued', 'paused']))
      if (budgetStatus(db, run) === 'expired' && run.state === 'queued') wake();
    for (const a of approvals())
      if (a.state === 'pending' && a.expires <= db.now()) {
        db.atomic(() => decide(a.id, a.revision, false));
        wake();
      }
  }
  return {
    submit,
    externalTask,
    get,
    context,
    localHistory: (session: string) => localHistory(db, session, all(session)),
    queue,
    all,
    usage,
    approvals,
    settings,
    decide,
    control,
    route: (command: Parameters<typeof routeMessage>[2]) =>
      routeMessage(db, project().revision, command, cancel),
    revoke,
    wake,
    expire,
    tasks: () => db.list('task-view'),
    workers: () => db.list('worker-view'),
    async close() {
      closed = true;
      const draining = [...slots.values()];
      for (const slot of draining) slot.abort.abort();
      await Promise.all(draining.map((slot) => slot.done));
    },
  };
}

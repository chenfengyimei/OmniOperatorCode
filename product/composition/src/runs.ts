import { join } from 'node:path';
import {
  type Conversation,
  type ProductApproval,
  type ProductInput,
  type ProductProject,
  type ProductRun,
  type ProductUsage,
  transition,
  validate,
} from '@omnioperator/pd-contracts';
import { validateTurn } from '@omnioperator/pd-contracts/turn-v1';
import { cleanText, fault, pending, privateText, requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import type { ModelBinding as ModelSettings } from '@omnioperator/wb-contracts';
import { blocksNewBuild } from './build-recovery.js';
import { requestedTarget, TargetError, targetFiles } from './build-target.js';
import { type Connections, runModel, type Selection, type TurnTuning, turnTuning } from './connections.js';
import { taskGroups } from './development-team.js';
import { budgetCenter, expireBudget, pendingBudget, requestWorkers } from './dispatch-budget.js';
import type { prepareBuild } from './engineering.js';
import { environmentLimit, environmentView } from './environment.js';
import { conversationHistory, localHistory } from './history.js';
import { type Inspection, investigation, isInvestigation } from './investigation.js';
import { checksum, restricted } from './link.js';
import { type MainRecords, mainRecords, type SuperRecords, superRecords } from './main-queries.js';
import { explanation, reportInput, storeReport } from './main-report.js';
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
import { bindFamily, type Family } from './session-mode.js';
import { issueLease } from './terminal.js';
import { approvalDigest, decisionDeadline } from './turn-approval.js';
import {
  auxiliaryTokens,
  availableInput,
  changeTokens,
  engineeringExpiry,
  extendHold,
  turnBudget,
} from './turn-budget.js';
import {
  type FailedTest,
  pendingRecheck,
  sealBuild,
  sealStopped,
  sealVerification,
  verification,
} from './verification.js';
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
import { checkWorkerMode, linkedId, workerContext, workerRole } from './worker-thread.js';

type Charge = {
  id: string;
  requests: number;
  tokens: number;
  cost: number;
  state: 'reserved' | 'unknown' | 'settled';
};

export function coordinator(
  db: Journal,
  project: () => ProductProject,
  directory: string,
  models: Connections,
) {
  const all = () => db.list<ProductRun>('run');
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
  function usage(): ProductUsage {
    const total: ProductUsage = {
      project: db.project,
      tokens: 0,
      requests: 0,
      reserved: 0,
      unknown: 0,
      cost: 0,
    };
    for (const row of db.list<Charge>('charge')) {
      total.requests += row.requests;
      total.cost += row.cost;
      if (row.state === 'settled') total.tokens += row.tokens;
      else total[row.state] += row.tokens;
    }
    return total;
  }
  function save(run: ProductRun) {
    db.put('run', run.id, validateTurn('pd10', run));
    db.event({
      kind: 'run.' + run.state,
      subject: run.id,
      session: run.session,
      run: run.id,
      revision: run.revision,
    });
    return run;
  }
  function change(
    old: ProductRun,
    state: ProductRun['state'],
    extra: { answer?: string; reason?: string } = {},
  ) {
    requireThat(get(old.id).revision === old.revision, 'CONFLICT');
    transition('RunStatus', old.state, state);
    return save({ ...old, ...extra, state, revision: old.revision + 1 });
  }
  const home = (session: string) => db.get<{ session: string }>('worker-source', session)?.session ?? session;
  function submit(
    input: ProductInput,
    check?: import('./verification.js').Recheck,
    choice?: Selection,
    direct = false,
    workbench = false,
    saveToProject?: number,
    followUp?: FollowUp,
    family?: Family,
    budgetPrompt?: true,
  ) {
    cleanText(input.text);
    requireThat(Array.from(input.text).length <= 32768);
    requireThat(db.need<Conversation>('conversation', input.session).state === 'open', 'CONFLICT');
    requireThat(all().filter(pending).length < 64, 'BUDGET');
    // Save follow-ups as queued PD runs. They acquire no approval or snapshot
    // until the preceding instruction has finished its independent recheck.
    const id = db.id();
    if (!check) bindFamily(db, input.session, project().revision, input.mode, direct, family);
    let concurrent: ProductRun | undefined;
    if (!check && input.mode === 'build') {
      const others = all().filter((r) => r.mode === 'build' && pending(r));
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
    } else if (input.mode === 'build' && !direct && !inspect) {
      const order = db.get<import('./collaboration.js').Mandate>('next-intervention', input.session);
      if (order) {
        requireThat(order.trust === project().revision, 'DENIED');
        db.put('mandate', id, order);
        db.remove('next-intervention', input.session);
      }
    }
    const trust = project().revision;
    const permission = check ? undefined : models.bind(id, input.session, choice, trust);
    db.put('input', id, input);
    db.put('binding', id, {
      model: settings()?.revision ?? 0,
      trust,
      ...(permission && { permission, permissionGeneration: db.generation }),
      ...(direct ? { direct: true } : {}),
      ...(inspect && { inspect: true }),
      ...(input.mode === 'build' && !inspect && !check && { policy: budgetCenter(db).policy }),
      ...(budgetPrompt && { budgetPrompt }),
      ...(family === 'super' && input.mode === 'ask' && { discussion: true }),
      ...(workbench && !inspect && input.mode === 'build' && !direct && !check && { mainReport: true }),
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
        const reference = /\n\n\[(Source|Diff) reference /.test(input.text);
        registerFollowUp(db, get(id), trust, {
          target: concurrent.id,
          mode: !direct && !reference ? 'auto' : 'queue',
        });
      }
    }
    return id;
  }
  function disclosure(
    run: ProductRun,
    text: string,
    s: ModelSettings,
    work?: ReturnType<typeof prepareBuild>,
    inspection?: Inspection,
    records?: MainRecords,
    supers?: SuperRecords,
  ) {
    if (records) text += '\nApproved read-only Worker records (snapshot): ' + JSON.stringify(records);
    if (supers?.length)
      text += '\nApproved read-only Super request states (snapshot): ' + JSON.stringify(supers);
    const hash = approvalDigest(run, text, s, project().revision, work?.spec ?? inspection ?? null);
    const existing = db.get<ProductApproval>('approval', run.id);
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
        prompt: text,
        ...(records && { records }),
        ...(supers?.length && { supers }),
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
  let scheduled = false;
  let closed = false;
  function cancel(run: ProductRun) {
    if (run.state === 'approval') return decide(run.id, 1, false);
    unlink(db, run);
    slots.get(run.id)?.abort.abort();
    if (run.mode === 'build' && run.state === 'running') change(run, 'review', { reason: 'REVIEW' });
    else change(run, 'cancelled');
    return run.id;
  }
  function control(id: string, revision: number, action: 'pause' | 'resume' | 'cancel') {
    const r = get(id);
    requireThat(r.revision === revision, 'CONFLICT');
    if (action === 'cancel') return cancel(r);
    requireThat(action === 'pause' ? r.state === 'queued' : r.state === 'paused', 'CONFLICT');
    return change(r, action === 'pause' ? 'paused' : 'queued').id;
  }
  function revoke() {
    for (const r of all().filter(pending)) cancel(r);
  }
  db.atomic(() => {
    for (const r of all()) {
      if (r.state === 'running')
        change(r, 'review', { reason: r.mode === 'build' ? 'REVIEW' : 'MODEL_RESTART' });
      const charge = db.get<Charge>('charge', r.id);
      if (charge?.state === 'reserved') db.put('charge', r.id, { ...charge, state: 'unknown' });
    }
  });
  // A process can stop between durable delivery and insertion of the
  // next run. Never let a stale or damaged link prevent opening the host.
  const lastBuild = all().findLast((run) => run.mode === 'build' && !db.get('run-after', run.id));
  if (lastBuild && (db.get('module-source', lastBuild.id) || db.get('recheck', lastBuild.id))) {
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
      inspect?: true;
    }>('binding', run.id);
    requireThat(p.trusted && binding.trust === p.revision, 'DENIED');
    if (engineering) requireThat(!all().some((v) => blocksNewBuild(db, v)), 'REVIEW');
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
    const readOnly = inspect
      ? investigation(
          db,
          p,
          input.text,
          !!binding.direct,
          availableInput(s, usage(), tuning.window),
          tuning.window,
        )
      : undefined;
    if (readOnly) {
      requireThat(run.mode === 'build' && !engineering && !db.get('recheck', run.id) && !mandate, 'DENIED');
      text = readOnly.prompt;
      consultation = readOnly.consultation;
    }
    const work =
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
                  target: db.need<{ spec: ReturnType<typeof prepareBuild>['spec'] }>('disclosure', check.run)
                    .spec.target,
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
              continuation: link,
            },
          )
        : undefined;
    // Use the same host capability inventory for admission and execution.
    const conversation = work
      ? undefined
      : {
          workerContext: readOnly
            ? ''
            : main.workerCapabilityContext(
                environmentView(
                  directory,
                  p.id,
                  s,
                  db.now(),
                  p.revision,
                  db.get<number>('workspace', 'revision'),
                  db.get('workspace', 'delivered-config'),
                ),
              ),
          role: workerRole(db, p.revision, run.session),
          ...(binding.discussion && { discussion: true as const }),
          ...(readOnly && { inspect: true as const }),
        };
    const directoryRead = conversation?.discussion && !conversation.role && !readOnly;
    const priorDisclosure =
      directoryRead && db.get<{ records?: MainRecords; supers?: SuperRecords }>('disclosure', run.id);
    const scope = directoryRead && !priorDisclosure ? all() : undefined;
    const supers = scope
      ? superRecords(db, p.revision, scope, run.id)
      : priorDisclosure
        ? priorDisclosure.supers
        : undefined;
    const snapshot = scope
      ? mainRecords(db, run.session, p.revision, scope, (r) => saveResult(db, r))
      : priorDisclosure
        ? priorDisclosure.records
        : undefined;
    const records = snapshot?.length || supers?.length ? (snapshot ?? []) : undefined;
    // A named target is a new assignment. Do not invite an old project
    // objective to supersede it, or include unrelated history in its approval.
    if (!readOnly && !check) {
      const suffix = work ? scopeSuffix(work.spec) : '';
      const team = work
        ? chooseWorkers(
            db,
            p.revision,
            run,
            input.text,
            // Preserve the remaining owners even if a smaller inventory
            // would now fit a different partition of the modules.
            link?.units.map((u) => u.files) ?? taskGroups(work.spec, input.text),
            linkedId(db, p.revision, run.session),
          )
        : undefined;
      const resumed = link
        ? resumeHistory(
            db.need('disclosure', link.root),
            text,
            !!team && team.members[0]?.workerId === roster(db, p.revision, link.root)?.members[0]?.workerId,
          )
        : undefined;
      const worker = resumed
        ? resumed.worker
        : workerContext(
            db,
            p.revision,
            run.session,
            text,
            suffix,
            work?.spec.target?.create ? undefined : team?.members[0]?.workerId,
            work?.spec.target ? team?.members[0]?.files : undefined,
            tuning.window - (work ? 6144 : main.consultationReserve),
            work && engineering ? (value) => engineering.fitsInstruction(work.spec, s, value) : undefined,
          );
      if (team)
        db.atomic(() => {
          saveRoster(db, team);
          if (worker) db.put('worker-memory', run.id, true);
        });
      if (input.mode === 'ask') {
        const active = all().filter(
          (r) => r.session === run.session && r.mode === 'build' && pending(r) && !db.get('recheck', r.id),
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
      const prior =
        link || work?.spec.target
          ? []
          : conversationHistory(db, run.session, p.revision, historyLimit).reverse();
      if (
        work &&
        prior[0] &&
        /^(?:继续|接着做|再试一次|重试|continue|retry)[。.！!\s]*$/i.test(text.trim())
      ) {
        const previous = requestedTarget(prior[0].input, () => db.get('workspace', 'index') ?? []);
        if (previous && !targetFiles(previous).every((file) => work.spec.writable.includes(file)))
          throw new TargetError('TARGET_SCOPE');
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
    if (work && !check && requestWorkers(db, run, input.text, work.spec)) return;
    if ((work || readOnly) && !disclosure(run, text, s, work, readOnly?.inspection)) return;
    let credential: string | undefined;
    if (!check && s.provider !== 'local') {
      if (!work && !readOnly && !disclosure(run, text, s, undefined, undefined, records, supers)) return;
      credential = models.key(run.id);
      requireThat(credential, 'UNAVAILABLE');
    }
    let tokens = 0,
      started = 0,
      known = 0,
      draft = '';
    let modelFailure: string | undefined;
    let summary: string | undefined;
    let sentLength = 0;
    // Remember settled keys too. An unknown call holds its own quoted
    // capacity until reconciliation, even after another Worker finishes.
    const auxiliary = new Map<string, number>();
    let outstanding = 0;
    const charge: Charge = { id: run.id, requests: 0, tokens: reserved, cost, state: 'reserved' };
    db.atomic(() => {
      db.put('charge', run.id, charge);
      const active = change(run, 'running');
      if (work && !check && saveInstruction(db, run.id)) startedWork(db, p.revision, active);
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
      db.atomic(() => {
        const r = get(run.id);
        const recent = db.page(Math.max(0, db.cursor() - 128), 128, run.session).events;
        const modelLimit = recent.some((event) => event.run === run.id && event.kind === 'model.length');
        const beforeReceipt =
          !!work &&
          !db.get('execution-ref', run.id) &&
          !db.get('execution-evidence', run.id) &&
          !db.get('candidate', run.id);
        if (!started && !auxiliary.size) db.remove('charge', run.id);
        else if (known === started && !outstanding)
          db.put('charge', run.id, {
            ...charge,
            state: 'settled',
            tokens,
            cost: Math.ceil((tokens * s.rate) / 1000000),
          });
        else db.put('charge', run.id, { ...charge, state: 'unknown' });
        if (r.state !== 'running') return;
        if (typeof answer === 'object') {
          requireThat(check && !started && answer.status === 'failed', 'REVIEW');
          sealVerification(db, run.id, check, answer);
          change(r, 'failed', { reason: 'TEST_FAILED' });
          const result = verification(db, check.run, p.revision);
          requireThat(result?.job === run.id && result.test?.status === 'failed', 'REVIEW');
        } else if (answer !== undefined) {
          if (check) sealVerification(db, run.id, check);
          const completed = change(r, 'completed', { answer });
          // Keep a compact, non-sensitive milestone in the conversation event
          // stream. The UI can distinguish a Main handoff from a Work reply
          // without exposing model text or internal task identifiers.
          // A bridged Worker already journals each model step while the
          // isolated guest streams it. Emit the completion milestone here for
          // Chat and direct local builds only, so a bridged response is not
          // displayed twice in the conversation timeline.
          if (!work?.spec.bridge)
            db.event({
              kind: readOnly ? 'inspection.completed' : 'model.response',
              subject: run.id,
              session: run.session,
              run: run.id,
              revision: completed.revision,
            });
          if (work && !check) {
            sealBuild(db, completed);
            if (summary) storeReport(db, completed, p.revision, summary);
          }
        } else if (beforeReceipt && (modelFailure || modelLimit)) {
          // A provider failure or output-limit stop before the isolated guest
          // produced any receipt has no project-side effect. Mark it as a
          // retryable failure instead of an unknown result, so the user can
          // continue from the conversation without a manual recovery screen.
          change(r, 'failed', { reason: modelFailure ?? 'MODEL_LIMIT' });
        } else if (
          work &&
          !check &&
          engineering &&
          error instanceof engineering.BuildStopped &&
          started > 0 &&
          known === started &&
          !modelFailure &&
          db.get('execution-evidence', run.id) &&
          (!work.spec.bridge || db.get('bridge-stop', run.id))
        ) {
          // Deterministic worker outcomes are retryable from the conversation.
          // Keep them out of the review state reserved for unknown external
          // effects, while preserving whether the worker made no progress or
          // stopped before its required check.
          sealStopped(db, change(r, 'failed', { reason: error.reason }), p.revision);
        } else if (
          db.get('bridge-intent', run.id) ||
          (check && db.get('execution-ref', run.id)) ||
          (started && (known !== started || work))
        )
          change(r, 'review', {
            reason:
              modelFailure ??
              (db.get('bridge-lost', run.id) ? 'BRIDGE_LOST' : work ? 'REVIEW' : 'MODEL_INTERRUPTED'),
          });
        else change(r, 'failed', { reason: modelFailure ?? fault(error) });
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
    // Reserve in increments so a long development session can continue
    // across many model windows. Re-read project spend before each increase.
    const protectedTokens = Math.min(81920, tuning.window + 8192);
    const remaining = (room = records ? Math.min(reserved, tuning.window) : tuning.window) => {
      const used = tokens + outstanding;
      if (
        (work || (records && started > 0)) &&
        !check &&
        charge.tokens - used < room &&
        !closed &&
        !abort.signal.aborted &&
        get(run.id).state === 'running'
      ) {
        const extra = extendHold(
          s,
          usage(),
          charge,
          work ? Math.max(changeTokens, room) : room - (charge.tokens - used),
        );
        if (extra) {
          db.atomic(() => db.put('charge', run.id, { ...charge, ...extra }));
          Object.assign(charge, extra);
        }
      }
      return charge.tokens - used;
    };
    try {
      const context: PromptContext = {
        tuning,
        history: projection.history,
        remaining,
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
        // Quoting parallel requests must not grow a durable hold. Actual
        // admission rechecks free capacity and extends it synchronously.
        available: () => {
          if (!work || check) return 0;
          const free = charge.tokens - tokens - outstanding + availableInput(s, usage(), s.tokens);
          return Math.max(0, Math.floor((free - protectedTokens) / auxiliaryTokens));
        },
        reserve: (key: string, protect = 0, amount = auxiliaryTokens) => {
          if (!work || check || !meter.valid() || auxiliary.has(key)) return;
          requireThat(
            Number.isSafeInteger(amount) && amount > 0 && Number.isSafeInteger(protect) && protect >= 0,
            'INVALID',
          );
          const need = protectedTokens + protect * auxiliaryTokens + amount;
          if (remaining(need) < need) return;
          auxiliary.set(key, amount);
          outstanding += amount;
          charge.requests = started + auxiliary.size;
          db.atomic(() => db.put('charge', run.id, charge));
          return {
            settle: (n: number) => {
              requireThat(auxiliary.get(key) === amount && Number.isSafeInteger(n) && n >= 0, 'DENIED');
              auxiliary.set(key, 0);
              outstanding -= amount;
              tokens += n;
              requireThat(tokens + outstanding <= charge.tokens, 'BUDGET');
            },
          };
        },
        credential: () => credential ?? '',
        failure: (reason: string, rejected = false) => {
          modelFailure ??= reason;
          // Only a pre-stream HTTP 429 is a rejected attempt in RT. A
          // partial stream, other HTTP errors or a build keep their holds.
          if (!work && rejected && started === known + 1 && !draft) known++;
        },
        valid: () =>
          !closed &&
          configured() &&
          project().trusted &&
          project().revision === p.revision &&
          get(run.id).state === 'running',
        started: () => {
          requireThat(started === known, 'BUDGET');
          if (records) {
            requireThat(
              meter.valid() && db.need<Conversation>('conversation', run.session).state === 'open',
              'DENIED',
            );
            if (s.provider !== 'local') {
              const approval = db.need<ProductApproval>('approval', run.id);
              requireThat(approval.state === 'approved' && approval.expires > db.now(), 'DENIED');
            }
          }
          requireThat((work ? !check : !!records || started === 0) && remaining() > 0, 'BUDGET');
          charge.requests = ++started + auxiliary.size;
          db.atomic(() => db.put('charge', run.id, charge));
        },
        usage: (n: number) => {
          known++;
          tokens += n;
          requireThat(known === started && tokens + outstanding <= charge.tokens, 'BUDGET');
        },
      };
      const guidance =
        work && !check && saveInstruction(db, run.id)
          ? liveGuidance(
              db,
              p.revision,
              run,
              cancel,
              () => !abort.signal.aborted && meter.valid() && started === known,
            )
          : undefined;
      let answer: string | FailedTest;
      if (work) {
        requireThat(engineering && bridge, 'UNAVAILABLE');
        answer = await (work.spec.bridge ? bridge.remoteBuild : engineering.build)(
          directory,
          db,
          run.id,
          text,
          s,
          work,
          { ...meter, assigned: wake, ...(guidance && { guidance }) },
          abort.signal,
        );
        if (!check && typeof answer === 'string') {
          const facts = candidateFacts(db, run.id);
          requireThat(answer === 'Verified isolated candidate ' + facts.candidate, 'REVIEW');
          if (facts.mismatch) throw new engineering.BuildStopped(facts.mismatch);
          // One tool-free Main response, using the original approval and
          // remaining metered allowance. No retries or separate reservation.
          if (
            !facts.remaining.length &&
            work.spec.mainReport &&
            !binding.direct &&
            started > 0 &&
            started === known &&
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
                  failure: () => {},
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
        answer = await main.consult(db.project, run.id, text.slice(historyUnits), {
          settings: s,
          tuning,
          reservation: reserved,
          session: run.session,
          ...conversation,
          ...(records && {
            records,
            ...(supers && { supers }),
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
        const names = readOnly.inspection.files.join('、');
        const note = /\p{Script=Han}/u.test(input.text)
          ? '只读分析了 ' +
            names +
            '。' +
            (readOnly.partial ? '长文件仅查看了开头和结尾，未检查省略的内容。' : '') +
            '未运行项目程序或写入文件。'
          : 'Read-only analysis of ' +
            names +
            '. ' +
            (readOnly.partial ? 'Only the beginning and end of long files were inspected. ' : '') +
            'No programs were run or files changed.';
        answer =
          Array.from(answer)
            .slice(0, 32768 - 2 - Array.from(note).length)
            .join('') +
          '\n\n' +
          note;
      }
      finish(answer);
    } catch (e) {
      finish(undefined, e);
    }
  }
  const awaitingBudget = new Set<string>();
  function wake() {
    if (closed || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (closed || slots.size >= 2) return;
      const active = [...slots.values()];
      const seen = new Set(active.map((slot) => slot.session));
      let building = active.some((slot) => slot.build);
      const rows = all();
      const dispatching = new Set<string>();
      for (const run of rows) {
        if (slots.size >= 2) break;
        const build = run.mode === 'build';
        const lane = (build ? 'work:' : 'talk:') + run.session;
        if (!pending(run)) continue;
        if (pendingBudget(db, run)) {
          awaitingBudget.add(run.id);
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
        if (
          after &&
          (pending(get(after.run)) ||
            rows.some((r) => pending(r) && db.get<{ run: string }>('recheck', r.id)?.run === after.run))
        )
          continue;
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
                    e instanceof TargetError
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
    for (const id of awaitingBudget) {
      const run = get(id);
      if (pendingBudget(db, run)) continue;
      awaitingBudget.delete(id);
      if (expireBudget(db, run)) wake();
    }
    for (const a of approvals())
      if (a.state === 'pending' && a.expires <= db.now()) {
        db.atomic(() => decide(a.id, a.revision, false));
        wake();
      }
  }
  return {
    submit,
    get,
    context,
    localHistory: (session: string) => localHistory(db, session, all()),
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

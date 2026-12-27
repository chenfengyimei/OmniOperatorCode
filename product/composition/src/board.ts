import type {
  Conversation,
  ProductApproval,
  ProductEvent,
  ProductProject,
  ProductRun,
} from '@omnioperator/pd-contracts';
import { pending, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import {
  type ActivityPage,
  boardPages,
  type ExecutionPage,
  type OverviewPage,
  type TasksPage,
  type WebCommand,
} from '@omnioperator/wb-contracts';
import { failedBeforeReceipt, interruptedBuild } from './build-recovery.js';
import { type CaseView, readCases } from './cases.js';
import { reviewDelivery, reviewFilesCurrent } from './control.js';
import { interventions } from './interventions.js';
import { saveInstruction, saveResult } from './project-save.js';
import { buildResult, candidateFacts, recentBuilds, recentReviews } from './review.js';
import { conversationMode } from './session-mode.js';
import { buildEvidence, type Recheck, verification } from './verification.js';
import type { WebIntent } from './web-intent.js';

type Query = Extract<WebCommand, { action: keyof typeof boardPages }>;
type Summary = OverviewPage['items'][number];
type Task = TasksPage['items'][number];
type Event = ActivityPage['items'][number];
type Worker = Task['workers'][number] & { run: string; taskId: string };
type Row = Pick<Task, 'id' | 'profile' | 'state' | 'generation' | 'revision' | 'run'> & { goalId?: string };
type Dependency = { run: string; task: string; workstream: string; planId: string; requires: string[] };
type Edge = ExecutionPage['items'][number];
type Node = Edge['target'];
function counts(rows: Row[]) {
  const has = (...states: string[]) => rows.filter((r) => states.includes(r.state)).length;
  return {
    total: rows.length,
    running: has('running', 'assigned', 'verifying'),
    completed: has('completed'),
    blocked: has('blocked', 'waiting-dependency', 'paused'),
    waiting: has('waiting-approval', 'waiting-review'),
  };
}
function reason(state: string): Task['block'] {
  switch (state) {
    case 'approval':
    case 'waiting-approval':
      return 'approval';
    case 'waiting-review':
      return 'review';
    case 'review':
      return 'unknown';
    case 'waiting-dependency':
      return 'dependency';
    case 'blocked':
    case 'paused':
      return state;
    default:
      return null;
  }
}

function page<T>(all: T[], after: number, limit: number) {
  requireThat(after <= all.length, 'CONFLICT');
  const items = all.slice(after, after + limit);
  // A dense task may have a thousand prerequisites. Never split a task record.
  while (items.length > 1 && Buffer.byteLength(JSON.stringify(items)) > 220 * 1024) items.pop();
  return { items, total: all.length, next: after + items.length < all.length ? after + items.length : null };
}

// Unknown usage stays on the original ledger. Only a proven delivery with no
// other open effect can move from the decision queue to notifications.
function usageAfterDelivery(
  db: Journal,
  trust: number,
  run: ProductRun,
  alert: ReturnType<typeof interventions>['alerts'][number],
  unresolved: ReadonlySet<string | undefined>,
) {
  if (
    alert.charge?.state !== 'unknown' ||
    alert.approval?.state !== 'approved' ||
    alert.terminal ||
    alert.https ||
    (alert.bridge && !alert.bridge.verified) ||
    unresolved.has(run.id) ||
    alert.tasks.some((t) => t.state !== 'completed') ||
    alert.workers.some((w) => !['settled', 'cancelled'].includes(w.state)) ||
    alert.decisions.some(
      (d) => unresolved.has(d.id) || !['applied', 'restored', 'committed'].includes(d.state),
    )
  )
    return false;
  const req = saveInstruction(db, run.id);
  if (
    req?.trust !== trust ||
    req.key !== run.key ||
    req.conflict ||
    !req.approved ||
    !req.job ||
    req.job !== db.latestRecheck(run.id)
  )
    return false;
  // Unlike the four currently deliverable candidates, historical receipts
  // retain their original and independent verification evidence.
  const status = saveResult(db, run);
  return status === 'saved' || status === 'undone';
}

// No prompt, answer, raw event kind, path, arbitrary error, environment or ticket payload is projected.
// An observation is linked only by the recorded run/task binding, never by its position in the journal.
export function board(db: Journal, p: ProductProject, q: Query) {
  const cursor = db.cursor(),
    trust = p.revision,
    meta = { project: p.id, trust, generation: db.generation, cursor };
  requireThat((!q.after && !q.watermark) || q.watermark === cursor, 'CONFLICT');
  const sessions = new Map(
    db
      .list<Conversation>('conversation')
      .filter((c) => c.project === p.id && c.state !== 'cleared')
      .map((c) => [c.id, c]),
  );
  const runs = new Map(
    db
      .list<ProductRun>('run')
      .filter(
        (r) =>
          r.project === p.id &&
          sessions.has(r.session) &&
          !(r.state === 'cancelled' && db.get('message-route', r.id)) &&
          db.get<{ trust: number }>('binding', r.id)?.trust === trust,
      )
      .map((r) => [r.id, r]),
  );
  const identity = (r: ProductRun) => ({ session: r.session, run: r.id, mode: conversationMode(db, r) });
  const byRun = (r: string) => {
    const run = runs.get(r);
    requireThat(run, 'DENIED');
    return run;
  };
  const rows = db.list<Row>('task-view').filter((t) => runs.has(t.run));
  const tasks = new Map(rows.map((t) => [t.id, t]));
  const workers = db.list<Worker>('worker-view').filter((w) => tasks.get(w.taskId)?.run === w.run);
  const allocated = Map.groupBy(workers, (w) => w.taskId);
  const recheck = (id: string) => {
    const check = db.get<Recheck>('recheck', id);
    return check?.trust === trust &&
      runs.has(check.run) &&
      runs.get(check.run)?.session === runs.get(id)?.session
      ? check.run
      : null;
  };
  const at = new Map<string, number>(),
    observed = new Map<string, number>();
  const end = q.action === 'activity' ? cursor - q.after : cursor;
  requireThat(end >= 0, 'CONFLICT');
  const events = end ? db.page(Math.max(0, end - 128), Math.min(128, end)).events.reverse() : [];
  const eventRows: Event[] = [];
  let next = end > 128 ? cursor - end + 128 : null;
  function activity(e: ProductEvent): Event | undefined {
    if (e.project !== p.id) return;
    const run = e.run ? runs.get(e.run) : undefined;
    if (e.run && (!run || (e.session && run.session !== e.session))) return;
    const session = run?.session ?? e.session ?? null;
    const item: Event = {
      sequence: e.sequence,
      at: e.at,
      run: run?.id ?? null,
      session,
      task: null,
      mode: run ? conversationMode(db, run) : null,
      kind: 'run',
      agent: 'host',
      state: 'observed',
      proof: 'missing',
      reference: null,
      count: 1,
    };
    if (!run) {
      if (e.kind.startsWith('collaboration.') && e.revision === trust && e.subject === p.id && !session)
        return {
          ...item,
          kind: e.kind === 'collaboration.intervene' ? 'intervention' : 'collaboration',
          agent: 'user',
        };
      const c = session && sessions.get(session);
      if (
        !c ||
        e.subject !== session ||
        !/^conversation\.(created|archived|open)$/.test(e.kind) ||
        db.get('title-scope', session) !== digest([p.id, session, trust, c.title])
      )
        return;
      return { ...item, kind: 'conversation', agent: 'user', state: e.kind.slice(13) };
    }
    if (!at.has(run.id)) at.set(run.id, e.at);
    const state = e.kind.split('.')[1] ?? '';
    if (/^run\.(queued|approval|running|paused|failed|cancelled|review|completed|text)$/.test(e.kind)) {
      const source = run.mode === 'build' ? recheck(run.id) : null;
      if (source)
        return {
          ...item,
          kind: 'verification',
          agent: 'tool',
          state,
          reference: source,
          proof: state === 'failed' ? 'failed' : state === 'review' ? 'unknown' : 'observed',
        };
      if (state === 'approval')
        return { ...item, kind: 'approval', agent: 'approval', state: 'pending', reference: run.id };
      if (state === 'review' && interruptedBuild(db, run))
        return { ...item, kind: 'run', state: 'failed', proof: 'failed' };
      if (state === 'review') return { ...item, kind: 'recovery', state, proof: 'unknown' };
      if (state === 'completed' && run.mode === 'build') {
        const outcome = buildResult(db, run);
        if (outcome === 'empty') return { ...item, agent: 'worker', state: 'failed', proof: 'failed' };
        if (outcome === 'candidate')
          return { ...item, kind: 'candidate', agent: 'worker', state, proof: 'observed', reference: run.id };
      }
      return {
        ...item,
        agent: e.revision === 1 && state === 'queued' ? 'user' : item.mode === 'work' ? 'worker' : 'main',
        kind:
          e.revision === 1 && state === 'queued'
            ? 'request'
            : run.mode === 'plan' && state === 'completed'
              ? 'plan'
              : 'run',
        state,
      };
    }
    if (/^approval\.(approved|expired|rejected)$/.test(e.kind))
      return { ...item, kind: 'approval', agent: 'approval', state, reference: run.id };
    if (/^delivery\.(pending|writing|review|applied|restored|rejected|committed)$/.test(e.kind)) {
      const t = db.get<{ trust: number; run: string }>('ticket', e.subject);
      if (t?.trust === trust && t.run === run.id)
        return {
          ...item,
          agent: 'delivery',
          kind: 'delivery',
          state,
          reference: e.subject,
          proof: ['writing', 'review'].includes(state) ? 'unknown' : 'observed',
        };
    }
    if (e.kind === 'organization.changed') return { ...item, kind: 'organization', agent: 'worker' };
    if (e.kind === 'tool.observed')
      return { ...item, kind: 'tool', agent: 'tool', reference: run.id, proof: 'observed' };
    if (/^(task|assignment|attempt)\.[a-z-]{1,32}$/.test(e.kind)) {
      const t = tasks.get(e.subject);
      if (t?.run !== run.id) return;
      if (!observed.has(t.id)) observed.set(t.id, e.at);
      return {
        ...item,
        task: t.id,
        state,
        kind: e.kind.startsWith('task.') ? 'task' : e.kind.startsWith('attempt.') ? 'attempt' : 'assignment',
        agent: 'worker',
        reference: t.id,
      };
    }
    return;
  }
  for (const e of events) {
    const item = activity(e);
    if (!item) continue;
    if (q.action === 'activity') {
      if (
        (q.session && q.session !== item.session) ||
        (q.run && q.run !== item.run) ||
        (q.task && q.task !== item.task) ||
        (q.agent && q.agent !== item.agent && (!item.task || tasks.get(item.task)?.profile !== q.agent)) ||
        (q.state && item.state !== q.state) ||
        (q.since !== undefined && item.at < q.since) ||
        (q.before !== undefined && item.at >= q.before)
      )
        continue;
      const last = eventRows.at(-1);
      if (
        last &&
        item.state === 'text' &&
        last.state === 'text' &&
        last.run === item.run &&
        last.sequence - last.count === item.sequence
      ) {
        last.count++;
        continue;
      }
      if (eventRows.length >= 64) {
        next = cursor - e.sequence;
        break;
      }
    }
    eventRows.push(item);
  }
  if (q.action === 'activity') return boardPages.activity({ ...meta, items: eventRows, next });
  const grouped = Map.groupBy(rows, (t) => t.run);
  const relevant = [...runs.values()]
    .reverse()
    .filter(
      (r) => (!q.run || q.run === r.id) && (!('session' in q) || !q.session || q.session === r.session),
    );
  const dependencies = (t: Row) => {
    const d = db.get<Dependency>('web-dependencies', t.id);
    return d?.run === t.run && d.task === t.id ? d : null;
  };
  function detail(t: Row): Task {
    const d = dependencies(t);
    const refs = d?.requires.filter((req) => tasks.get(req)?.run === t.run) ?? null;
    const log = allocated.get(t.id) ?? [];
    const raw = db.get<CaseView>('case-view', t.id);
    const c = raw?.task === t.id ? readCases(raw) : null;
    const decision = c?.acceptance.at(-1);
    const intervention = c?.cases.at(-1)?.state ?? null;
    return {
      ...identity(byRun(t.run)),
      id: t.id,
      state: t.state,
      generation: t.generation,
      revision: t.revision,
      profile: t.profile,
      goal: t.goalId ?? null,
      plan: d?.planId ?? null,
      stream: d?.workstream ?? null,
      block: reason(t.state) ?? (intervention === 'escalated' ? 'intervention' : null),
      updated: observed.get(t.id) ?? null,
      requires: refs,
      missing: d && refs ? d.requires.length - refs.length : 0,
      attempts: log.length,
      workers: log
        .slice(-64)
        .map(({ id, state, attempt, generation }) => ({ id, state, attempt, generation })),
      proofs: decision?.evidence ?? 0,
      checks: decision?.checks ?? 0,
      verdict: decision?.verdict ?? null,
      proof: decision?.evidence ? 'observed' : 'missing',
      intervention,
      requests: c?.requests ?? 0,
      transfers: c?.transfers.length ?? 0,
    };
  }
  if (q.action === 'tasks') {
    const needle = q.search?.trim().toLowerCase();
    const filtered = rows.filter(
      (t) =>
        (!q.run || q.run === t.run) &&
        (!q.session || runs.get(t.run)?.session === q.session) &&
        (!q.task || q.task === t.id) &&
        (!q.state || q.state === t.state) &&
        (!q.agent || q.agent === t.profile || allocated.get(t.id)?.some((w) => w.id === q.agent)) &&
        (!needle ||
          [t.id, t.goalId, t.run, t.profile, dependencies(t)?.workstream].some((v) =>
            v?.toLowerCase().includes(needle),
          )) &&
        (!q.block || detail(t).block === q.block),
    );
    requireThat(q.after <= filtered.length, 'CONFLICT');
    const first = page(filtered.slice(q.after, q.after + 32).map(detail), 0, 32).items;
    return boardPages.tasks({
      ...meta,
      items: first,
      total: filtered.length,
      next: q.after + first.length < filtered.length ? q.after + first.length : null,
    });
  }
  const alerts = new Map(interventions(db, trust, relevant).alerts.map((x) => [x.run, x]));
  const approvals = db
    .list<ProductApproval>('approval')
    .filter((a) => a.project === p.id && a.state === 'pending' && runs.has(a.run));
  const positions = new Map(approvals.map((a, i) => [a.run, i]));
  const approvalsById = new Map(
    db
      .list<ProductApproval>('approval')
      .filter((a) => a.project === p.id && runs.has(a.run))
      .map((a) => [a.id, a]),
  );
  const intents = db.list<WebIntent>('web-intent').filter((i) => i.trust === trust && i.state === 'checking');
  // A browser may lose the response after the host has already accepted a
  // submission or approval. Those records are settled by the authoritative
  // run/approval projection and must not keep the inbox open forever. An
  // intent with no verifiable owner remains actionable and is still counted.
  const needsIntentCheck = (i: WebIntent) => {
    if (i.action === 'submit' || i.action === 'feedback') return !i.reference || !runs.has(i.reference);
    if (i.action === 'create') return !i.reference || !sessions.has(i.reference);
    if (i.action === 'decide') return !i.reference || !approvalsById.has(i.reference);
    return true;
  };
  const pendingIntents = intents.filter(needsIntentCheck);
  const unresolved = new Set(pendingIntents.map((i) => i.reference));
  const eligible = new Set<string>();
  if (relevant.some((r) => r.mode === 'build' && r.state === 'completed')) {
    try {
      for (const item of recentBuilds(db, trust)) eligible.add(item.decision.id);
    } catch {
      eligible.clear();
    }
  }
  // Several browser retries can finish with the same candidate tree. Only the
  // newest copy should occupy the inbox. Older copies remain visible in the
  // result history, but they no longer ask the user to verify the same files
  // a second time.
  const latestCandidate = new Map<string, string>();
  for (const run of relevant) {
    if (buildResult(db, run) !== 'candidate') continue;
    try {
      const review = recentReviews(db, trust, run.id)[0];
      const candidate = review?.decision.candidate;
      if (candidate && !latestCandidate.has(candidate)) latestCandidate.set(candidate, run.id);
    } catch {
      // summarize() will expose an unknown result for malformed evidence.
    }
  }
  function summarize(r: ProductRun): Summary {
    const id = r.id;
    const list = grouped.get(id) ?? [];
    const current =
      list.find((t) => ['assigned', 'running', 'verifying'].includes(t.state)) ??
      list.find((t) => reason(t.state)) ??
      list.at(-1);
    const currentWorker = current
      ? allocated.get(current.id)?.findLast((w) => w.generation === current.generation)
      : undefined;
    const approval = positions.get(id) ?? null;
    const a = alerts.get(id);
    // A missing meter or incomplete answer does not request a decision.
    // Keep real effects, including builds without tasks, and unresolved writes.
    const modelOnly =
      !list.length &&
      !a?.workers.length &&
      !a?.terminal &&
      !a?.https &&
      !a?.proofs &&
      !a?.decisions.length &&
      ((r.mode !== 'build' && !a?.bridge) || (a?.charge?.state === 'unknown' && failedBeforeReceipt(db, r)));
    let attention: Summary['attention'] =
      (a?.unresolved && !modelOnly) || unresolved.has(id)
        ? 'inspect'
        : approval !== null
          ? approvals[approval]?.action === 'execute'
            ? 'execute'
            : 'disclose'
          : r.state === 'paused'
            ? 'resume'
            : null;
    let result: Summary['result'] = null;
    const origin = recheck(id);
    const outcome = buildResult(db, r);
    const noChange = outcome === 'empty';
    const interrupted = interruptedBuild(db, r);
    if (
      !attention &&
      (noChange ||
        (r.mode === 'build' &&
          r.state === 'failed' &&
          [
            'PLAN_REJECTED',
            'NO_CHANGE',
            'NO_PROGRESS',
            'REQUEST_LIMIT',
            'TARGET_MISMATCH',
            'TARGET_CONTENT',
            'TARGET_SCOPE',
            'TARGET_LIMIT',
            'MODEL_CONTEXT',
            'TARGET_EXISTS',
            'TARGET_AMBIGUOUS',
            'TARGET_BUDGET',
            'TARGET_COVERAGE',
          ].includes(r.reason ?? '')))
    )
      attention = 'failed';
    if (outcome === 'candidate') {
      try {
        const review = recentReviews(db, trust, id)[0];
        requireThat(review, 'REVIEW');
        const candidate = review.decision.candidate;
        const v = eligible.has(id) ? verification(db, id, trust) : null;
        const evidence = eligible.has(id) && !!buildEvidence(db, id, trust, v);
        const current = evidence && reviewFilesCurrent(db, p, id, candidate);
        const valid = eligible.has(id) && evidence && current;
        const {
          receipt,
          view: { tickets, delivery },
        } = reviewDelivery(db, trust, id, candidate, valid);
        const ticket =
          tickets.findLast((t) => t.state === 'pending' && t.expires > db.now()) ?? tickets.at(-1);
        const proof = !valid
          ? 'stale'
          : !v
            ? 'missing'
            : v.state === 'passed'
              ? 'passed'
              : v.state === 'failed'
                ? 'failed'
                : v.state === 'review'
                  ? 'unknown'
                  : v.state === 'cancelled'
                    ? 'stale'
                    : 'pending';
        result = {
          candidate,
          files: review.changes.length,
          tests: review.tests.length,
          proof,
          job: v?.job ?? null,
          ticket: ticket?.id ?? null,
          kind: ticket?.kind ?? null,
          delivery: ticket?.state ?? null,
        };
        if (receipt === 'uncertain' || (receipt && receipt.candidate !== candidate)) attention = 'inspect';
        else if (
          attention === 'inspect' &&
          approval === null &&
          a &&
          receipt &&
          ticket?.id === receipt.id &&
          usageAfterDelivery(db, trust, r, a, unresolved)
        )
          attention = null;
        const duplicate = latestCandidate.get(candidate) !== id;
        if (!duplicate) {
          if ((ticket && unresolved.has(ticket.id)) || proof === 'unknown') attention = 'inspect';
          else if (!attention && evidence && candidateFacts(db, id).mismatch) attention = 'failed';
          else if (!attention && saveInstruction(db, id)?.approved && !ticket) {
            const status = saveResult(db, r);
            if (status === 'uncertain') attention = 'inspect';
            else if (status === 'conflict' || status === 'stopped') attention = 'failed';
          } else if (!attention && result.files && ticket?.state !== 'committed') {
            if (proof === 'failed') attention = 'failed';
            else if (proof === 'missing') attention = 'verify';
            // An older candidate becomes stale after another candidate is
            // written. Keep it in history, but do not turn it into a dead-end
            // inbox item. Missing evidence for the current tree still needs
            // inspection.
            else if (proof === 'stale' && eligible.has(id) && (current || !evidence)) attention = 'inspect';
            else if (proof === 'passed')
              attention = delivery.pendingUntil
                ? (ticket?.kind ?? 'delivery')
                : delivery.kinds.includes('apply')
                  ? 'apply'
                  : null;
          }
        }
      } catch {
        attention = 'inspect';
      }
    }
    if (
      !attention &&
      list.some((t) => db.get<CaseView>('case-view', t.id)?.cases.at(-1)?.state === 'escalated')
    )
      attention = 'intervention';
    const count = db.get<{ proofs: unknown[] }>('execution-evidence', id)?.proofs?.length ?? 0;

    return {
      ...identity(r),
      state: noChange || interrupted ? 'failed' : r.state,
      created: r.created,
      updated: at.get(id) ?? null,
      tasks: counts(list),
      workers: list.reduce((n, t) => n + (allocated.get(t.id)?.length ?? 0), 0),
      current: current
        ? {
            task: current.id,
            profile: current.profile,
            generation: current.generation,
            attempt: currentWorker?.attempt ?? null,
          }
        : null,
      block:
        attention === 'inspect'
          ? 'unknown'
          : interrupted
            ? null
            : modelOnly && r.state === 'review'
              ? null
              : (reason(r.state) ?? (current ? reason(current.state) : null)),
      proofs: count,
      result,
      attention,
      approval,
      recheck: origin,
    };
  }
  if (q.action === 'overview') {
    const all = relevant.map(summarize);
    const orders = [...sessions.keys()].filter(
      (s) =>
        (!q.session || s === q.session) &&
        !q.run &&
        db.get<{ trust: number }>('next-intervention', s)?.trust === trust,
    );
    const set = new Set(relevant.map((r) => r.id));
    const selected = rows.filter((t) => set.has(t.run));
    // A failed run is a notification. It already reached a terminal state and
    // cannot be advanced by an approval action. Keeping it in this queue made
    // the inbox grow forever after the user had returned to the conversation.
    // Unknown outcomes remain actionable because the user still has to inspect
    // the original effect before anything can safely continue.
    const queue = all.filter((r) => r.attention && r.attention !== 'failed');
    const linked = new Set(
      queue.filter((w) => w.attention === 'inspect').flatMap((w) => [w.run, w.result?.ticket]),
    );
    const check = pendingIntents.filter(
      (i) => !q.session && !q.run && (!i.reference || !linked.has(i.reference)),
    ).length;
    // Keep the active job above the messages waiting for its result.
    const waiting = new Set(db.list<{ id?: string }>('run-after').map((item) => item.id));
    const priority = (id: string) => (pending(byRun(id)) ? (waiting.has(id) ? 1 : 2) : 0);
    const list =
      q.scope === 'attention'
        ? queue
        : q.scope === 'interruptions'
          ? all.filter(
              (r) =>
                r.attention === 'failed' ||
                r.state === 'failed' ||
                (byRun(r.run).mode !== 'build' &&
                  (r.state === 'review' || alerts.get(r.run)?.charge?.state === 'unknown')) ||
                (r.attention === null && r.result && alerts.get(r.run)?.charge?.state === 'unknown'),
            )
          : q.scope === 'results'
            ? all.filter((r) => r.result)
            : [...all].sort((a, b) => priority(b.run) - priority(a.run));
    const batch = q.scope === 'interventions' ? page(orders, q.after, 32) : null;
    return boardPages.overview({
      ...meta,
      ...(batch ? { total: orders.length, next: batch.next, items: [] } : page(list, q.after, 16)),
      tasks: counts(selected),
      workers: workers.filter((w) => set.has(w.run)).length,
      running: relevant.filter(pending).length,
      pending: queue.length + orders.length + check,
      checking: check,
      interventions: batch?.items ?? orders.slice(0, 32),
      interventionCount: orders.length,
      lastResult: all.find((r) => r.result) ?? null,
      activities: eventRows.filter(
        (e) => (!q.session || e.session === q.session) && (!q.run || e.run === q.run),
      ).length,
      partial: cursor > 128,
      model: !!db.get('settings', 'model'),
      indexed: !!db.get('workspace', 'index'),
    });
  }
  const run = byRun(q.run);
  const summary = summarize(run);
  const edges: Edge[] = [];
  const info = q.flow === 'information';
  const node = (
    kind: Node['kind'],
    id: string,
    state: string,
    owner: string,
    extras: Partial<Node> = {},
  ): Node => ({
    kind,
    id,
    state,
    owner,
    task: null,
    attempt: null,
    updated: null,
    proof: 'missing',
    block: null,
    ...extras,
  });
  const edge = (source: Node | null, target: Node, edge: Edge['edge']) =>
    edges.push({ source, target, edge });
  const root = node('run', run.id, summary.state, summary.mode === 'work' ? 'worker' : 'main', {
    updated: summary.updated,
    block: summary.block,
    proof: summary.proofs ? 'observed' : 'missing',
  });
  const approval = db.get<ProductApproval>('approval', run.id);
  if (info) {
    const context = node('context', run.session, 'observed', 'user');
    edge(node('goal', run.session, 'observed', 'user'), context, 'context');
    edge(context, root, 'input');
  } else {
    edge(null, root, 'origin');
  }
  if (approval?.project === p.id && approval.run === run.id) {
    const decision = node('approval', approval.id, approval.state, 'user');
    if (approval.state === 'approved') edge(decision, root, 'authorizes');
    else edge(root, decision, 'decides');
  }
  const plans = new Map<string, Node>();
  const nodes = new Map<string, Node>();
  const details = (grouped.get(run.id) ?? []).map(detail);
  for (const t of details) {
    const w = t.workers.findLast((w) => w.generation === t.generation);
    nodes.set(
      t.id,
      node('task', t.id, t.state, t.profile, {
        task: t.id,
        proof: t.proof,
        block: t.block,
        attempt: w?.attempt ?? null,
        updated: t.updated,
      }),
    );
  }
  for (const t of details) {
    const target = nodes.get(t.id);
    if (!target) continue;
    if (summary.mode === 'work') edge(root, target, 'input');
    else if (!t.plan || !t.requires) edge(null, target, 'unsynced');
    else if (info) {
      const plan = plans.get(t.plan) ?? node('plan', t.plan, 'observed', 'main');
      if (!plans.has(t.plan)) edge(root, plan, 'produces');
      plans.set(t.plan, plan);
      edge(plan, target, 'input');
    } else {
      if (!t.requires.length && !t.missing) edge(null, target, 'origin');
      if (t.missing) edge(null, target, 'unsynced');
      for (const dep of t.requires)
        edge(nodes.get(dep) ?? null, target, nodes.has(dep) ? 'requires' : 'unsynced');
    }
    for (const w of t.workers)
      edge(
        target,
        node('worker', w.id, w.state, t.profile, { task: t.id, attempt: w.attempt }),
        info ? 'input' : 'assigns',
      );
  }
  if (summary.proofs) edge(root, node('tool', run.id, 'observed', 'tool', { proof: 'observed' }), 'checks');
  const result = summary.result;
  if (result) {
    const candidate = node('candidate', result.candidate, 'observed', 'worker', { proof: result.proof });
    edge(root, candidate, 'produces');
    if (result.job)
      edge(
        candidate,
        node('verification', result.job, result.proof, 'tool', { proof: result.proof }),
        'checks',
      );
    if (result.ticket && result.delivery)
      edge(
        candidate,
        node('delivery', result.ticket, result.delivery, 'user', { proof: result.proof }),
        'delivers',
      );
  }
  return boardPages.execution({
    ...meta,
    ...identity(run),
    flow: q.flow,
    ...page(edges, q.after, 48),
    missing: edges.filter((e) => e.edge === 'unsynced').length,
  });
}

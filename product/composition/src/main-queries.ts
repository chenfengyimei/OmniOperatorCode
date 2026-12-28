import type { Conversation, ProductApproval, ProductRun } from '@omnioperator/pd-contracts';
import { cleanText, requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { buildReviewRequiresInspection } from './build-recovery.js';
import { pendingBudget } from './dispatch-budget.js';
import { promptParts } from './model-context.js';
import { sessionFamily } from './session-mode.js';
import { readSteps, reportedMembers } from './team-records.js';
import { roster } from './worker-directory.js';
import { storedMessages } from './worker-pages.js';
import { workerActivity } from './worker-steps.js';

type Activity = ReturnType<typeof workerActivity>;
type Action = [
  ordinal: number,
  tool: Activity[number]['activity']['name'],
  returned: boolean,
  exit?: number | null,
];

function actionLog(events: Activity) {
  return events.map(
    ({ activity: { ordinal, name, returned, exit } }): Action =>
      exit === undefined ? [ordinal, name, returned] : [ordinal, name, returned, exit],
  );
}

// The approval stores compact facts only. Never put a command, digest,
// path, private report, code fragment or tool output into a Main query.
type Check = [
  ordinal: number,
  tool: 'bash' | 'test' | 'other',
  result: number | null | 'missing' | 'unavailable',
  resolvedBy?: number,
];

function checkHistory(events: Activity) {
  const log: Check[] = [];
  const passed = new Map<string, number>();
  let failed: Check | undefined;
  let unknown: Check | undefined;
  let missing: Check | undefined;
  let resolved = false;
  // Pair with the nearest subsequent success in this run and lane. A
  // missing receipt or an old command without an identity stays unpaired.
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (!event) continue;
    const {
      activity: { name, ordinal, exit, returned },
      key,
    } = event;
    if (name !== 'test' && name !== 'bash' && name !== 'other') continue;
    const result = !returned ? 'missing' : exit === undefined ? 'unavailable' : exit;
    const row: Check = [ordinal, name, result];
    log.push(row);
    if (result === 'missing' || result === 'unavailable') {
      missing ??= row;
      continue;
    }
    if (result === 0) {
      if (key) passed.set(key, ordinal);
      continue;
    }
    const match = key && passed.get(key);
    if (match) {
      row.push(match);
      resolved = true;
    } else if (result === null) unknown ??= row;
    else failed ??= row;
  }
  return { log, failed, unknown, missing, resolved };
}

// Capture before disclosure. Reuse across pages and across the approval wait.
// A stable Worker id proves affinity, never a right to read a different chat.
export function mainRecords(
  db: Journal,
  session: string,
  trust: number,
  runs: ProductRun[],
  deliveryOf: (run: ProductRun) => string | undefined,
) {
  const records = [];
  const seen = new Set<string>();
  let recentRuns = 0;
  for (const run of runs.toReversed()) {
    if (
      run.project !== db.project ||
      (run.session !== session &&
        (!['open', 'archived'].includes(db.get<Conversation>('conversation', run.session)?.state ?? '') ||
          !!db.get('worker-source', run.session) ||
          db.get<{ direct?: boolean }>('binding', run.id)?.direct)) ||
      run.mode !== 'build' ||
      db.get<{ trust: number }>('binding', run.id)?.trust !== trust ||
      db.get('recheck', run.id)
    )
      continue;
    const team = roster(db, trust, run.id);
    if (!team) continue;
    requireThat(team.session === run.session, 'DENIED');
    const steps = readSteps(db, run.id);
    // Unavailable evidence is different from a Worker that has made no calls.
    let unavailable = false;
    let thread: ReturnType<typeof storedMessages>;
    try {
      thread = storedMessages(db, run.id);
    } catch {
      unavailable = true;
    }
    const delivery = deliveryOf(run);
    const members = reportedMembers(team, steps);
    const live = run.state === 'running';
    const closed = run.state === 'cancelled' || delivery === 'saved' || delivery === 'undone';
    const approval = run.state === 'approval' && db.get<ProductApproval>('approval', run.id);
    const needsUserDecision =
      !closed &&
      ((approval &&
        approval.id === run.id &&
        approval.project === db.project &&
        approval.run === run.id &&
        approval.action === 'execute' &&
        approval.state === 'pending' &&
        approval.expires > db.now()) ||
        !!pendingBudget(db, run));
    const inspect = !closed && (delivery === 'uncertain' || buildReviewRequiresInspection(db, run));
    let events: Activity = [];
    if (thread?.calls.length) {
      try {
        events = workerActivity(db, thread, recentRuns++ < 5 || live);
      } catch {
        unavailable = true;
      }
    }
    const shared = members.length > 1 ? checkHistory(events.filter((e) => !e.file)) : undefined;
    // Report integration problems once, without assigning them to the
    // Worker whose files happened to be changed most recently.
    const sharedIssue =
      !closed && shared && (live || inspect || members.some((m) => !seen.has(m.workerId)))
        ? (shared.failed ?? shared.unknown ?? (!live ? shared.missing : undefined))
        : undefined;
    for (const m of members) {
      const activityEvents = events.filter(
        ({ file }) =>
          members.length === 1 ||
          (file &&
            m.files.includes(file) &&
            !members.some((peer) => peer !== m && peer.files.includes(file))),
      );
      const activity = activityEvents
        .filter((e) => e.recent)
        .slice(-6)
        .map((e) => e.activity);
      const mine = steps.filter((row) => row.workerId === m.workerId);
      const owner = mine.find((row) => row.role === 'worker');
      const state = owner?.state;
      const subagentRows = mine.filter((row) => row.role === 'subagent');
      // A terminal run cannot still have an active child. Keep the historical
      // step for audit, but do not make it look like work is still consuming a
      // slot after the parent has stopped.
      const activeSubagents = live ? subagentRows.filter((row) => row.state === 'running').length : 0;
      const interruptedSubagents = live
        ? subagentRows.filter((row) => row.state === 'interrupted').length
        : 0;
      const last = activityEvents.at(-1)?.activity;
      const { log, failed, unknown, missing, resolved } = checkHistory(activityEvents);
      const unconfirmed = live
        ? undefined
        : last && !last.returned
          ? last
          : missing
            ? { name: missing[1], ordinal: missing[0] }
            : undefined;
      const recovered = resolved && !failed && !unknown && !unconfirmed;
      const workerState =
        !live && (state === 'interrupted' || state === 'running') ? 'stopped' : (state ?? run.state);
      // A settled or superseded assignment is history. Preserve the facts,
      // without turning them into a new prompt or retry. An unresolved
      // delivery still needs inspection by its original key.
      const current = !closed && !seen.has(m.workerId);
      seen.add(m.workerId);
      const needsMainIntervention =
        inspect ||
        (current &&
          (unavailable ||
            !!failed ||
            !!unknown ||
            interruptedSubagents > 0 ||
            !!unconfirmed ||
            run.state === 'failed' ||
            state === 'failed' ||
            delivery === 'conflict' ||
            delivery === 'stopped'));
      const needsIntervention = needsUserDecision || needsMainIntervention;
      records.push({
        workerId: m.workerId,
        session: run.session,
        module: cleanText(m.module),
        run: run.id,
        state: run.state,
        ...(run.reason && { reason: run.reason }),
        ...(delivery && { delivery }),
        workerState,
        files: owner?.files.length ?? m.files.length,
        subagents: subagentRows.length,
        activeSubagents,
        ...(last && {
          lastTool: last.name,
          lastToolReturned: last.returned,
          ...(last.exit !== undefined && { lastExit: last.exit }),
        }),
        ...(failed && { lastFailedTool: failed[1], lastFailedOrdinal: failed[0] }),
        ...(unknown && { lastUnknownTool: unknown[1], lastUnknownOrdinal: unknown[0] }),
        ...(unconfirmed && {
          lastUnconfirmedTool: unconfirmed.name,
          lastUnconfirmedOrdinal: unconfirmed.ordinal,
        }),
        ...(needsUserDecision && { needsUserDecision: true }),
        ...(needsMainIntervention && { needsMainIntervention: true }),
        ...(recovered && { recovered: true }),
        ...(interruptedSubagents > 0 && { interruptedSubagents }),
        ...(needsIntervention && { needsIntervention: true }),
        // The underlying CP actor is shared. Do not attribute shared calls
        // or a project's entire test result to an individual module.
        ...(thread && { runCalls: thread.count ?? thread.calls.length }),
        ...(unavailable && { activityUnavailable: true }),
        ...(thread && !unavailable && { checkLog: log, activityLog: actionLog(activityEvents) }),
        ...(shared?.log.length && m === members[0] && { sharedLog: shared.log }),
        ...(sharedIssue && m === members[0] && { sharedIssue }),
        ...(activity.length && { activity }),
      });
    }
  }
  return records;
}
export type MainRecords = ReturnType<typeof mainRecords>;

// Cross-conversation lookup exposes execution facts, never another chat's
// text, draft, provider settings, commands or grants. Freeze it at approval.
export function superRecords(db: Journal, trust: number, runs: ProductRun[], current: string) {
  const sessions = new Map<string, boolean>();
  return runs.toReversed().flatMap((run) => {
    if (
      run.id === current ||
      run.project !== db.project ||
      db.get<{ trust: number }>('binding', run.id)?.trust !== trust ||
      db.get('recheck', run.id)
    )
      return [];
    if (!sessions.has(run.session)) {
      const c = db.get<Conversation>('conversation', run.session);
      sessions.set(
        run.session,
        !!c &&
          c.project === db.project &&
          c.state !== 'cleared' &&
          sessionFamily(db, c.id, trust) === 'super',
      );
    }
    if (!sessions.get(run.session)) return [];
    return [{ session: run.session, run: run.id, at: run.created, mode: run.mode, state: run.state }];
  });
}
export type SuperRecords = ReturnType<typeof superRecords>;

const queries = {
  list_super_sessions:
    'List Main conversations in the trusted project, newest first. Includes archived sources. Status only, no private messages.',
  get_super_records:
    'Page through the request states and Worker assignments of a Super session by full session id. Check Worker delivery before claiming a change was saved.',
  list_worker_sessions:
    'List Workers in this trusted project across Main chats, latest assignment per workerId. Use next as offset. Only delivery saved proves writeback.',
  get_worker_records:
    'Get assignments by full workerId, newest first. Activity is a sample. runCalls is run-wide. Use get_worker_activity for all personal calls or get_worker_checks for failures and shared checks.',
  get_worker_activity:
    'Read one Worker assignment’s own tools in execution order by full workerId and run. Pass next as offset. Ordinals are run-wide. Gaps may be shared or other Workers. A receipt alone does not prove success.',
  list_worker_attention:
    'List issues. scope shared is a run-level check, never a Worker failure. Investigate needsMainIntervention internally without replaying tools. Only needsUserDecision marks an approval or concurrency choice.',
  get_worker_checks:
    'Page through one assignment’s checks, newest first, using full workerId and run. Shared checks belong to the run, not that Worker. resolvedBy is the later matching successful ordinal. Missing, unavailable and null are not passes.',
};
// Never turn an arbitrary model-supplied tool name into a journal event.
const events: Record<keyof typeof queries, string> = {
  list_super_sessions: 'main.supers',
  get_super_records: 'main.requests',
  list_worker_sessions: 'main.sessions',
  get_worker_records: 'main.records',
  get_worker_activity: 'main.activity',
  list_worker_attention: 'main.attention',
  get_worker_checks: 'main.checks',
};
const queryEvents = new Set(Object.values(events));
export function isMainQueryEvent(kind: string) {
  return queryEvents.has(kind);
}
export function queryEvent(name: string) {
  requireThat(Object.hasOwn(events, name), 'DENIED');
  return events[name as keyof typeof events];
}
export const queryTools = Object.entries(queries).map(([name, description]) => {
  const assignment = name === 'get_worker_checks' || name === 'get_worker_activity';
  const detail = assignment || name === 'get_worker_records';
  const id = { type: 'string', minLength: 1, maxLength: 128 };
  const superDetail = name === 'get_super_records';
  return {
    name,
    description,
    parameters: JSON.stringify({
      type: 'object',
      additionalProperties: false,
      properties: {
        ...(superDetail && { session: id }),
        ...(detail && { workerId: id }),
        ...(assignment && { run: id }),
        offset: { type: 'integer', minimum: 0 },
      },
      required: superDetail ? ['session'] : assignment ? ['workerId', 'run'] : detail ? ['workerId'] : [],
    }),
  };
});

type QueryRequest = Parameters<import('@omnioperator/rt-gateway').ModelSource['stream']>[0];
type QueryCall = NonNullable<NonNullable<QueryRequest['messages'][number]['calls']>>[number];

/**
 * Keep query results visible when a Main turn reaches its context boundary.
 * Query pages are intentionally small, but a single Worker record can still
 * contain enough activity to overflow the remaining window. Preserve the
 * first page row and pagination facts, then state exactly what was omitted.
 */
function compactQueryContent(call: QueryCall, content: string, maxBytes = 8192) {
  try {
    const value = JSON.parse(content) as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      const rows = record['records'];
      if (Array.isArray(rows)) {
        const kept: unknown[] = [];
        for (const row of rows) {
          const candidate = { ...record, records: [...kept, row] };
          if (Buffer.byteLength(JSON.stringify(candidate)) > maxBytes) break;
          kept.push(row);
        }
        return JSON.stringify({
          ...record,
          records: kept,
          ...(kept.length < rows.length && {
            omitted: rows.length - kept.length,
            omissionReason: 'context_window',
          }),
        });
      }
    }
  } catch {
    // The query result is untrusted model input. Fall through to a bounded
    // diagnostic instead of attempting to repair arbitrary JSON.
  }
  return JSON.stringify({
    callId: call.id,
    query: call.name,
    omitted: true,
    omissionReason: 'context_window',
    message: 'The query result was too large for the selected Main context window.',
  });
}

/**
 * Add one completed Main query batch without silently discarding it when the
 * next prompt exceeds the selected window. Older complete query turns may be
 * removed only after their replacement has an explicit omission marker.
 */
export function fitQueryBatch(
  request: QueryRequest,
  assistant: QueryRequest['messages'][number],
  calls: readonly QueryCall[],
  contents: readonly string[],
  window: number,
) {
  requireThat(calls.length === contents.length, 'INVALID');
  const full = [
    ...request.messages,
    assistant,
    ...calls.map((call, index) => ({
      role: 'tool' as const,
      callId: call.id,
      content: contents[index] ?? '',
    })),
  ];
  const fits = (messages: QueryRequest['messages']) => {
    const parts = promptParts({ ...request, messages });
    return parts.system + parts.tools + parts.messages + parts.output <= window;
  };
  if (fits(full)) return { request: { ...request, messages: full }, omitted: false, fits: true };

  const compact = calls.map((call, index) => ({
    role: 'tool' as const,
    callId: call.id,
    content: compactQueryContent(call, contents[index] ?? ''),
  }));
  const messages = [...request.messages, assistant, ...compact];
  let currentStart = request.messages.length;
  // Previous query turns are always assistant-call/tool pairs. Remove them
  // oldest first, never the current assistant call or a user message.
  while (!fits(messages)) {
    let remove = -1;
    for (let i = 0; i + 1 < currentStart; i++) {
      const first = messages[i];
      const second = messages[i + 1];
      if (
        first?.role === 'assistant' &&
        first.calls?.length === 1 &&
        second?.role === 'tool' &&
        second.callId === first.calls[0]?.id
      ) {
        remove = i;
        break;
      }
    }
    if (remove < 0) break;
    messages.splice(remove, 2);
    currentStart -= 2;
  }
  if (fits(messages)) return { request: { ...request, messages }, omitted: true, fits: true };

  // A tiny marker gives the caller a deterministic, user-visible failure
  // reason if even the compact batch cannot fit beside the current question.
  const marker = JSON.stringify({ omitted: true, omissionReason: 'context_window' });
  const minimal = [
    ...request.messages,
    assistant,
    ...calls.map((call) => ({ role: 'tool' as const, callId: call.id, content: marker })),
  ];
  return { request: { ...request, messages: minimal }, omitted: true, fits: fits(minimal) };
}

// Read from the same snapshot as the approval, even if the Worker has
// advanced since then. Missing history must never trigger a live lookup.
function activityPage(rows: MainRecords, workerId: string, run: string, offset: number) {
  const log = rows.find((r) => r.run === run && r.workerId === workerId)?.activityLog;
  if (!log) return { available: false, records: [], total: null, next: null };
  const records = log.slice(offset, offset + 12).map(([ordinal, name, returned, exit]) => ({
    ordinal,
    name,
    returned,
    ...(exit !== undefined && { exit }),
  }));
  const end = offset + records.length;
  return { available: true, records, total: log.length, next: end < log.length ? end : null };
}

function checkPage(rows: MainRecords, workerId: string, run: string, offset: number) {
  const own = rows.find((r) => r.run === run && r.workerId === workerId)?.checkLog;
  // Old approvals did not capture check histories. Neither a later live
  // journal nor a different assignment may fill in the missing snapshot.
  if (!own) return { available: false, records: [], total: null, next: null };
  const shared = rows.find((r) => r.run === run && r.sharedLog)?.sharedLog ?? [];
  const total = own.length + shared.length;
  const records = [];
  let a = 0,
    b = 0;
  while (a + b < total && records.length < 10) {
    const personal = (own[a]?.[0] ?? 0) > (shared[b]?.[0] ?? 0);
    const entry = personal ? own[a++] : shared[b++];
    if (!entry || a + b <= offset) continue;
    const [ordinal, name, result, resolvedBy] = entry;
    records.push({
      ordinal,
      name,
      scope: personal ? 'worker' : 'shared',
      returned: result !== 'missing',
      ...(typeof result === 'string' ? { status: result } : { exit: result }),
      ...(resolvedBy && { resolvedBy }),
    });
  }
  return { available: true, records, total, next: a + b < total ? a + b : null };
}

export function queryRecords(records: MainRecords, name: string, raw: string, supers: SuperRecords = []) {
  const args = JSON.parse(raw);
  const activity = name === 'get_worker_activity';
  const assignment = activity || name === 'get_worker_checks';
  const detail = name === 'get_worker_records';
  const attention = name === 'list_worker_attention';
  const superDetail = name === 'get_super_records';
  const id = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 128;
  requireThat(
    Object.hasOwn(queries, name) &&
      args &&
      typeof args === 'object' &&
      !Array.isArray(args) &&
      Object.keys(args).every(
        (k) =>
          k === 'offset' ||
          (superDetail && k === 'session') ||
          ((detail || assignment) && k === 'workerId') ||
          (assignment && k === 'run'),
      ) &&
      (!superDetail || id(args.session)) &&
      (!(detail || assignment) || id(args.workerId)) &&
      (!assignment || id(args.run)),
    'DENIED',
  );
  const offset = Object.hasOwn(args, 'offset') ? args.offset : 0;
  requireThat(Number.isSafeInteger(offset) && offset >= 0, 'DENIED');
  if (superDetail || name === 'list_super_sessions') {
    const seen = new Set<string>();
    const all = supers.filter((row) => {
      if (superDetail) return row.session === args.session;
      if (seen.has(row.session)) return false;
      seen.add(row.session);
      return true;
    });
    const rows = all.slice(offset, offset + 6).map((row) => ({
      ...row,
      ...(superDetail && { workerIds: records.filter((r) => r.run === row.run).map((r) => r.workerId) }),
    }));
    return {
      records: rows,
      total: all.length,
      next: offset + rows.length < all.length ? offset + rows.length : null,
    };
  }
  if (assignment) return (activity ? activityPage : checkPage)(records, args.workerId, args.run, offset);
  const seen = new Set<string>();
  const rows = records.filter((row) => {
    if (attention) return row.needsIntervention || row.sharedIssue;
    if (detail) return row.workerId === args.workerId;
    if (seen.has(row.workerId)) return false;
    seen.add(row.workerId);
    return true;
  });
  const results = [];
  for (const {
    activityLog: _activity,
    checkLog: _log,
    sharedLog: _shared,
    sharedIssue,
    ...summary
  } of rows) {
    if (attention && sharedIssue) {
      const [ordinal, tool, result] = sharedIssue;
      results.push({
        scope: 'shared',
        run: summary.run,
        state: summary.state,
        ordinal,
        tool,
        ...(typeof result === 'string' ? { status: result } : { exit: result }),
        needsMainIntervention: true,
      });
      if (!summary.needsIntervention) continue;
    }
    results.push(summary);
  }
  const page = results.slice(offset, offset + 5).map((summary) => {
    if ('scope' in summary) return summary;
    if (detail) return summary;
    delete summary.activity;
    if (attention) return summary;
    for (const key of [
      'activityUnavailable',
      'lastTool',
      'lastToolReturned',
      'lastExit',
      'lastFailedTool',
      'lastFailedOrdinal',
      'lastUnknownTool',
      'lastUnknownOrdinal',
      'lastUnconfirmedTool',
      'lastUnconfirmedOrdinal',
      'needsIntervention',
      'needsMainIntervention',
      'needsUserDecision',
      'recovered',
      'activeSubagents',
      'interruptedSubagents',
    ] as const)
      delete summary[key];
    return summary;
  });
  return {
    records: page,
    total: results.length,
    next: offset + page.length < results.length ? offset + page.length : null,
  };
}

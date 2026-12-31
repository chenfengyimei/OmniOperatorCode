import type { Conversation, ProductApproval, ProductRun } from '@omnioperator/pd-contracts';
import { cleanText, requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { batchHandoff } from './batch-handoff.js';
import { buildReviewRequiresInspection } from './build-recovery.js';
import { pendingBudget } from './dispatch-budget.js';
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
  const visible = new Set<string>();
  let recentRuns = 0;
  for (const run of runs.toReversed()) {
    if (
      run.project !== db.project ||
      run.mode !== 'build' ||
      (run.session !== session &&
        (!['open', 'archived'].includes(db.get<Conversation>('conversation', run.session)?.state ?? '') ||
          !!db.get('worker-source', run.session) ||
          db.get<{ direct?: boolean }>('binding', run.id)?.direct)) ||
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
    // Newest first. Never disclose a successor that is outside this snapshot.
    const handoff = batchHandoff(db, run, trust, () => delivery === 'saved');
    visible.add(run.id);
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
      const continuedIn = handoff?.get(m.workerId);
      records.push({
        workerId: m.workerId,
        session: run.session,
        module: cleanText(m.module),
        run: run.id,
        state: run.state,
        ...(run.reason && { reason: run.reason }),
        ...(delivery && { delivery }),
        workerState,
        ...(continuedIn && visible.has(continuedIn) && { continuedIn }),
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

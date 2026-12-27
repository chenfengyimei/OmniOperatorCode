import type { ProductApproval, ProductRun } from '@omnioperator/pd-contracts';
import { cleanText, requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { buildReviewRequiresInspection } from './build-recovery.js';
import { pendingBudget } from './dispatch-budget.js';
import { readSteps, reportedMembers } from './team-records.js';
import { roster } from './worker-directory.js';
import { storedMessages } from './worker-pages.js';
import { recentActivity } from './worker-steps.js';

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
      run.session !== session ||
      run.mode !== 'build' ||
      db.get<{ trust: number }>('binding', run.id)?.trust !== trust ||
      db.get('recheck', run.id)
    )
      continue;
    const team = roster(db, trust, run.id);
    if (!team) continue;
    requireThat(team.session === session, 'DENIED');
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
    let events: ReturnType<typeof recentActivity> = [];
    if (thread?.calls.length && recentRuns++ < 5) {
      try {
        events = recentActivity(db, thread);
      } catch {
        unavailable = true;
      }
    }
    for (const m of members) {
      const activityEvents = events.filter(
        ({ file }) =>
          members.length === 1 ||
          (file &&
            m.files.includes(file) &&
            !members.some((peer) => peer !== m && peer.files.includes(file))),
      );
      const activity = activityEvents.slice(-6).map(({ activity }) => activity);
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
      const last = activity.at(-1);
      // Inspect the complete bounded sample, even when the most recent
      // display entries are unrelated reads. Keep failed and inconclusive
      // results separate. Only a matching zero exit can retire either.
      const failures = new Map<string, (typeof activity)[number]>();
      const unknowns = new Map<string, (typeof activity)[number]>();
      let resolved = false;
      for (const { activity: item, key } of activityEvents) {
        if (!item.returned || item.exit === undefined) continue;
        const identity = key ?? 'unmatched:' + item.ordinal;
        if (item.exit === 0) {
          if (failures.delete(identity)) resolved = true;
          unknowns.delete(identity);
        } else {
          const map = item.exit === null ? unknowns : failures;
          map.delete(identity);
          map.set(identity, item);
        }
      }
      const failed = [...failures.values()].at(-1);
      const unknown = [...unknowns.values()].at(-1);
      const unconfirmed = !live && last && !last.returned ? last : undefined;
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
        ...(failed && { lastFailedTool: failed.name, lastFailedOrdinal: failed.ordinal }),
        ...(unknown && { lastUnknownTool: unknown.name, lastUnknownOrdinal: unknown.ordinal }),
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
        ...(activity.length && { activity }),
      });
    }
  }
  return records;
}
export type MainRecords = ReturnType<typeof mainRecords>;

export const queryTools = ['list_worker_sessions', 'get_worker_records'].map((name, index) => ({
  name,
  description: index
    ? 'Get records by full workerId in this Main chat, newest first. Optional activity samples recent Worker tools. returned indicates a receipt. Only a matching command or unit exit 0 clears a sampled failure. Missing or unavailable activity cannot establish success. needsMainIntervention means investigate, never replay. Only needsUserDecision marks a pending approval or concurrency offer. runCalls counts whole-run attempts.'
    : 'List Worker sessions for this Main chat, latest assignment per workerId. Use next as offset. Worker completion alone does not establish delivery.',
  parameters: JSON.stringify({
    type: 'object',
    additionalProperties: false,
    properties: {
      ...(index && { workerId: { type: 'string', minLength: 1, maxLength: 128 } }),
      offset: { type: 'integer', minimum: 0 },
    },
    required: index ? ['workerId'] : [],
  }),
}));

export function queryRecords(records: MainRecords, name: string, raw: string) {
  const args = JSON.parse(raw);
  const detail = name === 'get_worker_records';
  requireThat(
    (detail || name === 'list_worker_sessions') &&
      args &&
      typeof args === 'object' &&
      !Array.isArray(args) &&
      Object.keys(args).every((k) => k === 'offset' || (detail && k === 'workerId')) &&
      (!detail ||
        (typeof args.workerId === 'string' && args.workerId.length > 0 && args.workerId.length <= 128)),
    'DENIED',
  );
  const offset = Object.hasOwn(args, 'offset') ? args.offset : 0;
  requireThat(Number.isSafeInteger(offset) && offset >= 0, 'DENIED');
  const seen = new Set<string>();
  const rows = records.filter((row) => {
    if (detail) return row.workerId === args.workerId;
    if (seen.has(row.workerId)) return false;
    seen.add(row.workerId);
    return true;
  });
  const page = rows.slice(offset, offset + 5).map((row) => {
    if (detail) return row;
    const summary = { ...row };
    for (const key of [
      'activity',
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
    total: rows.length,
    next: offset + page.length < rows.length ? offset + page.length : null,
  };
}

import type { ProductRun } from '@omnioperator/pd-contracts';
import { cleanText, requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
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
    const thread = storedMessages(db, run.id);
    const delivery = deliveryOf(run);
    const members = reportedMembers(team, steps);
    let events: ReturnType<typeof recentActivity> = [];
    if (thread && recentRuns++ < 5) {
      try {
        events = recentActivity(db, thread);
      } catch {
        // Unavailable or inconsistent detail pages cannot establish a return.
        // Leave the assignment visible without asserting any tool outcomes.
      }
    }
    for (const m of members) {
      const activity = events
        .flatMap(({ file, activity }) =>
          members.length === 1 ||
          (file && m.files.includes(file) && !members.some((peer) => peer !== m && peer.files.includes(file)))
            ? [activity]
            : [],
        )
        .slice(-6);
      const mine = steps.filter((row) => row.workerId === m.workerId);
      const owner = mine.find((row) => row.role === 'worker');
      const state = owner?.state;
      const live = run.state === 'running';
      const subagentRows = mine.filter((row) => row.role === 'subagent');
      const activeSubagents = subagentRows.filter((row) => row.state === 'running').length;
      const interruptedSubagents = subagentRows.filter((row) => row.state === 'interrupted').length;
      const last = activity.at(-1);
      // A missing detail is an unknown receipt, not a failed tool. It is
      // normal while a Worker is still running and must never be reported as
      // a failed command. A non-zero exit is the only tool-level failure that
      // this read-only projection can establish.
      const failed = activity.findLast(
        (item) => item.returned && item.exit !== undefined && item.exit !== null && item.exit !== 0,
      );
      const unconfirmed = !live && last && !last.returned ? last : undefined;
      const workerState =
        !live && (state === 'interrupted' || state === 'running') ? 'stopped' : (state ?? run.state);
      const needsIntervention =
        ['review', 'failed', 'waiting-review'].includes(run.state) ||
        ['failed', 'interrupted', 'stopped'].includes(workerState) ||
        !!failed ||
        !!unconfirmed ||
        interruptedSubagents > 0;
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
        ...(unconfirmed && {
          lastUnconfirmedTool: unconfirmed.name,
          lastUnconfirmedOrdinal: unconfirmed.ordinal,
        }),
        ...(interruptedSubagents > 0 && { interruptedSubagents }),
        ...(needsIntervention && { needsIntervention: true }),
        // The underlying CP actor is shared. Do not attribute shared calls
        // or a project's entire test result to an individual module.
        ...(thread && { runCalls: thread.count ?? thread.calls.length }),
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
    ? 'Get records by full workerId in this Main chat, newest first. Optional activity samples recent Worker tools. returned indicates a receipt. A nonzero exit establishes a failed command. Missing receipts remain unconfirmed. runCalls counts whole-run attempts. needsIntervention marks a failed, interrupted, unconfirmed or review state.'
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
      'lastTool',
      'lastToolReturned',
      'lastExit',
      'lastFailedTool',
      'lastFailedOrdinal',
      'lastUnconfirmedTool',
      'lastUnconfirmedOrdinal',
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

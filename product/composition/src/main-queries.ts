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
      records.push({
        workerId: m.workerId,
        module: cleanText(m.module),
        run: run.id,
        state: run.state,
        ...(run.reason && { reason: run.reason }),
        ...(delivery && { delivery }),
        workerState:
          !live && (state === 'interrupted' || state === 'running') ? 'stopped' : (state ?? run.state),
        files: owner?.files.length ?? m.files.length,
        subagents: mine.filter((row) => row.role === 'subagent').length,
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
    ? 'Get records by full workerId in this Main chat, newest first. Optional activity samples recent Worker tools. returned indicates a receipt. Exit is for that command or unit suite. runCalls counts whole-run attempts.'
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
    const { activity: _, ...summary } = row;
    return summary;
  });
  return {
    records: page,
    total: rows.length,
    next: offset + page.length < rows.length ? offset + page.length : null,
  };
}

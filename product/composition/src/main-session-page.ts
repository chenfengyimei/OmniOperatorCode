import { requireThat } from '@omnioperator/product-core';
import type { MainRecords, SuperRecords } from './main-records.js';
import { type FitsPage, largest } from './query-page.js';

// Keep all proof fields of each returned row. When a whole page no longer
// fits, resume from the first unseen record, including shared check rows.
function fitRows(
  rows: readonly unknown[],
  offset: number,
  total: number,
  fits: FitsPage | undefined,
  available = false,
) {
  const render = (count: number) => ({
    ...(available && { available: true }),
    records: rows.slice(0, count),
    total,
    next: offset + count < total ? offset + count : null,
  });
  // If even one record cannot fit, let the tool-free answer mark omissions.
  return (fits && rows.length ? largest(rows.length, render, fits) : undefined) ?? render(rows.length);
}

// Read from the same snapshot as the approval, even if the Worker has
// advanced since then. Missing history must never trigger a live lookup.
function activityPage(rows: MainRecords, workerId: string, run: string, offset: number, fits?: FitsPage) {
  const log = rows.find((r) => r.run === run && r.workerId === workerId)?.activityLog;
  if (!log) return { available: false, records: [], total: null, next: null };
  const records = log.slice(offset, offset + 12).map(([ordinal, name, returned, exit]) => ({
    ordinal,
    name,
    returned,
    ...(exit !== undefined && { exit }),
  }));
  return fitRows(records, offset, log.length, fits, true);
}

function checkPage(rows: MainRecords, workerId: string, run: string, offset: number, fits?: FitsPage) {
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
  return fitRows(records, offset, total, fits, true);
}

export function sessionPage(
  records: MainRecords,
  supers: SuperRecords,
  name: string,
  args: Record<string, unknown>,
  fits?: FitsPage,
) {
  const activity = name === 'get_worker_activity';
  const assignment = activity || name === 'get_worker_checks';
  const detail = name === 'get_worker_records';
  const superDetail = name === 'get_super_records';
  const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128;
  requireThat(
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
      (!superDetail || id(args['session'])) &&
      (!detail || id(args['workerId'])),
    'DENIED',
  );
  const offset = Object.hasOwn(args, 'offset') ? args['offset'] : 0;
  requireThat(typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0, 'DENIED');
  const attention = name === 'list_worker_attention';
  if (superDetail || name === 'list_super_sessions') {
    const seen = new Set<string>();
    const all = supers.filter((row) => {
      if (superDetail) return row.session === args['session'];
      if (seen.has(row.session)) return false;
      seen.add(row.session);
      return true;
    });
    // Index the approved links once, even when probing several page sizes.
    const workers = new Map<string, string[]>();
    if (superDetail) {
      for (const { run, workerId } of records) {
        const ids = workers.get(run);
        if (ids) ids.push(workerId);
        else workers.set(run, [workerId]);
      }
    }
    const length = Math.max(0, all.length - offset);
    const render = (count: number) => ({
      records: all.slice(offset, offset + count).map((row) => ({
        ...row,
        ...(superDetail && { workerIds: workers.get(row.run) ?? [] }),
      })),
      total: all.length,
      next: count < length ? offset + count : null,
    });
    const initial = Math.min(length, 6);
    return (fits && length ? largest(length, render, fits, initial) : undefined) ?? render(initial);
  }
  if (assignment) {
    const { workerId, run } = args;
    requireThat(id(workerId) && id(run), 'DENIED');
    return (activity ? activityPage : checkPage)(records, workerId, run, offset, fits);
  }
  const seen = new Set<string>();
  const rows = records.filter((row) => {
    if (attention) return row.needsIntervention || row.sharedIssue;
    if (detail) return row.workerId === args['workerId'];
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
  return fitRows(page, offset, results.length, fits);
}

import type { OverviewPage, SessionDirectory } from '@omnioperator/wb-contracts';
import { projectActivityStatus, type ActivityStatus } from '@omnioperator/workbench-client';
import type { Conversation } from './channel.js';
import type { WorkerRow } from './session-directory.js';

export type SessionFilter = 'all' | 'attention' | 'running';
type Recent = Pick<OverviewPage['items'][number], 'state' | 'session'> &
  Partial<Pick<OverviewPage['items'][number], 'run' | 'created' | 'updated'>>;

// Only the linked conversation can have a decision for this Worker. Its
// assignment source and presentation group may both belong to other chats.
export function sessionActivity(
  rows: SessionDirectory | undefined,
  fallback: Conversation[],
  recent: Recent[],
  signals: ReadonlyMap<string, string>,
  older: boolean,
  selected: SessionFilter,
) {
  const filter = older || !rows ? 'all' : selected;
  const list = rows ? rows.sessions.filter((row) => row.state === (older ? 'archived' : 'open')) : fallback;
  const byId = new Map(rows?.sessions.map((row) => [row.id, row]));
  // WB 1.40 and below have no per-row activity. Never borrow Main's state.
  const active = new Set(recent.filter((item) => item.state === 'running').map((item) => item.session));
  const recentBySession = new Map<string, Recent>();
  const recentByRun = new Map<string, Recent>();
  for (const item of recent) {
    const previous = recentBySession.get(item.session);
    const newer =
      !previous || (item.updated ?? item.created ?? 0) >= (previous.updated ?? previous.created ?? 0);
    if (newer) recentBySession.set(item.session, item);
    if (item.run) recentByRun.set(item.run, item);
  }
  const workerSignal = (w: WorkerRow) => (w.linked ? signals.get(w.linked) : undefined);
  const workerRunning = (w: WorkerRow) => w.running ?? (!!w.linked && active.has(w.linked));
  const workerStatus = (w: WorkerRow): ActivityStatus =>
    projectActivityStatus({
      source: 'worker',
      // A roster row with a Worker identity represents one member of a
      // multi-worker run. The run state cannot be borrowed for that member,
      // because the parent may still be running after this Worker returned.
      // Directory activity already carries the member-level running bit.
      state: w.workerId
        ? undefined
        : (recentByRun.get(w.run)?.state ?? (w.linked ? recentBySession.get(w.linked)?.state : undefined)),
      running: workerRunning(w),
      signal: workerSignal(w),
    });
  const status = new Map<string, ActivityStatus>();
  for (const row of list) {
    const item = recentBySession.get(row.id);
    status.set(
      row.id,
      projectActivityStatus({
        source: 'family' in row && row.family === 'super' ? 'main' : 'worker',
        state: item?.state,
        running: byId.get(row.id)?.running ?? active.has(row.id),
        signal: signals.get(row.id),
        archived: row.state === 'archived',
      }),
    );
  }
  const attention = new Set(signals.keys());
  const running = new Set<string>();
  for (const row of list) {
    if (byId.get(row.id)?.running ?? active.has(row.id)) running.add(row.id);
  }
  const group = new Map<string | null, WorkerRow[]>();
  const counts = { all: list.length, running: 0, attention: 0 };
  const workerStatuses = new Map<string, ActivityStatus>();
  for (const worker of rows?.workers ?? []) {
    if (older || worker.recycled) continue;
    const executing = workerRunning(worker);
    const decision = workerSignal(worker);
    const workerActivity = workerStatus(worker);
    workerStatuses.set(worker.id, workerActivity);
    if (worker.group) {
      if (executing) running.add(worker.group);
      if (decision) attention.add(worker.group);
      // Roll up a child's state for display only. The parent run remains the
      // authority and is never changed by this projection.
      const parent = status.get(worker.group);
      if (parent && workerActivity.state === 'needs-user')
        status.set(worker.group, { ...workerActivity, source: parent.source });
      else if (
        parent &&
        !['needs-user', 'failed'].includes(parent.state) &&
        workerActivity.state === 'failed'
      )
        status.set(worker.group, { ...workerActivity, source: parent.source });
      else if (
        parent &&
        !['needs-user', 'failed'].includes(parent.state) &&
        workerActivity.state === 'working'
      )
        status.set(worker.group, { ...workerActivity, source: parent.source });
    } else {
      counts.all++;
      if (executing) counts.running++;
      if (decision) counts.attention++;
    }
    if ((filter === 'running' && !executing) || (filter === 'attention' && !decision)) continue;
    const children = group.get(worker.group) ?? [];
    children.push(worker);
    group.set(worker.group, children);
  }
  const visibleList = list.filter(({ id }) => {
    if (attention.has(id)) counts.attention++;
    if (running.has(id)) counts.running++;
    return filter === 'all' || (filter === 'attention' ? attention : running).has(id);
  });
  return {
    group,
    counts,
    visibleList,
    byId,
    running,
    attention,
    workerSignal,
    workerRunning,
    status,
    workerStatus: workerStatuses,
  };
}

import type { OverviewPage, SessionDirectory } from '@omnioperator/wb-contracts';
import type { Conversation } from './channel.js';
import type { WorkerRow } from './session-directory.js';

export type SessionFilter = 'all' | 'attention' | 'running';

// Only the linked conversation can have a decision for this Worker. Its
// assignment source and presentation group may both belong to other chats.
export function sessionActivity(
  rows: SessionDirectory | undefined,
  fallback: Conversation[],
  recent: Pick<OverviewPage['items'][number], 'state' | 'session'>[],
  signals: ReadonlyMap<string, string>,
  older: boolean,
  selected: SessionFilter,
) {
  const filter = older || !rows ? 'all' : selected;
  const list = rows ? rows.sessions.filter((row) => row.state === (older ? 'archived' : 'open')) : fallback;
  const byId = new Map(rows?.sessions.map((row) => [row.id, row]));
  // WB 1.40 and below have no per-row activity. Never borrow Main's state.
  const active = new Set(recent.filter((item) => item.state === 'running').map((item) => item.session));
  const workerSignal = (w: WorkerRow) => (w.linked ? signals.get(w.linked) : undefined);
  const workerRunning = (w: WorkerRow) => w.running ?? (!!w.linked && active.has(w.linked));
  const attention = new Set(signals.keys());
  const running = new Set<string>();
  for (const row of list) {
    if (byId.get(row.id)?.running ?? active.has(row.id)) running.add(row.id);
  }
  const group = new Map<string | null, WorkerRow[]>();
  const counts = { all: list.length, running: 0, attention: 0 };
  for (const worker of rows?.workers ?? []) {
    if (older || worker.recycled) continue;
    const executing = workerRunning(worker);
    const decision = workerSignal(worker);
    if (worker.group) {
      if (executing) running.add(worker.group);
      if (decision) attention.add(worker.group);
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
  return { group, counts, visibleList, byId, running, attention, workerSignal, workerRunning };
}

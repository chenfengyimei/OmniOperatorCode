import type { ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import type { ExternalHistory, WebCommand } from '@omnioperator/wb-contracts';

type Row = ExternalHistory['items'][number];
type Actions = NonNullable<Row['actions']>;
export type ExternalTaskCommand = Extract<WebCommand, { action: 'externalTask' }>;
export type ExternalTaskRecord = Omit<ExternalTaskCommand, 'key' | 'action'> & {
  id: string;
  source: string;
  trust: number;
  requestedAt: number;
};

type Window = { event: string; ids: string[] };
const windowKind = (trust: number) => 'external-task-window:' + trust;
const latestKey = (
  trust: number,
  task: Pick<ExternalTaskRecord, 'event' | 'session' | 'worker' | 'operation'>,
) => digest([trust, task.event, task.session, task.worker, task.operation]);

export function saveTask(db: Journal, task: ExternalTaskRecord) {
  const { event, trust, id } = task;
  const kind = windowKind(trust);
  const ids = db.get<Window>(kind, event)?.ids ?? [];
  // WB projects the most recent 256. Older tasks retain their full run,
  // receipt and event link, including an unresolved task outside this window.
  db.put('external-task', id, task);
  db.put(kind, event, { event, ids: [...ids.slice(-255), id] } satisfies Window);
  db.put('external-task-latest', latestKey(trust, task), id);
}

function taskRun(db: Journal, trust: number, event: string, id: string) {
  const task = db.need<ExternalTaskRecord>('external-task', id);
  const run = db.need<ProductRun>('run', id);
  requireThat(
    task.id === id &&
      task.trust === trust &&
      task.event === event &&
      run.id === id &&
      run.project === db.project &&
      run.session === task.session &&
      run.mode === 'build' &&
      db.need<{ trust: number }>('binding', id).trust === trust,
    'DENIED',
  );
  return { task, run };
}

export function latestTask(
  db: Journal,
  trust: number,
  command: Pick<ExternalTaskRecord, 'event' | 'session' | 'worker' | 'operation'>,
) {
  const key = latestKey(trust, command);
  const id = db.get<string>('external-task-latest', key);
  if (!id) return;
  const { task, run } = taskRun(db, trust, command.event, id);
  requireThat(latestKey(trust, task) === key, 'DENIED');
  return run;
}

function actionsFor(
  db: Journal,
  trust: number,
  window: Window,
  worker?: { session: string; sources: string[] },
) {
  const actions: Actions = [];
  for (const id of window.ids) {
    const { task, run } = taskRun(db, trust, window.event, id);
    if (worker && (task.session !== worker.session || !worker.sources.includes(task.source))) continue;
    const { session, operation, requestedAt } = task;
    actions.push({
      id,
      session,
      operation,
      requestedAt,
      ...(task.worker && { worker: task.worker }),
      state: run.state,
    });
  }
  return actions;
}

export function withEventTasks(db: Journal, trust: number, row: Row): Row {
  const window = db.get<Window>(windowKind(trust), row.id);
  if (!window) return row;
  requireThat(window.event === row.id, 'DENIED');
  return { ...row, actions: actionsFor(db, trust, window) };
}

// Freeze statuses for older pages at approval time. Never consult a live
// run while using an old approval. Recent rows are already in the snapshot.
export function approvedTasks(
  db: Journal,
  trust: number,
  recent: Row[],
  worker?: { session: string; sources: string[] },
) {
  const results: Record<string, Actions> = Object.create(null);
  const seen = new Set(recent.map((row) => row.id));
  for (const window of db.list<Window>(windowKind(trust))) {
    if (seen.has(window.event)) continue;
    const actions = actionsFor(db, trust, window, worker);
    if (actions.length) results[window.event] = actions;
  }
  return results;
}

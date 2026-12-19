import type { Journal } from '@omnioperator/product-store';

// Record observations in the same transaction as the existing projections.
// A guest snapshot proves what was observed on return, not when the guest started.
export function observeTask(db: Journal, task: { run: string; id: string; state: string }) {
  const prior = db.get<{ run: string; state: string }>('task-view', task.id);
  db.put('task-view', task.id, task);
  if (prior?.run !== task.run || prior.state !== task.state)
    db.event({ kind: 'task.' + task.state, subject: task.id, run: task.run, revision: db.generation });
}
export function observeWorker(db: Journal, w: { run: string; id: string; taskId: string; state: string }) {
  const prior = db.get<{ run: string; state: string }>('worker-view', w.id);
  db.put('worker-view', w.id, w);
  if (prior?.run !== w.run || prior.state !== w.state)
    db.event({
      kind: (prior?.run === w.run ? 'attempt.' : 'assignment.') + w.state,
      subject: w.taskId,
      run: w.run,
      revision: db.generation,
    });
}

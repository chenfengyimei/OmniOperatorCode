import type { Relationship } from '@omnioperator/ar-contracts';
import type { Goal, Notice, Plan, Task, Artifact } from '@omnioperator/ow-contracts';
import type { Store } from '@omnioperator/project-store';

export type Outbox =
  | { id: string; state: 'queued' }
  | { id: string; state: 'sending'; ttl: number; until?: number; scope?: string }
  | { id: string; state: 'sent'; message: string; until?: number; scope?: string };

export function invalidNotice(db: Store, n: Notice, rev: number) {
  const now = db.now();
  const r = db.need<Relationship>('ar.relation', n.relationship);
  const box = db.get<Outbox>('outbox', n.id);
  if (
    n.state === 'revoked' ||
    n.state === 'consumed' ||
    n.until <= now ||
    (box && box.state !== 'queued' && box.until !== undefined && box.until <= now) ||
    r.projectId !== db.projectId ||
    r.revision !== rev ||
    r.state !== 'active' ||
    r.from > now ||
    r.until <= now
  )
    return 'REVOKED';
  if (
    !(
      (r.source === n.from && r.target === n.to) ||
      (r.direction === 'both' && r.target === n.from && r.source === n.to)
    )
  )
    return 'SCOPE';
  const t = db.need<Task>('task', n.taskId);
  const g = db.need<Goal>('goal', t.goalId);
  if (
    t.workstream !== n.to ||
    t.goalRevision !== g.revision ||
    t.planId !== db.get<Pick<Plan, 'id'>>('plan', t.goalId)?.id ||
    ['cancelled', 'cancelling', 'failed'].includes(t.state) ||
    ['cancelled', 'failed'].includes(g.state) ||
    g.deadline <= now
  )
    return 'STALE';
  for (const ref of n.references) {
    const a = db.need<Artifact>('artifact', ref);
    if (
      a.state !== 'published' ||
      a.projectId !== db.projectId ||
      !a.visibility.includes(n.from) ||
      !a.visibility.includes(n.to)
    )
      return 'DENIED';
  }
  return;
}
export function pendingNotice(db: Store, n: Notice) {
  return (
    (n.state === 'queued' || n.state === 'delivered') &&
    !invalidNotice(db, n, db.need<number>('notice-rev', n.id))
  );
}

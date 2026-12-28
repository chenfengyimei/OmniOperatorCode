import type { Relationship, Dependency, ContractVersion } from '@omnioperator/ar-contracts';
import type { Task } from '@omnioperator/ow-contracts';
import type { Store } from '@omnioperator/project-store';
import type { bindArcs } from '@omnioperator/arcs-sdk';

function active(r: Relationship, now: number) {
  return r.state === 'active' && r.from <= now && now < r.until;
}

export function contractEdges(db: Store, t: Task, reasons: string[]) {
  if (!t.contracts.length) return [];
  const now = db.now();
  const relevant = db
    .list<Relationship>('ar.relation')
    .filter(
      (r) =>
        (r.source === t.workstream || r.target === t.workstream) &&
        r.contracts.some((id) => t.contracts.includes(id)),
    );
  const current = relevant.filter((r) => active(r, now));
  for (const r of relevant) {
    if (active(r, now) || ['proposed', 'negotiating', 'rejected'].includes(r.state)) continue;
    if (
      r.state === 'closed' &&
      current.some(
        (other) =>
          other.source === r.source &&
          other.target === r.target &&
          other.scope === r.scope &&
          other.direction === r.direction &&
          other.policy === r.policy &&
          r.types.every((type) => other.types.includes(type)) &&
          r.contracts.every((id) => !t.contracts.includes(id) || other.contracts.includes(id)) &&
          r.obligations.every((obligation) => other.obligations.includes(obligation)),
      )
    )
      continue;
    reasons.push('relationship');
  }
  return current.map((r) => r.id);
}

export function dependencyEdges(
  arcs: ReturnType<typeof bindArcs>,
  t: Task,
  published: ReadonlyMap<string, ContractVersion>,
  reasons: string[],
) {
  const edges = arcs.getDependencies(t.workstream);
  if (
    edges.some((d) => !d.ready || (published.has(d.object) && published.get(d.object)?.version !== d.version))
  )
    reasons.push('dependency');
  return edges.map((d) => d.relationship);
}

export function activeWaits(db: Store) {
  const now = db.now();
  return db
    .list<Dependency>('ar.dep')
    .filter((d) => active(db.need<Relationship>('ar.relation', d.relationship), now));
}

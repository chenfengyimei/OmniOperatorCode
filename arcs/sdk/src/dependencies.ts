import type { Dependency, Relationship } from '@omnioperator/ar-contracts';
import type { Store } from '@omnioperator/project-store';
import { graph, assert, ready } from '@omnioperator/arcs-core';

type Relation = (id: string) => Relationship;
type Active = (r: Relationship) => boolean;

export function checkWaits(db: Store, rel: Relation, active: Active, id: string) {
  const dependency = db.get<Dependency>('ar.dep', id);
  if (!dependency || ready(dependency) || dependency.mode === 'alternative') return;
  const waits = new Map<string, string[]>();
  for (const row of db.list<Dependency>('ar.dep')) {
    if (ready(row) || row.mode === 'alternative' || !active(rel(row.relationship))) continue;
    const group = waits.get(row.consumer) ?? [];
    group.push(row.provider);
    waits.set(row.consumer, group);
  }
  const back = graph([dependency.provider], (n) => waits.get(n) ?? [], 64, 4096);
  assert(back.complete && !back.subjects.includes(dependency.consumer), 'DEADLOCK');
}

export function selectDependencies(
  rows: Dependency[],
  rel: Relation,
  active: Active,
  final: boolean,
  published: (object: string) => string | undefined,
) {
  const edges = rows.map((d) => {
    const r = rel(d.relationship);
    return { d, r, live: active(r) };
  });
  // An inactive dependency stays blocking until a matching, reviewed
  // replacement is bound. History and pinned assignments keep the old edge.
  return edges
    .filter(
      ({ d, r }) =>
        r.state !== 'closed' ||
        !edges.some(
          ({ d: x, r: other, live }) =>
            live &&
            other.scope === r.scope &&
            other.policy === r.policy &&
            other.direction === r.direction &&
            r.types.every((type) => other.types.includes(type)) &&
            r.obligations.every((item) => other.obligations.includes(item)) &&
            x.provider === d.provider &&
            x.object === d.object &&
            (x.version === d.version ||
              (r.contracts.includes(d.object) && x.version === published(d.object))) &&
            x.mode === d.mode &&
            x.required === d.required &&
            x.alternatives.length === d.alternatives.length &&
            x.alternatives.every((p) => d.alternatives.includes(p)) &&
            r.contracts.every((c) => other.contracts.includes(c)),
        ),
    )
    .map(({ d, r, live }) => ({
      ...d,
      ready:
        live &&
        (ready(d, final) ||
          (d.mode === 'alternative' &&
            edges.some(
              ({ d: x, r: other, live: available }) =>
                available &&
                other.scope === r.scope &&
                other.policy === r.policy &&
                (!r.contracts.includes(d.object) || other.contracts.includes(d.object)) &&
                x.object === d.object &&
                x.version === d.version &&
                d.alternatives.includes(x.provider) &&
                ready({ ...d, readiness: x.readiness }, final),
            ))),
    }));
}

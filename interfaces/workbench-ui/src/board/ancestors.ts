const limit = 512;

// Queue entries are never shared between runs. Only declared 'requires'
// edges contribute to a path. An absent record cannot establish readiness.
export function ancestors<T extends { id: string; run: string; dependencies: { requires: string[] } | null }>(
  items: T[],
  origin: { run: string; id: string },
) {
  const rows = new Map(items.filter((t) => t.run === origin.run).map((t) => [t.id, t]));
  const nodes: { id: string; distance: number; row: T | undefined }[] = [];
  const trail = new Map<string, string>();
  const pending = [{ id: origin.id, distance: 0 }];
  const seen = new Set([origin.id]);
  let incomplete = false;
  for (const step of pending) {
    const row = rows.get(step.id);
    nodes.push({ ...step, row });
    if (!row?.dependencies) {
      incomplete = true;
      continue;
    }
    for (const id of row.dependencies.requires) {
      if (seen.has(id)) continue;
      if (seen.size >= limit) {
        incomplete = true;
        break;
      }
      seen.add(id);
      trail.set(id, row.id);
      pending.push({ id, distance: step.distance + 1 });
    }
  }
  // Detect cycles separately from converging paths. A diamond is valid.
  const parents = new Map<string, string[]>();
  const count = new Map<string, number>();
  for (const { id, row } of nodes) {
    const deps = new Set(row?.dependencies?.requires.filter((d) => seen.has(d)));
    count.set(id, deps.size);
    for (const child of deps) {
      const edges = parents.get(child) ?? [];
      edges.push(id);
      parents.set(child, edges);
    }
  }
  const free = nodes.filter((n) => !count.get(n.id)).map((n) => n.id);
  for (const id of free) {
    for (const next of parents.get(id) ?? []) {
      const remains = (count.get(next) ?? 0) - 1;
      count.set(next, remains);
      if (!remains) free.push(next);
    }
  }
  return { nodes, incomplete, cycle: free.length !== nodes.length, trail };
}

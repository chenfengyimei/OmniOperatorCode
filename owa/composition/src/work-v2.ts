import { cycle, ensure } from '@omnioperator/owa-core';

// Targets are opaque to OWA. A module is a partition of an already approved
// scope. Neither a dependency nor a message grants access to another target.
type Assignment = { workerId: string; files: string[]; requires: string[] };
export function modulePlan<T extends Assignment>(targets: string[], assignments: T[]): T[] {
  const remaining = new Set(targets);
  const graph = new Map(assignments.map((a) => [a.workerId, a.requires]));
  ensure(targets.length && remaining.size === targets.length && graph.size === assignments.length, 'SCOPE');
  for (const assignment of assignments) {
    const { workerId, files, requires } = assignment;
    ensure(workerId.trim() && files.length && files.every((f) => f.trim() && remaining.delete(f)), 'SCOPE');
    ensure(new Set(requires).size === requires.length && requires.every((id) => graph.has(id)), 'REFERENCE');
  }
  ensure(!remaining.size && !cycle(graph), 'SCOPE');
  const pending = new Map(assignments.map((a) => [a.workerId, a]));
  const result: T[] = [];
  while (pending.size) {
    for (const item of pending.values()) {
      if (item.requires.some((id) => pending.has(id))) continue;
      pending.delete(item.workerId);
      result.push(item);
    }
  }
  return result;
}

export function routeInterface(plan: Assignment[], from: string, target: string) {
  const owners = plan.filter((item) => item.files.includes(target));
  const to = owners[0]?.workerId;
  ensure(owners.length === 1 && to && from !== to && plan.some((item) => item.workerId === from), 'SCOPE');
  return { from, to, target };
}

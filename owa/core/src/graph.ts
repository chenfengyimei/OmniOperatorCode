import { check, validate } from '@omnioperator/ow-contracts/record-v1';
import {
  transition,
  type Proposal,
  type Task,
  type TaskState,
  type Stage,
  type Dependency,
} from '@omnioperator/ow-contracts';
import { visit, type ParseError, parse } from 'jsonc-parser';
export function ensure(ok: unknown, reason = 'INVALID'): asserts ok {
  if (!ok) throw Error(reason);
}
export function strictJson(input: string, maxBytes = 4 * 1024 * 1024, maxDepth = 64): unknown {
  ensure(typeof input === 'string' && new TextEncoder().encode(input).byteLength <= maxBytes);
  const keys: Set<string>[] = [];
  const options = { disallowComments: true, allowTrailingComma: false };
  visit(
    input,
    {
      onObjectBegin: () => {
        ensure(keys.length < maxDepth);
        keys.push(new Set());
      },
      onObjectEnd: () => {
        keys.pop();
      },
      onObjectProperty: (k) => {
        const scope = keys.at(-1);
        ensure(scope && !scope.has(k) && !['__proto__', 'prototype', 'constructor'].includes(k));
        scope.add(k);
      },
    },
    options,
  );
  const errors: ParseError[] = [];
  const result: unknown = parse(input, errors, options);
  ensure(!errors.length);
  return result;
}
export function cycle(edges: Map<string, string[]>) {
  const seen = new Set<string>(),
    path: string[] = [];
  function search(id: string): string[] | undefined {
    const i = path.indexOf(id);
    if (i >= 0) return [...path.slice(i), id];
    if (seen.has(id)) return;
    seen.add(id);
    path.push(id);
    for (const to of edges.get(id) ?? []) {
      const loop = search(to);
      if (loop) return loop;
    }
    path.pop();
    return;
  }
  for (const id of edges.keys()) {
    const loop = search(id);
    if (loop) return loop;
  }
  return;
}
export function graph(tasks: Proposal[], maxDepth = 32, maxTasks = 1024) {
  const ids = new Set(tasks.map((t) => t.local));
  ensure(tasks.length && ids.size === tasks.length && tasks.length <= maxTasks, 'SIZE');
  const hard = new Map<string, string[]>(),
    tree = new Map<string, string[]>();
  for (const t of tasks) {
    check('Proposal', t);
    ensure((!t.parent || ids.has(t.parent)) && t.requires.every((id) => ids.has(id)), 'REFERENCE');
    hard.set(t.local, t.requires);
    tree.set(t.local, t.parent ? [t.parent] : []);
  }
  for (const g of [hard, tree]) {
    const c = cycle(g);
    ensure(!c, 'CYCLE ' + c?.join(' -> '));
  }
  for (const t of tasks) {
    let depth = 1,
      id = t.parent;
    while (id) {
      ensure(++depth <= maxDepth, 'DEPTH');
      id = tree.get(id)?.[0];
    }
  }
}
export function move(task: Task, to: TaskState, at: number, reason?: string) {
  const next = {
    ...task,
    state: transition('TaskState', task.state, to),
    updatedAt: at,
    revision: task.revision + 1,
  };
  if (reason) next.reason = reason;
  else delete next.reason;
  return validate('ow09', next);
}
const stages: Stage[] = ['proposed', 'specified', 'mock-ready', 'implemented', 'verified', 'accepted'];
export function waiting(deps: Dependency[], stage: (id: string) => Stage, final = false) {
  return deps
    .filter(
      (d) =>
        d.mode !== 'soft' &&
        ![d.provider, ...(d.mode === 'alternative' ? d.alternatives : [])].some(
          (id) => stages.indexOf(stage(id)) >= stages.indexOf(final ? 'accepted' : d.required),
        ),
    )
    .map((d) => d.provider);
}

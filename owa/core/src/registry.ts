import { validate } from '@omnioperator/ow-contracts/record-v1';
import {
  transition,
  type Goal,
  type Plan,
  type Proposal,
  type Priority,
  type Requirement,
  type Task,
  type Workflow,
  type Workstream,
  type Allocation,
  type Dependency,
} from '@omnioperator/ow-contracts';
import { graph, ensure, move, cycle, waiting } from './graph.js';
import { DEFAULT_CAPACITY, type OwaCapacity } from './capacity.js';
export type Emit = (kind: string, id: string, revision?: number) => void;
export interface Unit {
  projectId: string;
  owner: string;
  generation: number;
  now(): number;
  id(): string;
  get<T>(area: string, id: string): T | undefined;
  need<T>(area: string, id: string): T;
  list<T>(area: string): T[];
  put(area: string, id: string, value: unknown): void;
  command<T>(source: string, key: string, input: unknown, fn: (emit: Emit) => T): T;
}
export type GoalSpec = Pick<Goal, 'objective' | 'criteria' | 'priority' | 'deadline' | 'budget'>;
export const finished = (t: Task) => ['cancelled', 'completed', 'failed'].includes(t.state);
export function registry(
  db: Unit,
  actor: string,
  allowed: (p: Proposal) => boolean,
  admit?: (task: Task) => void,
  prepare?: (goal: Goal, proposed: Plan) => Proposal[],
  capacity: Pick<OwaCapacity, 'tasks' | 'planTasks' | 'depth'> = DEFAULT_CAPACITY,
) {
  const goal = (id: string) => db.need<Goal>('goal', id),
    task = (id: string) => db.need<Task>('task', id);
  const list = (id?: string) => db.list<Task>('task').filter((t) => !id || t.goalId === id);
  // Old stores kept a second copy of the tasks on this row. Only the
  // four index fields are needed during admission and authorization.
  const head = (goalId: string) => db.get<Omit<Plan, 'tasks'>>('plan', goalId);
  function latest(goalId: string) {
    const ref = head(goalId);
    if (!ref) return;
    const plan = db.need<Plan>('plans', ref.id);
    ensure(
      ref.goalId === goalId &&
        plan.id === ref.id &&
        plan.goalId === goalId &&
        plan.goalRevision === ref.goalRevision &&
        plan.revision === ref.revision,
      'CORRUPT',
    );
    return plan;
  }
  const save = (t: Task, emit: Emit) => {
    db.put('task', t.id, validate('ow09', t));
    emit('TaskChanged', t.id, t.revision);
    return t;
  };
  function stop(t: Task, emit: Emit) {
    if (finished(t) || ['cancelling', 'waiting-review'].includes(t.state)) return;
    const a = t.assignment && db.get<Allocation>('allocation', t.assignment);
    const active = a && ['running', 'reserved', 'review'].includes(a.state);
    if (t.state === 'verifying' && !active)
      return save(move(move(t, 'cancelling', db.now()), 'cancelled', db.now()), emit);
    if (t.state === 'blocked' && active) return save(move(t, 'waiting-review', db.now(), 'retiring'), emit);
    return save(move(t, active ? 'cancelling' : 'cancelled', db.now()), emit);
  }
  function revise(key: string, spec: GoalSpec, id?: string, expected = 0) {
    return db.command(actor, key, ['goal', id ?? null, expected, spec], (emit) => {
      const prior = id ? goal(id) : undefined;
      ensure(
        expected === (prior?.revision ?? 0) &&
          (!prior || !['completed', 'failed', 'cancelled'].includes(prior.state)),
        'STALE',
      );
      ensure(spec.deadline > db.now(), 'TIMEOUT');
      const goalId = id ?? db.id(),
        r = validate('ow03', { id: db.id(), goalId, author: actor, text: spec.objective, at: db.now() });
      const g = validate('ow04', {
        ...spec,
        id: goalId,
        revision: expected + 1,
        state: 'planning',
        requirement: r.id,
      });
      if (prior) for (const t of list(goalId)) stop(t, emit);
      db.put('requirement', r.id, r);
      db.put('goal', goalId, g);
      db.put('revision', goalId + '/' + g.revision, g);
      emit(prior ? 'GoalRevised' : 'GoalCreated', goalId, g.revision);
      return g;
    });
  }
  function commitPlan(key: string, id: string, revision: number, expectedPlan: number, items: Proposal[]) {
    return db.command(actor, key, ['plan', id, revision, expectedPlan, items], (emit) => {
      const g = goal(id),
        prior = head(id);
      ensure(
        g.revision === revision &&
          ['planning', 'active', 'blocked'].includes(g.state) &&
          g.deadline > db.now(),
        'STALE',
      );
      ensure((prior?.revision ?? 0) === expectedPlan, 'PLAN_CONFLICT');
      const plan = validate('ow06', {
        id: db.id(),
        goalId: id,
        goalRevision: revision,
        revision: expectedPlan + 1,
        tasks: items,
      });
      graph(plan.tasks, capacity.depth, capacity.planTasks);
      ensure(plan.tasks.every(allowed), 'DENIED');
      if (prepare) {
        const proposed = prepare(g, structuredClone(plan));
        items = validate('ow06', { ...plan, tasks: proposed }).tasks;
        graph(items, capacity.depth, capacity.planTasks);
        ensure(items.every(allowed), 'DENIED');
        plan.tasks = items;
      }
      const history = list(id);
      ensure(history.length + items.length <= capacity.tasks, 'TASK_LIMIT');
      for (const t of history)
        if (t.planId === prior?.id && !finished(t)) {
          if (t.goalRevision === revision)
            ensure(
              (!t.assignment && t.requires.length === 0) ||
                items.some(
                  (i) => i.local === t.local && t.requires.every((x) => i.requires.includes(task(x).local)),
                ),
              'DEPENDENCY',
            );
          stop(t, emit);
        }
      const ids = new Map(items.map((i) => [i.local, db.id()]));
      const resolve = (name: string) => {
        const target = ids.get(name);
        ensure(target, 'REFERENCE');
        return target;
      };
      for (const item of items) {
        const streamId = item.profile;
        if (!db.get('stream', streamId))
          db.put(
            'stream',
            streamId,
            validate('ow08', { id: streamId, name: streamId, revision: 1, projectId: db.projectId }),
          );
        const t = validate('ow09', {
          id: resolve(item.local),
          goalId: id,
          goalRevision: g.revision,
          planId: plan.id,
          local: item.local,
          workstream: streamId,
          profile: item.profile,
          objective: item.objective,
          criteria: item.criteria,
          priority: g.priority,
          state: 'created',
          revision: 1,
          generation: 0,
          createdAt: db.now(),
          updatedAt: db.now(),
          inputs: item.inputs ?? [],
          contracts: item.contracts ?? [],
          requires: item.requires.map(resolve),
          ...(item.parent ? { parent: resolve(item.parent) } : {}),
        });
        for (const provider of t.requires)
          db.put(
            'dep',
            t.id + '/' + provider,
            validate('ow10', {
              provider,
              consumer: t.id,
              mode: 'hard',
              required: 'accepted',
              alternatives: [],
            }),
          );
        save(
          move(move(t, 'planned', db.now()), t.requires.length ? 'waiting-dependency' : 'ready', db.now()),
          emit,
        );
      }
      for (const id of ids.values()) admit?.(task(id));
      const flow = validate('ow07', {
        id: plan.id,
        goalId: id,
        milestones: [db.id()],
        tasks: [...ids.values()],
      });
      db.put('workflow', flow.id, flow);
      db.put('plan', id, { id: plan.id, goalId: id, goalRevision: revision, revision: plan.revision });
      db.put('plans', plan.id, plan);
      db.put('goal', id, { ...g, state: 'active' });
      emit('PlanCommitted', plan.id, plan.revision);
      return plan;
    });
  }
  function link(key: string, input: Dependency, expected: number) {
    return db.command(actor, key, ['dependency', input, expected], (emit) => {
      const d = validate('ow10', input),
        t = task(d.consumer);
      ensure(!t.assignment && t.revision === expected && !finished(t), 'STALE');
      task(d.provider);
      d.alternatives.forEach(task);
      ensure(!db.get('dep', t.id + '/' + d.provider), 'EXISTS');
      db.put('dep', t.id + '/' + d.provider, d);
      const waits = new Map<string, string[]>();
      for (const e of db.list<Dependency>('dep'))
        if (e.mode !== 'soft') waits.set(e.consumer, [...(waits.get(e.consumer) ?? []), e.provider]);
      const path = cycle(waits);
      ensure(!path, 'CYCLE ' + path?.join(' -> '));
      return save({ ...t, requires: [...t.requires, d.provider], revision: expected + 1 }, emit);
    });
  }
  function reasons(t: Task) {
    const g = goal(t.goalId),
      out: string[] = [];
    if (g.revision !== t.goalRevision || head(g.id)?.id !== t.planId) out.push('stale');
    if (g.state !== 'active') out.push(g.state);
    if (g.deadline <= db.now()) out.push('expired');
    const deps = t.requires.map((x) => db.need<Dependency>('dep', t.id + '/' + x));
    out.push(
      ...waiting(deps, (id) =>
        task(id).state === 'completed'
          ? 'accepted'
          : task(id).state === 'verifying'
            ? 'implemented'
            : 'proposed',
      ),
    );
    return out;
  }
  function control(
    key: string,
    id: string,
    expected: number,
    action: 'pause' | 'resume' | 'cancel',
    target: 'task' | 'goal',
  ) {
    return db.command(actor, key, [action, id, expected, target], (emit) => {
      const g = target === 'goal' ? goal(id) : undefined;
      ensure((g ?? task(id)).revision === expected, 'STALE');
      const current = g && head(id);
      if (g) {
        const next =
          action === 'cancel'
            ? 'cancelled'
            : action === 'pause'
              ? 'paused'
              : current?.goalRevision === g.revision
                ? 'active'
                : 'planning';
        transition('GoalState', g.state, next);
        db.put('goal', id, { ...g, state: next });
        emit('GoalChanged', id, g.revision);
      }
      const selected = new Set(
        g
          ? list(id)
              .filter((t) => t.goalRevision === g.revision && current?.id === t.planId)
              .map((t) => t.id)
          : [id],
      );
      let changed = true;
      while (changed) {
        changed = false;
        for (const t of list())
          if (t.parent && selected.has(t.parent) && !selected.has(t.id)) {
            selected.add(t.id);
            changed = true;
          }
      }
      for (const ref of selected) {
        const t = task(ref);
        if (finished(t)) continue;
        if (action === 'cancel') stop(t, emit);
        else if (action === 'pause') {
          if (['ready', 'waiting-dependency', 'blocked'].includes(t.state))
            save(move(t, 'paused', db.now()), emit);
          if (['running', 'waiting-approval'].includes(t.state)) save(move(t, 'pausing', db.now()), emit);
        } else if (t.state === 'paused') save(move(t, t.assignment ? 'running' : 'ready', db.now()), emit);
      }
      return [...selected];
    });
  }
  function reprioritize(key: string, id: string, expected: number, priority: Priority) {
    return db.command(actor, key, ['priority', id, expected, priority], (emit) => {
      const t = task(id);
      ensure(!finished(t) && expected === t.revision, 'STALE');
      return save({ ...t, priority, revision: expected + 1, updatedAt: db.now() }, emit);
    });
  }
  return {
    getGoal: goal,
    getRevision: (id: string, v: number) => db.need<Goal>('revision', id + '/' + v),
    requirement: (id: string) => db.need<Requirement>('requirement', id),
    createGoal: (key: string, spec: GoalSpec) => revise(key, spec),
    reviseGoal: (key: string, id: string, expected: number, spec: GoalSpec) =>
      revise(key, spec, id, expected),
    getPlan: latest,
    getPlanHead: head,
    history: (id: string) =>
      db
        .list<Plan>('plans')
        .filter((p) => p.goalId === id)
        .sort((a, b) => a.revision - b.revision),
    getTask: task,
    listTasks: list,
    commitPlan,
    link,
    control,
    reprioritize,
    reasons,
    save,
    workflow: (id: string) => db.need<Workflow>('workflow', id),
    streams: () => db.list<Workstream>('stream'),
  };
}

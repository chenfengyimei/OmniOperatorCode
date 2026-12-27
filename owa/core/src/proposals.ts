import {
  validate,
  check,
  type Allocation,
  type Proposal,
  type Profile,
  type Task,
  type WorkerOutput,
  type Workflow,
  type Intervention,
  type Evidence,
} from '@omnioperator/ow-contracts';
import type { Dependency } from '@omnioperator/ar-contracts';
import { ensure, move, strictJson, cycle, waiting } from './graph.js';
import { fingerprint, type scheduler, type Gate } from './scheduler.js';
import type { Unit } from './registry.js';
type Dispatch = ReturnType<typeof scheduler>;
/** A suggestion only becomes a linked subplan after the scheduler rechecks all obligations. */
export function processRequests(
  db: Unit,
  s: Dispatch,
  t: Task,
  profiles: Profile[],
  gate: (task: Task, profile: Profile) => Gate,
) {
  if (!t.assignment) return;
  const output = db.need<WorkerOutput>('output', t.assignment);
  if (!output.requests.length || db.need<Evidence>('verified', t.assignment).state !== 'verified') return;
  const a = db.need<Allocation>('allocation', t.assignment);
  const key = fingerprint(['suggestions', a.id]);
  db.command(db.owner, key, ['proposals', a.id], (emit) => {
    const profile = profiles.find((p) => p.id === t.profile);
    ensure(
      profile?.canPropose && a.state === 'settled' && t.assignment === a.id && !s.reg.reasons(t).length,
      'DENIED',
    );
    const tasks = s.reg.listTasks(t.goalId);
    ensure(
      tasks.length + output.requests.length <= s.capacity.tasks &&
        output.requests.length <= s.capacity.proposalRequests,
      'LIMIT',
    );
    let ancestor = t,
      depth = 1;
    while (ancestor.parent) {
      ancestor = s.reg.getTask(ancestor.parent);
      depth++;
    }
    ensure(depth < s.capacity.depth, 'DEPTH');
    const childIds: string[] = [],
      goal = s.reg.getGoal(t.goalId);
    const flow = db.need<Workflow>('workflow', t.planId);
    for (const raw of output.requests) {
      const input = strictJson(raw);
      ensure(input && typeof input === 'object' && !Array.isArray(input));
      const kind = Reflect.get(input, 'kind');
      if (kind === 'intervention') {
        const type = Reflect.get(input, 'type'),
          reason = Reflect.get(input, 'reason');
        ensure(Object.keys(input).length === 3 && typeof type === 'string' && typeof reason === 'string');
        const r: Intervention = validate('ow18', {
          id: db.id(),
          taskId: t.id,
          kind: type,
          initiator: a.id,
          reason,
          state: 'requested',
          depth: 1,
          deadline: goal.deadline,
        });
        db.put('intervention', r.id, r);
        emit('InterventionRequested', r.id);
        continue;
      }
      ensure(kind === 'work' && Object.keys(input).length === 2, 'INVALID');
      const p = Reflect.get(input, 'task') as Proposal;
      check('Proposal', p);
      const next = profiles.find((v) => v.id === p.profile);
      ensure(
        next &&
          !p.parent &&
          !p.requires.length &&
          !tasks.some((row) => row.planId === t.planId && row.local === p.local),
        'REFERENCE',
      );
      ensure(
        next.capabilities.every((v) => a.contract.capabilities.includes(v)) &&
          next.window <= profile.window &&
          next.cost <= profile.cost,
        'DENIED',
      );
      ensure(
        (p.contracts ?? []).every((c) => t.contracts.includes(c)) &&
          (p.inputs ?? []).every((v) => t.inputs.includes(v)),
        'DENIED',
      );
      const child = validate('ow09', {
        id: db.id(),
        goalId: t.goalId,
        goalRevision: t.goalRevision,
        planId: t.planId,
        local: p.local,
        workstream: p.profile,
        profile: p.profile,
        objective: p.objective,
        criteria: p.criteria,
        requires: [t.id],
        parent: t.id,
        priority: t.priority,
        state: 'created',
        generation: 0,
        revision: 1,
        inputs: p.inputs ?? [],
        contracts: t.contracts,
        createdAt: db.now(),
        updatedAt: db.now(),
      });
      const candidate = gate(child, next);
      ensure(!candidate.reasons.length && s.accounts.permits(candidate.budget, goal), 'DENIED');
      if (!db.get('stream', p.profile))
        db.put(
          'stream',
          p.profile,
          validate('ow08', { id: p.profile, name: p.profile, revision: 1, projectId: db.projectId }),
        );
      db.put(
        'dep',
        child.id + '/' + t.id,
        validate('ow10', {
          provider: t.id,
          consumer: child.id,
          mode: 'hard',
          required: 'accepted',
          alternatives: [],
        }),
      );
      s.reg.save(move(move(child, 'planned', db.now()), 'waiting-dependency', db.now()), emit);
      tasks.push(child);
      childIds.push(child.id);
    }
    db.put('subplan', a.id, { assignment: a.id, source: fingerprint(output.requests), childIds });
    db.put('workflow', flow.id, validate('ow07', { ...flow, tasks: [...flow.tasks, ...childIds] }));
    emit('SuggestionsEvaluated', a.id);
    return true;
  });
}
/** Limit automatic repairs to a positively settled execution with no physical effects. */
export function repair(db: Unit, s: Dispatch, t: Task) {
  if (!t.assignment || t.state !== 'replanning' || !db.get('continuous', t.goalId) || s.reg.reasons(t).length)
    return;
  const a = db.need<Allocation>('allocation', t.assignment);
  const meter = db.need<{ unknown?: boolean }>('meter', a.id);
  const ops = db.need<{ result?: { effect: string } }[]>('receipts', a.id);
  const output = db.need<WorkerOutput>('output', a.id);
  const repeats = db.get<string[]>('repairs', t.id) ?? [];
  const result = fingerprint(output);
  const possible =
    (!meter.unknown &&
      a.state === 'settled' &&
      ops.every((o) => o.result?.effect === 'none') &&
      !repeats.includes(result) &&
      s.capacity.replan === 0) ||
    repeats.length < s.capacity.replan;
  db.command(db.owner, fingerprint(['repair', a.id]), ['repair', t.id, t.revision], (emit) => {
    if (!possible) {
      const ref = validate('ow18', {
        id: db.id(),
        taskId: t.id,
        kind: 'human',
        initiator: db.owner,
        reason: 'verification',
        state: 'requested',
        depth: 1,
        deadline: a.contract.deadline,
      });
      db.put('intervention', ref.id, ref);
      emit('InterventionRequested', ref.id);
      return false;
    }
    db.put('repairs', t.id, [...repeats, result]);
    const updated = move(move(t, 'planned', db.now()), 'ready', db.now());
    delete updated.assignment;
    updated.objective =
      t.objective.slice(0, 8000) + '\nIndependent verification failed. Recheck the acceptance criteria.';
    s.reg.save(updated, emit);
    emit('RepairScheduled', t.id);
    return true;
  });
}
/** Detect actual combined waits. Pure relationship cycles never enter this graph. */
export function waitCycle(tasks: Task[], dependencies: Dependency[], resourceOwners: Map<string, string>) {
  const edges = new Map<string, string[]>();
  const add = (a: string, b: string) => edges.set(a, [...(edges.get(a) ?? []), b]);
  const current = tasks.filter((t) => !['cancelled', 'completed', 'failed'].includes(t.state));
  for (const t of current) {
    for (const id of t.requires) if (current.some((x) => x.id === id)) add(t.id, id);
    const owner = resourceOwners.get(t.workstream);
    if (owner && owner !== t.id && t.state === 'ready') add(t.id, owner);
    for (const d of dependencies)
      if (
        d.consumer === t.workstream &&
        d.mode !== 'soft' &&
        d.mode !== 'alternative' &&
        waiting([{ ...d }], () => d.readiness).length
      ) {
        for (const provider of current) if (provider.workstream === d.provider) add(t.id, provider.id);
      }
  }
  return cycle(edges);
}

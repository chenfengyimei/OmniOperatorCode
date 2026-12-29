import { recordDigest } from '@omnioperator/protocols/record-v1';
import { check, validate } from '@omnioperator/ow-contracts/record-v1';
import type {
  Allocation,
  Budget,
  ExecutionContract,
  Goal,
  Priority,
  Profile,
  Task,
  WorkerOutput,
  Proposal,
} from '@omnioperator/ow-contracts';
import { strictJson, ensure, move } from './graph.js';
import { registry, type Unit } from './registry.js';
import { canAttempt, resolveCapacity, type OwaCapacity } from './capacity.js';
export function fingerprint(input: unknown) {
  const d = recordDigest('owa.v1', input);
  ensure(d.ok);
  return d.value;
}
export const roles = [
  'main',
  'general',
  'architect',
  'research',
  'developer',
  'debug',
  'tester',
  'reviewer',
  'integrator',
  'assist',
  'recovery',
  'arbitrator',
  'security',
  'documentation',
] as const;
export function route(tasks: Proposal[], continuous = false) {
  const mode = !tasks.length
    ? 'direct'
    : tasks.some((t) => t.contracts?.length)
      ? 'collaboration'
      : tasks.length === 1
        ? 'lightweight'
        : 'delegation';
  return { mode, continuous };
}
export function select(
  profiles: Profile[],
  model: string,
  requested: string[],
  allowed: string[],
  workspace: string,
) {
  return profiles
    .filter(
      (p) =>
        p.model === model &&
        p.workspace === workspace &&
        requested.every((n) => allowed.includes(n) && p.capabilities.includes(n)),
    )
    .sort((a, b) => a.cost - b.cost || a.id.localeCompare(b.id))[0];
}
export function order(items: Task[], goals: Goal[], now: number, last?: string) {
  const ids = goals.map((g) => g.id).sort();
  const offset = (ids.indexOf(last ?? '') + 1) % Math.max(ids.length, 1);
  const priority: Priority[] = ['critical', 'high', 'normal', 'low'];
  const weight = (t: Task) =>
    Math.max(0, priority.indexOf(t.priority) - Math.floor((now - t.createdAt) / 30000));
  const rank = (id: string) => (ids.indexOf(id) + ids.length - offset) % ids.length;
  const deadline = (id: string) => goals.find((g) => g.id === id)?.deadline ?? 0;
  return items
    .slice()
    .sort(
      (a, b) =>
        weight(a) - weight(b) ||
        rank(a.goalId) - rank(b.goalId) ||
        deadline(a.goalId) - deadline(b.goalId) ||
        a.createdAt - b.createdAt ||
        a.id.localeCompare(b.id),
    );
}
export interface Meter {
  id: string;
  goalId: string;
  cap: Budget;
  used?: Budget;
  unknown?: boolean;
}
const dimensions = ['tokens', 'tools', 'costMicros', 'steps'] as const;
export function ledger(db: Unit, budget: Budget) {
  validate('ow24', budget);
  function usage(goalId?: string) {
    const total = { tokens: 0, costMicros: 0, tools: 0, steps: 0 };
    for (const m of db.list<Meter>('meter'))
      if (!goalId || m.goalId === goalId)
        for (const k of dimensions)
          total[k] += m.used && !m.unknown ? m.used[k] : Math.max(m.cap[k], m.used?.[k] ?? 0);
    return total;
  }
  function permits(cap: Budget, g?: Goal) {
    const total = usage(),
      goalUse = g && usage(g.id);
    return dimensions.every(
      (k) => total[k] + cap[k] <= budget[k] && (!g || !goalUse || goalUse[k] + cap[k] <= g.budget[k]),
    );
  }
  function hold(id: string, cap: Budget, g?: Goal) {
    ensure(!db.get('meter', id) && permits(cap, g), 'BUDGET');
    db.put('meter', id, { id, goalId: g?.id ?? 'main', cap: validate('ow24', cap) });
  }
  function settle(id: string, used: Budget, unknown: boolean) {
    const m = db.need<Meter>('meter', id);
    ensure(!m.used && dimensions.every((k) => Number.isSafeInteger(used[k]) && used[k] >= 0), 'METER');
    db.put('meter', id, { ...m, used, unknown });
  }
  return { usage, permits, hold, settle };
}
export interface Gate {
  reasons: string[];
  policies: string[];
  relations: string[];
  contracts: string[];
  budget: Budget;
}
export interface Report {
  runId: string;
  state: string;
  reason?: string;
  answer?: string;
  usage: { tokens: number; costMicros: number; unknown: boolean };
  step: number;
  operations: {
    key: string;
    state: string;
    operationId?: string;
    result?: { effect: string; status: string };
  }[];
}
export function workerOutput(raw: string) {
  const parsed = strictJson(raw);
  check('WorkerOutput', parsed);
  return parsed as WorkerOutput;
}
export function scheduler(
  db: Unit,
  profiles: Profile[],
  budget: Budget,
  gate: (task: Task, profile: Profile) => Gate,
  max: number | undefined = undefined,
  prepare?: Parameters<typeof registry>[4],
  bind?: (allocation: Allocation) => void,
  configuredCapacity?: Partial<OwaCapacity>,
) {
  const { owner, id, now } = db,
    accounts = ledger(db, budget),
    capacity = resolveCapacity(configuredCapacity),
    concurrency = max ?? capacity.workers;
  ensure(Number.isSafeInteger(concurrency) && concurrency > 0 && concurrency <= capacity.workers);
  const candidates = new Map(profiles.map((p) => [p.id, validate('ow11', p)]));
  ensure(candidates.size === profiles.length && !candidates.has('main'));
  const reg = registry(
    db,
    owner,
    (p) => candidates.has(p.profile),
    (task) => {
      const p = candidates.get(task.profile);
      ensure(p, 'PROFILE');
      const info = gate(task, p);
      ensure(
        !info.reasons.some((r) => ['deny', 'capabilities', 'input', 'contract', 'stop'].includes(r)),
        'DENIED',
      );
      const goal = db.need<Goal>('goal', task.goalId);
      ensure(
        dimensions.every((k) => info.budget[k] <= goal.budget[k]),
        'BUDGET',
      );
    },
    prepare,
    capacity,
  );
  const all = () => db.list<Allocation>('allocation');
  const pending = () => all().filter((a) => !['settled', 'cancelled'].includes(a.state));
  function inspect(t: Task) {
    const profile = candidates.get(t.profile);
    ensure(profile, 'PROFILE');
    const info = gate(t, profile),
      g = reg.getGoal(t.goalId),
      reasons = [...reg.reasons(t), ...info.reasons];
    const active = pending();
    if (!canAttempt(capacity, t.generation)) reasons.push('attempt-limit');
    if (active.some((a) => a.contract.workspace === profile.workspace)) reasons.push('workspace');
    if (active.some((a) => a.taskId === t.id)) reasons.push('owner');
    if (
      active.filter(
        (a) => !['paused', 'waiting-review', 'waiting-approval'].includes(reg.getTask(a.taskId).state),
      ).length >= concurrency
    )
      reasons.push('capacity');
    if (!accounts.permits(info.budget, g)) reasons.push('budget');
    return { ...info, profile, reasons, g };
  }
  function reserve() {
    const tasks = order(
      reg.listTasks().filter((t) => ['ready', 'waiting-dependency'].includes(t.state)),
      db.list<Goal>('goal'),
      now(),
      db.get('rotation', 'goal'),
    );
    for (const row of tasks) {
      if (inspect(row).reasons.length) continue;
      return db.command(owner, id(), ['reserve', row.id, row.revision], (emit) => {
        let t = reg.getTask(row.id);
        const { reasons, profile, budget: cap, policies, contracts, relations, g } = inspect(t);
        ensure(!reasons.length && row.revision === t.revision, 'STALE');
        if (t.state === 'waiting-dependency') t = move(t, 'ready', now());
        const key = id(),
          generation = t.generation + 1,
          plan = reg.getPlanHead(t.goalId);
        ensure(plan?.id === t.planId, 'STALE');
        accounts.hold(key, cap, g);
        const body: Omit<ExecutionContract, 'digest'> = {
          projectId: db.projectId,
          goalId: g.id,
          goalRevision: g.revision,
          planId: t.planId,
          planRevision: plan.revision,
          taskId: t.id,
          taskRevision: t.revision,
          assignmentId: key,
          generation,
          attempt: generation,
          workstream: t.workstream,
          role: profile.role,
          objective: t.objective,
          inputs: t.inputs,
          artifacts: [],
          criteria: t.criteria,
          policies,
          contracts,
          relations,
          workspace: profile.workspace,
          capabilities: profile.capabilities,
          model: profile.model,
          budget: cap,
          deadline: g.deadline,
          communication: relations,
          interventions: [],
        };
        const contract = validate('ow13', { ...body, digest: fingerprint(body) });
        const parent = t.parent && reg.getTask(t.parent).assignment;
        const a = validate('ow12', {
          id: key,
          taskId: t.id,
          generation,
          attempt: generation,
          contract,
          state: 'reserved',
          ...(parent ? { parent } : {}),
        });
        db.put('allocation', key, a);
        bind?.(a);
        db.put('rotation', 'goal', g.id);
        reg.save(move({ ...t, generation, assignment: key }, 'assigned', now()), emit);
        emit('TaskAssigned', key, generation);
        return a;
      });
    }
    return;
  }
  function start(key: string, runId: string) {
    const a = db.need<Allocation>('allocation', key);
    return db.command(owner, id(), ['start', key, runId], (emit) => {
      const t = reg.getTask(a.taskId),
        p = candidates.get(t.profile);
      ensure(
        t.assignment === key &&
          p &&
          t.generation === a.generation &&
          a.state === 'reserved' &&
          !reg.reasons(t).length,
        'STALE',
      );
      const info = gate(t, p);
      ensure(
        !info.reasons.length &&
          fingerprint([info.contracts, info.policies, info.relations, info.budget]) ===
            fingerprint([a.contract.contracts, a.contract.policies, a.contract.relations, a.contract.budget]),
        'REVOKED',
      );
      db.put('allocation', key, { ...a, state: 'running', runId });
      return reg.save(move(t, 'running', now()), emit);
    });
  }
  /** Only before start, with a dormant RT14 handle that has never had a run. */
  function rejectDormant(key: string) {
    return db.command(owner, id(), ['reject-dormant', key], (emit) => {
      const a = db.need<Allocation>('allocation', key);
      const t = reg.getTask(a.taskId);
      ensure(
        a.state === 'reserved' &&
          !a.runId &&
          t.state === 'assigned' &&
          t.assignment === key &&
          t.generation === a.generation,
        'STALE',
      );
      accounts.settle(key, { tools: 0, tokens: 0, steps: 0, costMicros: 0 }, false);
      db.put('allocation', key, { ...a, state: 'cancelled' });
      return reg.save(move(t, 'failed', now(), 'worker-budget'), emit);
    });
  }
  function report(key: string, r: Report, publish?: () => void) {
    const a = db.need<Allocation>('allocation', key);
    const t = reg.getTask(a.taskId);
    ensure(
      t.assignment === key &&
        a.generation === t.generation &&
        a.runId === r.runId &&
        ['running', 'review'].includes(a.state),
      'STALE',
    );
    const done = ['completed', 'cancelled', 'failed'].includes(r.state);
    const unknown = r.operations.some(
      (o) => o.state !== 'settled' || !o.result || o.result.effect === 'unknown',
    );
    const state = unknown && done ? 'waiting-review' : r.state;
    if (
      !done &&
      ((state === 'waiting-approval' && t.state !== 'running') ||
        (state === 'paused' && t.state !== 'pausing') ||
        state === t.state ||
        state === 'queued' ||
        state === 'cancelling' ||
        (state === 'running' && ['pausing', 'cancelling'].includes(t.state)))
    )
      return t;
    return db.command(owner, id(), ['report', key, state], (emit) => {
      let next = t;
      function change(s: Task['state'], reason?: string) {
        if (next.state !== s) next = move(next, s, now(), reason);
      }
      if (done && !unknown) {
        publish?.();
        accounts.settle(
          key,
          {
            tokens: r.usage.tokens,
            costMicros: r.usage.costMicros,
            tools: r.operations.length,
            steps: r.step,
          },
          r.usage.unknown,
        );
        db.put('receipts', key, r.operations);
        db.put('allocation', key, { ...a, state: 'settled' });
        if (t.state === 'cancelling' || r.state === 'cancelled' || reg.reasons(t).includes('stale')) {
          if (next.state !== 'waiting-review') change('cancelling');
          change('cancelled');
        } else if (r.state !== 'completed') {
          // Copy only this known terminal outcome before releasing the worker.
          // Ambiguous operations took the waiting-review branch above.
          change('failed', r.reason === 'NO_PROGRESS' && !r.usage.unknown ? 'no-progress' : 'runtime');
        } else {
          try {
            const output = workerOutput(r.answer ?? '');
            db.put('output', key, output);
            if (['waiting-approval', 'pausing'].includes(next.state)) change('running');
            change('verifying');
          } catch {
            change('failed', 'invalid-report');
          }
        }
      } else if (state === 'waiting-review') {
        db.put('allocation', key, { ...a, state: 'review' });
        change('waiting-review', 'unsettled');
      } else if (state === 'waiting-approval' && next.state === 'running') change('waiting-approval');
      else if (state === 'paused' && next.state === 'pausing') change('paused');
      else if (state === 'running' && ['waiting-approval', 'waiting-review'].includes(next.state))
        change('running');
      if (next === t) emit('WorkerObserved', key);
      else reg.save(next, emit);
      return next;
    });
  }
  function suspend(a: Allocation, reason: string) {
    db.command(owner, db.id(), ['review', a.id], (emit) => {
      // A worker error can be reported after the same turn has already
      // settled its allocation. Re-read both records inside the command so a
      // stale handle cannot move a terminal result back into review.
      const current = db.get<Allocation>('allocation', a.id),
        t = db.get<Task>('task', a.taskId);
      if (
        !current ||
        !t ||
        current.taskId !== a.taskId ||
        current.generation !== a.generation ||
        ['settled', 'cancelled'].includes(current.state) ||
        ['completed', 'failed', 'cancelled', 'waiting-review'].includes(t.state) ||
        t.assignment !== a.id
      ) {
        emit('WorkerObservationIgnored', a.id);
        return false;
      }
      db.put('allocation', a.id, { ...current, state: 'review' });
      const active = t.state === 'paused' ? move(t, 'running', now()) : t;
      reg.save(move(active, 'waiting-review', now(), reason), emit);
      emit('RecoveryRequired', a.id);
      return true;
    });
  }

  function canReplace(t: Task, next: string) {
    const profile = candidates.get(next);
    if (!profile || next === t.profile || !canAttempt(capacity, t.generation)) return false;
    const replacement = { ...t, profile: next, state: 'ready' as const };
    delete replacement.assignment;
    return !gate(replacement, profile).reasons.length;
  }
  return {
    reg,
    accounts,
    all,
    pending,
    inspect,
    reserve,
    start,
    rejectDormant,
    report,
    capacity,
    suspend,
    canReplace,
  };
}

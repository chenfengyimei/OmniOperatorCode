import { ensure, fingerprint, ledger, type scheduler } from '@omnioperator/owa-core';
import type { Allocation, Budget, Goal, Plan, Profile, Task, Acceptance } from '@omnioperator/ow-contracts';
import type { Store } from '@omnioperator/project-store';
import { digest as storedDigest } from '@omnioperator/project-store';
import { digest } from '@omnioperator/protocols';
import type { Handle, Observation } from '@omnioperator/owa-adapters';
import { workerFacts, workerBudget, type WorkerFacts } from '@omnioperator/owa-adapters/facts-v1';
import { assessWork, matchedProgress, type WorkScope, type WorkSnapshot } from './progress.js';
import { ModuleBinding, assessWork as assessModule } from './module-binding.js';
import * as modules from './module-progress.js';
import { correctedReceipts, executionReceipts } from './work-receipts.js';
import { snapshotFingerprint } from './receipt-pages.js';
import type { Validator } from './evidence.js';

// Only host-validated scope manifests can outgrow a single protocol frame.
function scopeFingerprint(scope: WorkScope) {
  const result = digest('owa.v1', scope);
  if (result.ok) return result.value;
  ensure(result.error.code === 'LIMIT', 'SCOPE');
  return fingerprint(['work.scope.v2', storedDigest(scope)]);
}
export interface WorkAuthority {
  scope(goal: Goal): WorkScope;
  available(goal: Goal): { authorized: boolean; environment: string; requests: number };
  snapshot(allocation: Allocation): WorkSnapshot;
}
export const workSources = new WeakMap<object, WorkAuthority>();
type Dispatch = ReturnType<typeof scheduler>;
type Binding = {
  goalId: string;
  revision: number;
  scope: WorkScope;
  proposed: string;
  committed: string;
};
type Receipt = {
  assignment: string;
  generation: number;
  contract: string;
  facts: WorkerFacts;
  snapshot?: string;
  progress?: ReturnType<typeof matchedProgress>;
  issue?: 'unavailable' | 'revoked';
};

function captureProgress<T extends modules.WorkSnapshot>(
  snapshot: T,
  scope: WorkScope,
  facts: WorkerFacts,
  verify: (scope: WorkScope, snapshot: T, facts: WorkerFacts) => ReturnType<typeof matchedProgress>,
) {
  const progress = verify(scope, snapshot, facts);
  return { snapshot: snapshotFingerprint(snapshot), progress };
}

export function workStore(
  db: Store,
  source: WorkAuthority,
  profiles: Profile[],
  perRun: Budget,
  budget: Budget,
  validator: Validator,
) {
  const { owner, now } = db;
  // Keep a single runtime owner, ledger and approval path for both scopes.
  const module = source instanceof ModuleBinding ? source.authority : undefined;
  const assessScope = module ? assessModule : assessWork;
  const read = (goal: Goal) => structuredClone(source.scope(structuredClone(goal)));
  const current = (goal: Goal) => source.available(structuredClone(goal));
  function assess(goal: Goal, planning: boolean, cap = perRun) {
    const scope = read(goal);
    const primary = profiles.find((p) => p.id === scope.primary);
    ensure(
      primary &&
        !primary.canPropose &&
        scope.advisors.every((id) =>
          profiles.some((p) => p.id === id && !p.canPropose && !p.capabilities.length),
        ),
      'DENIED',
    );
    const forecast = assessScope(scope, {
      ...cap,
      ...current(goal),
      planning,
      remainingMs: Math.max(0, goal.deadline - now()),
      capabilities: primary.capabilities,
    });
    ensure(
      scope.environment === validator.environment && forecast.fits && ledger(db, budget).permits(cap, goal),
      'DENIED',
    );
    const expected = db.get<string>('work.approved', goal.requirement);
    ensure(!expected || expected === scopeFingerprint(scope), 'STALE');
    return scope;
  }
  function preflight(goal: Goal) {
    ensure(db.need<Goal>('goal', goal.id).revision === goal.revision, 'STALE');
    const scope = assess(goal, true);
    db.command(
      owner,
      fingerprint(['preflight', goal.requirement]),
      ['work', goal.id, goal.revision, scopeFingerprint(scope)],
      (emit) => {
        db.put('work.approved', goal.requirement, scopeFingerprint(scope));
        emit('WorkApproved', goal.id, goal.revision);
        return true;
      },
    );
  }
  function prepare(goal: Goal, plan: Plan) {
    const scope = assess(goal, false);
    const expected = [scope.primary, ...scope.advisors];
    // Repeating the only approved role is a malformed plan, not an
    // authorization failure. Reject it before any assignment is created.
    if (expected.length === 1 && plan.tasks.every((task) => task.profile === scope.primary))
      ensure(plan.tasks.length === 1, 'INVALID');
    ensure(
      plan.tasks.length === expected.length &&
        expected.every((id) => plan.tasks.some((t) => t.profile === id)),
      'DENIED',
    );
    const tasks = plan.tasks.map((t) =>
      t.profile === scope.primary ? { ...t, objective: goal.objective, criteria: goal.criteria } : t,
    );
    db.put('work.approved', goal.requirement, scopeFingerprint(scope));
    db.put('work.plan', plan.id, {
      goalId: goal.id,
      revision: goal.revision,
      scope,
      proposed: fingerprint(plan.tasks),
      committed: fingerprint(tasks),
    } satisfies Binding);
    return tasks;
  }
  function binding(t: Task) {
    const goal = db.need<Goal>('goal', t.goalId);
    const b = db.need<Binding>('work.plan', t.planId);
    ensure(
      b.goalId === goal.id &&
        b.revision === goal.revision &&
        t.goalRevision === b.revision &&
        (t.profile === b.scope.primary || b.scope.advisors.includes(t.profile)) &&
        (t.profile !== b.scope.primary || (t.objective === goal.objective && t.criteria === goal.criteria)),
      'STALE',
    );
    return { goal, scope: b.scope };
  }
  function allowed(t: Task, budget?: Budget) {
    try {
      const { goal, scope } = binding(t);
      const access = current(goal);
      if (
        !access.authorized ||
        scope.environment !== access.environment ||
        scope.environment !== validator.environment ||
        scopeFingerprint(scope) !== scopeFingerprint(read(goal))
      )
        return false;
      if (budget && t.profile === scope.primary && !t.assignment) {
        // Already assigned advisors consumed their own request or hold their own reservation.
        const reserved = db
          .list<Task>('task')
          .filter((row) => row.planId === t.planId && row.assignment && scope.advisors.includes(row.profile));
        const caps = profiles.find((p) => p.id === t.profile)?.capabilities;
        ensure(caps, 'PROFILE');
        return assessScope(
          { ...scope, advisors: scope.advisors.filter((id) => !reserved.some((row) => row.profile === id)) },
          {
            ...budget,
            ...access,
            planning: false,
            capabilities: caps,
            remainingMs: Math.max(0, goal.deadline - now()),
          },
        ).fits;
      }
      return true;
    } catch {
      return false;
    }
  }
  function beforeStart(t: Task, h: Handle) {
    const { goal, scope } = binding(t);
    const access = current(goal);
    const cap = workerBudget(h);
    if (t.profile !== scope.primary) {
      ensure(access.requests > 0 && cap.steps > 0, 'BUDGET');
      return;
    }
    const profile = profiles.find((p) => p.id === scope.primary);
    ensure(
      profile &&
        assessScope(
          { ...scope, advisors: [] },
          {
            ...cap,
            ...access,
            planning: false,
            capabilities: profile.capabilities,
            remainingMs: Math.max(0, goal.deadline - now()),
          },
        ).fits,
      'BUDGET',
    );
  }
  function maySummarize(s: Dispatch, goal: Goal, plan: Plan) {
    const { scope } = db.need<Binding>('work.plan', plan.id);
    const access = current(goal);
    ensure(
      scope.optionalRequests > 0 &&
        access.authorized &&
        access.requests > 0 &&
        !db
          .list<{ goalId: string; unknown?: boolean; used?: Budget }>('meter')
          .some((m) => m.goalId === goal.id && (!m.used || m.unknown)) &&
        s.reg
          .listTasks(goal.id)
          .filter((t) => t.planId === plan.id)
          .every(
            (t) =>
              t.assignment &&
              !receipt(db.need<Allocation>('allocation', t.assignment)).facts.usage.total.unknown,
          ),
      'DENIED',
    );
  }
  function capture(a: Allocation, t: Task, h: Handle, r: Observation, live: boolean) {
    const facts = workerFacts(h);
    ensure(
      facts.runId === a.runId &&
        facts.runId === r.id &&
        facts.state === r.state &&
        facts.usage.total.tokens === r.usage.tokens &&
        facts.usage.total.costMicros === r.usage.costMicros &&
        facts.usage.total.unknown === r.usage.unknown,
      'STALE',
    );
    const entry: Receipt = { assignment: a.id, generation: a.generation, contract: a.contract.digest, facts };
    if (!live) entry.issue = 'revoked';
    else {
      const { scope } = binding(t);
      if (t.profile === scope.primary) {
        try {
          const verified = module
            ? captureProgress(module.snapshot(structuredClone(a)), scope, facts, modules.matchedProgress)
            : captureProgress(source.snapshot(structuredClone(a)), scope, facts, matchedProgress);
          entry.snapshot = verified.snapshot;
          entry.progress = verified.progress;
        } catch {
          entry.issue = 'unavailable';
        }
      }
    }
    return () => db.put('work.receipt', a.id, entry);
  }
  function receipt(a: Allocation) {
    const item = db.need<Receipt>('work.receipt', a.id);
    ensure(
      item.assignment === a.id &&
        item.contract === a.contract.digest &&
        item.generation === a.generation &&
        item.facts.runId === a.runId,
      'STALE',
    );
    return item;
  }
  function confirm(t: Task) {
    ensure(t.assignment && t.state === 'verifying', 'STALE');
    const a = db.need<Allocation>('allocation', t.assignment);
    const entry = receipt(a);
    if (entry.snapshot)
      ensure(
        snapshotFingerprint((module ?? source).snapshot(structuredClone(a))) === entry.snapshot,
        'STALE',
      );
  }
  // A locally rejected edit has no operation to prove. Keep every attempt
  // for accounting and audit, and only project the executed operations once
  // the bound work snapshot proves all targets and the final check.
  function forValidation(t: Task, a: Allocation, all: Observation['operations']) {
    const entry = receipt(a);
    const { scope } = binding(t);
    if (
      scope.mode !== 'change' ||
      t.profile !== scope.primary ||
      entry.issue ||
      !entry.progress?.complete ||
      !entry.snapshot ||
      entry.facts.unlinked.length
    )
      return all;
    return correctedReceipts(scope, entry.facts, all);
  }
  const guarded: Validator = {
    ...validator,
    verify(input) {
      const { allocation: a, task } = input;
      const entry = receipt(a),
        { scope } = binding(task);
      const result = validator.verify(structuredClone(input));
      const valid =
        result.valid &&
        !entry.issue &&
        !input.output.requests.length &&
        (task.profile !== scope.primary || !!entry.progress?.complete);
      return { ...result, valid };
    },
  };
  executionReceipts.set(guarded, forValidation);
  function describe(s: Dispatch, valid: (t: Task) => boolean, goalId: string) {
    const goal = s.reg.getGoal(goalId),
      plan = s.reg.getPlan(goalId);
    ensure(plan && plan.goalRevision === goal.revision, 'STALE');
    const b = db.need<Binding>('work.plan', plan.id);
    ensure(
      b.goalId === goal.id && b.revision === goal.revision && fingerprint(plan.tasks) === b.committed,
      'STALE',
    );
    const tasks = s.reg.listTasks(goalId).filter((t) => t.planId === plan.id);
    const rows = tasks.map((t) => {
      const a = t.assignment && db.need<Allocation>('allocation', t.assignment);
      const entry = a && a.state === 'settled' ? receipt(a) : undefined;
      const decision = db.get<Acceptance>('acceptance', t.id);
      const accepted = t.state === 'completed' && valid(t);
      return {
        task: t.id,
        profile: t.profile,
        state: t.state,
        generation: t.generation,
        accepted,
        ...(a ? { assignment: a.id, contract: a.contract.digest } : {}),
        ...(t.reason ? { reason: t.reason } : {}),
        ...(entry ? { receipt: entry } : {}),
        ...(decision ? { decision: decision.id, evidence: decision.evidence } : {}),
      };
    });
    const primary = rows.find((t) => t.profile === b.scope.primary);
    ensure(primary, 'CORRUPT');
    const progress = primary.receipt?.progress;
    const review = rows.some(
      (t) =>
        t.state === 'waiting-review' ||
        t.receipt?.issue === 'unavailable' ||
        (t.state === 'verifying' && db.get('alert', t.task) === 'validation'),
    );
    const failed = rows.some(
      (t) => ['failed', 'cancelled', 'replanning'].includes(t.state) || t.receipt?.issue === 'revoked',
    );
    const complete = !!progress?.complete && goal.state === 'completed' && rows.every((t) => t.accepted);
    const state: 'review' | 'completed' | 'invalidated' | 'failed' | 'partial' | 'pending' = review
      ? 'review'
      : complete
        ? 'completed'
        : goal.state === 'completed'
          ? 'invalidated'
          : failed
            ? progress?.changed.length
              ? 'partial'
              : 'failed'
            : 'pending';
    const answerId = fingerprint([
      'work.answer',
      goal.id,
      goal.revision,
      plan.id,
      plan.revision,
      rows.map((r) => r.generation),
    ]);
    const answer = db.get<string>('work.answer', answerId);
    return {
      answerId,
      goalId,
      goalRevision: goal.revision,
      planId: plan.id,
      planRevision: plan.revision,
      proposed: b.proposed,
      committed: b.committed,
      scope: scopeFingerprint(b.scope),
      state,
      rows,
      ...(progress ? { progress } : {}),
      ...(answer && state !== 'invalidated' ? { answer } : {}),
      ...(state === 'review'
        ? { notice: '执行回执或候选证据不完整，正在等待原操作核查。' }
        : state === 'invalidated'
          ? { notice: '原验收证据或授权已失效，请重新核查。' }
          : {}),
    };
  }
  function finish(s: Dispatch, valid: (t: Task) => boolean) {
    for (const plan of db.list<Omit<Plan, 'tasks'>>('plan')) {
      const g = s.reg.getGoal(plan.goalId);
      if (g.revision !== plan.goalRevision || s.pending().some((a) => a.contract.planId === plan.id))
        continue;
      const v = describe(s, valid, g.id);
      if (
        v.answer ||
        !['completed', 'failed', 'partial', 'review'].includes(v.state) ||
        v.rows.some((r) => r.state === 'verifying')
      )
        continue;
      const p = v.progress;
      const answer = [
        v.state === 'review'
          ? v.notice
          : v.state === 'completed'
            ? '任务已通过验收。'
            : v.state === 'partial'
              ? '任务仅完成一部分，尚未通过验收。'
              : '任务未完成。',
        p?.changed.length ? '候选中已改动 ' + p.changed.join('、') + '。' : '',
        p?.observed.length ? '已读取 ' + p.observed.join('、') + '。' : '',
        p?.remaining.length ? '仍需处理 ' + p.remaining.join('、') + '。' : '',
        p?.passed.length ? '已通过 ' + p.passed.join('、') + '。' : '',
        p?.failed.length ? '检查失败 ' + p.failed.join('、') + '。' : '',
        p?.missing.length ? '缺少当前候选的检查 ' + p.missing.join('、') + '。' : '',
        p?.uncovered.length ? '检查未覆盖 ' + p.uncovered.join('、') + '。' : '',
        v.rows.some((r) => r.reason === 'invalid-report') ? 'Worker 的回报格式无效。' : '',
        v.rows.some((r) => r.reason === 'worker-budget') ? 'Worker 实际可用额度不足，未启动执行。' : '',
        v.rows.some((r) => r.reason === 'budget-exhausted')
          ? 'Worker 已达到本次任务的额度，未通过验收。'
          : '',
        v.rows.some((r) => r.receipt?.facts.calls.some((c) => c.state === 'not-submitted'))
          ? '部分工具请求未通过提交前检查。'
          : '',
        v.rows.some((r) => r.receipt?.issue === 'revoked') ? '授权或目标已失效。' : '',
        v.rows.some((r) => r.receipt?.facts.usage.total.unknown) ? '部分用量待核查。' : '',
      ].join('');
      db.command(owner, v.answerId, ['answer', g.id, plan.id, v.answerId], (emit) => {
        db.put('work.answer', v.answerId, answer);
        emit('GoalAnswered', g.id, g.revision);
        return true;
      });
    }
  }
  return {
    preflight,
    prepare,
    allowed,
    beforeStart,
    maySummarize,
    capture,
    confirm,
    guarded,
    describe,
    finish,
  };
}
export const results = new WeakMap<
  object,
  (goalId: string) => ReturnType<ReturnType<typeof workStore>['describe']>
>();

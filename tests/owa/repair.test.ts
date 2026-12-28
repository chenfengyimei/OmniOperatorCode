import { expect, it } from 'vitest';
import { openStore } from '@omnioperator/project-store';
import { move, repair, scheduler, type OwaCapacity } from '@omnioperator/owa-core';
import { openProject } from '@omnioperator/owa-composition';
import { control } from '@omnioperator/owa-composition/control-v1';
import { budget, project, proposal, spec } from './common.js';
import { agents, cap, output, profiles } from './agents.js';
import { options, until } from './system.js';

function rejected(capacity: Partial<OwaCapacity>, objective = 'verify', effect = 'none', unknown = false) {
  const db = openStore(project);
  const s = scheduler(
    db,
    profiles,
    budget,
    () => ({ budget: { ...cap, tools: 1 }, policies: [], contracts: [], relations: [], reasons: [] }),
    undefined,
    undefined,
    undefined,
    capacity,
  );
  const goal = s.reg.createGoal('goal', spec);
  s.reg.commitPlan('plan', goal.id, 1, 0, [{ ...proposal('a'), objective }]);
  const a = s.reserve();
  if (!a) throw Error('no Worker');
  s.start(a.id, 'worker');
  const verifying = s.report(a.id, {
    runId: 'worker',
    state: 'completed',
    step: 1,
    answer: JSON.stringify({ ...output, remaining: ['test'] }),
    usage: { tokens: 1, costMicros: 1, unknown },
    operations: [{ key: 'test', state: 'settled', result: { effect, status: 'ok' } }],
  });
  // Mirror a negative, independent acceptance decision. The allocation,
  // original usage, receipts, task and plan come from the real scheduler.
  const task = db.command(db.owner, 'reject', ['reject', a.id], (emit) => {
    db.put('continuous', goal.id, {
      goalId: goal.id,
      enabled: true,
      maxDepth: 32,
      maxAttempts: capacity.attempts || 65536,
      deadline: goal.deadline,
    });
    return s.reg.save(move(verifying, 'replanning', db.now()), emit);
  });
  return { db, s, task };
}
it.each([
  ['applied', false, 0],
  ['applied', false, 3],
  ['none', true, 0],
  ['none', true, 3],
  ['none', false, 1],
] as const)(
  'repair respects effect %s, unknown usage %s and explicit replan %i',
  (effect, unknown, replan) => {
    const { db, s, task } = rejected({ replan, attempts: replan === 1 ? 1 : 0 }, 'fix', effect, unknown);
    try {
      repair(db, s, task);
      expect(s.reg.getTask(task.id)).toMatchObject({ state: 'replanning', assignment: task.assignment });
      expect(s.reserve()).toBeUndefined();
      expect(db.list('intervention')).toHaveLength(1);
      const updated = s.reg.reprioritize('priority', task.id, task.revision, 'normal');
      repair(db, s, updated);
      expect(db.list('intervention')).toHaveLength(1);
    } finally {
      db.close();
    }
  },
);

it.each([0, 1])(
  'a settled no-effect repair keeps all 8192 code points of the objective for limit %i',
  (replan) => {
    const objective = 'a'.repeat(7999) + '🌳' + 'x'.repeat(191) + '终';
    const { db, s, task } = rejected({ replan }, objective);
    try {
      repair(db, s, task);
      const next = s.reserve();
      expect(next?.generation).toBe(2);
      expect(next?.contract.objective).toBe(objective);
      expect(s.reg.getTask(task.id).objective).toBe(objective);
      expect(db.list('intervention')).toEqual([]);
    } finally {
      db.close();
    }
  },
);

it('a configured replan count cannot turn an identical failed report into more calls', async () => {
  let calls = 0;
  const p = openProject(
    options({
      capacity: { replan: 3 },
      runtime: agents((id) => {
        if (id === 'main') return JSON.stringify([proposal('a')]);
        calls++;
        return JSON.stringify({ ...output, remaining: ['incomplete'] });
      }),
    }),
  );
  try {
    const c = p.connect();
    await c.submit('new', { kind: 'goal', text: spec.objective }, spec);
    await until(() => {
      const t = c.listTasks()[0];
      return !!t && control(p).explain(t.id).interventions.length > 0;
    });
    expect(calls).toBe(2);
    expect(p.allocations()).toHaveLength(2);
  } finally {
    await p.close();
  }
});

it('different no-effect reports may proceed to completion without stacking reminders', async () => {
  let calls = 0;
  const p = openProject(
    options({
      capacity: { replan: 2 },
      runtime: agents((id) => {
        if (id === 'main') return JSON.stringify([proposal('a')]);
        calls++;
        return JSON.stringify(calls === 3 ? output : { ...output, remaining: ['check-' + calls] });
      }),
    }),
  );
  try {
    const c = p.connect();
    const g = await c.submit('new', { kind: 'goal', text: spec.objective }, spec);
    await until(() => c.getGoal(g).state === 'completed');
    expect(calls).toBe(3);
    expect(c.listTasks()[0]?.objective.match(/Independent verification failed/g)).toHaveLength(1);
  } finally {
    await p.close();
  }
});

it('a stale repair snapshot cannot overwrite a newer task revision', () => {
  const { db, s, task } = rejected({ replan: 1 });
  try {
    const revised = s.reg.reprioritize('revised', task.id, task.revision, 'high');
    repair(db, s, task);
    expect(s.reg.getTask(task.id)).toEqual(revised);
    repair(db, s, revised);
    expect(s.reserve()?.generation).toBe(2);
  } finally {
    db.close();
  }
});

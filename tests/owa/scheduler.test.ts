import { it, expect } from 'vitest';
import { openStore } from '@omnioperator/project-store';
import { scheduler, mainAgent, order, route, select } from '@omnioperator/owa-core';
import { agents, cap, output, profiles } from './agents.js';
import { budget, project, proposal, spec } from './common.js';
const gate = () => ({ budget: cap, policies: [], contracts: [], relations: [], reasons: [] });
it('Main uses one isolated run to plan two actual RT14 assignments, both must still be verified', async () => {
  const db = openStore(project),
    rt = agents(),
    s = scheduler(db, profiles, budget, gate);
  try {
    const g = s.reg.createGoal('goal', spec),
      main = mainAgent(db, s, profiles, cap, rt.main);
    const plan = await main.plan('make', g.id);
    expect(route(plan.tasks).mode).toBe('delegation');
    const handles = [1, 2].map(() => {
      const a = s.reserve();
      if (!a) throw Error('missing');
      const h = rt.open(a.contract, s.reg.getTask(a.taskId).profile);
      s.start(a.id, h.run);
      h.activate();
      return { a, h };
    });
    expect(s.reserve()).toBeUndefined();
    const second = s.reg.createGoal('other', spec);
    expect(second.id).not.toBe(g.id);
    for (const { a, h } of handles) {
      const r = await h.idle();
      if (!r) throw Error('missing');
      const report = { ...r, runId: r.id };
      expect(s.report(a.id, report).state).toBe('verifying');
      expect(() => s.report(a.id, report)).toThrow('STALE');
      await h.release();
    }
    expect(s.accounts.usage().tokens).toBe(36);
  } finally {
    await rt.close();
    db.close();
  }
});
it('F03 interrupted reservation retains workspace and budget after assignment', () => {
  const db = openStore(project),
    s = scheduler(db, profiles, cap, gate);
  const g = s.reg.createGoal('goal', spec);
  s.reg.commitPlan('make', g.id, 1, 0, [proposal('a'), proposal('b')]);
  const first = s.reserve();
  expect(first).toBeDefined();
  expect(s.reserve()).toBeUndefined();
  expect(s.accounts.usage()).toEqual(cap);
  expect(select(profiles, 'fixture', ['forbidden'], [], 'wsa')).toBeUndefined();
  const tasks = s.reg.listTasks();
  expect(order(tasks, [g], Date.now()).length).toBe(2);
  db.close();
});
it('malformed Main output gets exactly two bounded corrections', async () => {
  let calls = 0;
  const rt = agents(() => {
      calls++;
      return '[]';
    }),
    db = openStore(project),
    s = scheduler(db, profiles, budget, gate);
  try {
    const g = s.reg.createGoal('goal', spec);
    await expect(mainAgent(db, s, profiles, cap, rt.main).plan('make', g.id)).rejects.toThrow(
      'PLAN_REJECTED',
    );
    expect(calls).toBe(3);
    expect(s.reg.listTasks()).toEqual([]);
  } finally {
    await rt.close();
    db.close();
  }
});
it('a malformed late planning response cannot block an updated goal', async () => {
  const db = openStore(project);
  const s = scheduler(db, profiles, budget, gate);
  try {
    const g = s.reg.createGoal('old', spec);
    let n = 0;
    const planner = mainAgent(db, s, profiles, cap, async () => {
      if (++n === 3) s.reg.reviseGoal('next', g.id, 1, { ...spec, objective: 'current' });
      return {
        state: 'completed',
        step: 1,
        answer: '{',
        usage: { tokens: 1, costMicros: 1, unknown: false },
        operations: [],
      };
    });
    await expect(planner.plan('plan', g.id)).rejects.toThrow('STALE');
    expect(s.reg.getGoal(g.id)).toMatchObject({ revision: 2, objective: 'current', state: 'planning' });
    expect(s.reg.listTasks()).toEqual([]);
  } finally {
    db.close();
  }
});
it.each([
  [false, false, 'failed', 'no-progress'],
  [true, false, 'failed', 'runtime'],
  [false, true, 'waiting-review', 'unsettled'],
] as const)(
  'preserves a stopped worker reason only after settlement (usage unknown %s, effect unknown %s)',
  (unknown, ambiguous, state, reason) => {
    const db = openStore(project);
    try {
      const s = scheduler(db, profiles, budget, () => ({ ...gate(), budget: { ...cap, tools: 1 } }));
      const goal = s.reg.createGoal('goal', spec);
      s.reg.commitPlan('plan', goal.id, 1, 0, [proposal('a')]);
      const a = s.reserve();
      if (!a) throw Error('allocation');
      s.start(a.id, 'worker');
      s.report(a.id, {
        runId: 'worker',
        state: 'failed',
        reason: 'NO_PROGRESS',
        step: 1,
        usage: { tokens: 5, costMicros: 1, unknown },
        operations: [
          { key: 'tool', state: 'settled', result: { status: 'ok', effect: ambiguous ? 'unknown' : 'none' } },
        ],
      });
      expect(s.reg.getTask(a.taskId)).toMatchObject({ state, reason, assignment: a.id });
    } finally {
      db.close();
    }
  },
);

it.each(['tokens', 'costMicros', 'steps', 'tools'] as const)(
  'a terminal %s overrun pays the real charge, releases its hold and cannot publish output',
  (dimension) => {
    const db = openStore(project);
    try {
      const s = scheduler(db, profiles, budget, gate);
      const g = s.reg.createGoal('goal', spec);
      s.reg.commitPlan('plan', g.id, 1, 0, [proposal('a')]);
      const a = s.reserve();
      if (!a) throw Error('allocation');
      s.start(a.id, 'worker');
      const used = { tokens: 1, costMicros: 1, steps: 1, tools: 0 };
      used[dimension] = cap[dimension] + 1;
      const report = {
        runId: 'worker',
        state: 'completed',
        step: used.steps,
        answer: JSON.stringify(output),
        usage: { tokens: used.tokens, costMicros: used.costMicros, unknown: false },
        operations: used.tools
          ? [{ key: 'excess', state: 'settled', result: { status: 'ok', effect: 'applied' } }]
          : [],
      };
      let published = 0;
      const publish = () => {
        published++;
      };
      if (used.tools) {
        const unknown = { ...report, operations: [{ key: 'excess', state: 'sent' }] };
        expect(s.report(a.id, unknown, publish).state).toBe('waiting-review');
        expect(s.accounts.usage()).toEqual(cap);
        expect(published).toBe(0);
      }
      expect(s.report(a.id, report, publish)).toMatchObject({ state: 'failed', reason: 'budget-exhausted' });
      expect(() => s.report(a.id, report, publish)).toThrow('STALE');
      expect(published).toBe(1);
      expect(s.pending()).toEqual([]);
      expect(db.get('output', a.id)).toBeUndefined();
      expect(db.get('receipts', a.id)).toEqual(report.operations);
      expect(s.accounts.usage()).toEqual(used);
    } finally {
      db.close();
    }
  },
);

it('an over-budget Main reply is charged once and cannot be read as a successful plan', async () => {
  const db = openStore(project);
  try {
    const s = scheduler(db, profiles, budget, gate);
    let sent = 0;
    const main = mainAgent(db, s, profiles, cap, async () => {
      sent++;
      return {
        state: 'completed',
        step: 1,
        answer: 'ignored',
        operations: [],
        usage: { tokens: cap.tokens + 1, costMicros: 1, unknown: false },
      };
    });
    for (let i = 0; i < 2; i++) {
      await expect(main.ask('same', 'hello', spec.deadline)).rejects.toThrow('BUDGET');
      expect(s.accounts.usage()).toEqual({ tokens: cap.tokens + 1, costMicros: 1, steps: 1, tools: 0 });
    }
    expect(sent).toBe(1);
  } finally {
    db.close();
  }
});

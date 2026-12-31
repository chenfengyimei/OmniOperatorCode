import { expect, it } from 'vitest';
import { openProject } from '@omnioperator/owa-composition';
import { resolveCapacity } from '@omnioperator/owa-core';
import { control } from '@omnioperator/owa-composition/control-v1';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { gateway } from '@omnioperator/rt-gateway';
import { mock, answer, owner, definition, price, limits } from '../runtime/fixtures.js';
import { agents, output } from './agents.js';
import { proposal, spec, disk } from './common.js';
import { options, until } from './system.js';

it.each([undefined, 20 * 60_000])(
  'Main dispatch honours the consultation window %s and replays once',
  async (consultationMs) => {
    // Model the assignment arriving at RT four minutes after its submission.
    // The managed runtime checks the real wall clock against OWA's deadline.
    const start = Date.now() - 4 * 60_000;
    const deadlines: number[] = [];
    const runtime = agents(() => 'completed');
    const host = openProject(
      options({
        autonomous: false,
        now: () => start,
        capacity: consultationMs ? { consultationMs } : {},
        runtime: {
          ...runtime,
          main(request) {
            deadlines.push(request.deadline);
            return runtime.main(request);
          },
        },
      }),
    );
    try {
      const client = host.connect();
      for (let i = 0; i < 2; i++)
        await expect(client.submit('slow', { kind: 'consult', text: 'review the plan' })).resolves.toBe(
          'completed',
        );
      expect(deadlines).toEqual([start + (consultationMs ?? 60 * 60_000)]);
      expect(host.usage().steps).toBe(1);
    } finally {
      await host.close();
    }
  },
);

it('rejects invalid consultation windows and keeps explicit short deadlines', () => {
  expect(resolveCapacity({ consultationMs: 100 }).consultationMs).toBe(100);
  for (const consultationMs of [-1, 0, 1.5, NaN, 3600001])
    expect(() => resolveCapacity({ consultationMs })).toThrow('CAPACITY');
});

it.each([0, 1, 4])(
  'a plan allows exactly %i structural corrections, with no extra call on replay',
  async (corrections) => {
    let calls = 0;
    const host = openProject(
      options({
        autonomous: false,
        capacity: { corrections },
        runtime: agents(() => {
          calls++;
          return '[]';
        }),
      }),
    );
    try {
      const c = host.connect();
      const g = c.createGoal('goal', spec);
      for (let i = 0; i < 2; i++) {
        await expect(host.plan('plan', g.id)).rejects.toThrow('PLAN_REJECTED');
        expect(c.getGoal(g.id).state).toBe('blocked');
        expect(calls).toBe(1 + corrections);
      }
      expect(host.usage().steps).toBe(1 + corrections);
    } finally {
      await host.close();
    }
  },
);
it('a valid fourth answer commits once and a bad replacement never blocks the active plan', async () => {
  let calls = 0;
  const host = openProject(
    options({
      autonomous: false,
      capacity: { corrections: 3 },
      runtime: agents(() => (++calls === 4 ? JSON.stringify([proposal('a')]) : '{}')),
    }),
  );
  try {
    const c = host.connect();
    const g = c.createGoal('goal', spec);
    const plan = await host.plan('plan', g.id);
    await expect(host.plan('other', g.id)).rejects.toThrow('PLAN_REJECTED');
    expect(calls).toBe(8);
    expect(c.getPlan(g.id)).toEqual(plan);
    expect(c.getGoal(g.id).state).toBe('active');
    await host.tick();
    expect(host.allocations()).toHaveLength(1);
  } finally {
    await host.close();
  }
});
it('a budget refusal does not ask for a different JSON shape or block the goal', async () => {
  let calls = 0;
  const host = openProject(
    options({
      autonomous: false,
      runtime: agents(() => {
        calls++;
        return JSON.stringify([proposal('a')]);
      }),
    }),
  );
  try {
    const c = host.connect();
    const g = c.createGoal('goal', { ...spec, budget: { ...spec.budget, steps: 2 } });
    await expect(host.plan('plan', g.id)).rejects.toThrow('BUDGET');
    expect(calls).toBe(1);
    expect(c.getGoal(g.id).state).toBe('planning');
    expect(c.listTasks()).toHaveLength(0);
  } finally {
    await host.close();
  }
});
it('only live interventions count, with the same limit after restart', async () => {
  const home = disk();
  const start = () => openProject(options({ ...home, autonomous: false, capacity: { interventions: 1 } }));
  let host = start();
  try {
    const c = host.connect();
    const g = c.createGoal('goal', spec);
    host.commitPlan('plan', g.id, 1, 0, [proposal('a')]);
    const t = c.listTasks()[0];
    if (!t) throw Error();
    const ask = (key: string) => host.connect().requestIntervention(key, t.id, t.revision, 'assist', key);
    for (let i = 0; i < 12; i++) {
      const active = ask('ask-' + i);
      if (i === 0) {
        await host.close();
        host = start();
      }
      expect(ask('ask-' + i).id).toBe(active.id);
      expect(() => ask('another')).toThrow('LIMIT');
      host.intervention.change('release-' + i, active.id, 'cancelled');
    }
    expect(ask('another').state).toBe('requested');
    expect(control(host).explain(t.id).interventions).toHaveLength(13);
  } finally {
    await host.close();
  }
});
const help = JSON.stringify({ kind: 'intervention', type: 'assist', reason: 'check contract' });
const work = JSON.stringify({ kind: 'work', task: proposal('b') });
it.each([{ tasks: 1, planTasks: 1 }, { depth: 1 }])(
  'Worker help fits even when task capacity is full (%o)',
  async (capacity) => {
    const host = openProject(
      options({
        capacity: { ...capacity, interventions: 1 },
        runtime: agents(() =>
          JSON.stringify({
            ...output,
            requests: [
              help,
              JSON.stringify({ reason: 'check contract', kind: 'intervention', type: 'assist' }),
            ],
          }),
        ),
      }),
    );
    try {
      const c = host.connect();
      const g = c.createGoal('goal', spec);
      host.commitPlan('plan', g.id, 1, 0, [proposal('a')]);
      await until(() => control(host).health().alerts.length > 0 || c.getGoal(g.id).state === 'completed');
      const t = c.listTasks()[0];
      if (!t) throw Error();
      expect(t.state).toBe('completed');
      expect(c.listTasks()).toHaveLength(1);
      expect(control(host).explain(t.id).interventions).toMatchObject([
        { reason: 'check contract', initiator: t.assignment },
      ]);
      expect(() => c.requestIntervention('more', t.id, t.revision, 'human', 'more')).toThrow('LIMIT');
    } finally {
      await host.close();
    }
  },
);
it('a full plan cannot gain a child through a mixed request batch', async () => {
  const host = openProject(
    options({
      capacity: { planTasks: 1, tasks: 3 },
      runtime: agents((id) => JSON.stringify({ ...output, requests: id === 'a' ? [help, work] : [] })),
    }),
  );
  try {
    const c = host.connect();
    const g = c.createGoal('goal', spec);
    host.commitPlan('plan', g.id, 1, 0, [proposal('a')]);
    await until(() => control(host).health().alerts.length > 0 || c.listTasks().length > 1);
    expect(c.listTasks()).toHaveLength(1);
    const t = c.listTasks()[0];
    if (!t) throw Error();
    expect(control(host).explain(t.id).interventions).toHaveLength(0);
    expect(host.allocations()).toHaveLength(1);
    expect(c.getReport(g.id).acceptance).toHaveLength(0);
  } finally {
    await host.close();
  }
});
it('stall warnings observe project heartbeat periods and clear on measured progress', async () => {
  const pending = Promise.withResolvers<void>();
  let now = Date.now();
  let sent = false;
  const runtime = runtimeAdapter({ memory: true }, (id) => ({
    id,
    identity: owner,
    bindings: [],
    config: { definition, price, limits },
    gateway: gateway(
      mock(async () => {
        sent = true;
        await pending.promise;
        return answer(JSON.stringify(output));
      }),
      { binding: 'stall', allow: () => true },
    ),
  }));
  const host = openProject(options({ runtime, now: () => now, capacity: { stalls: 2 }, autonomous: false }));
  try {
    const c = host.connect();
    const g = c.createGoal('goal', spec);
    host.commitPlan('plan', g.id, 1, 0, [proposal('a')]);
    await host.tick();
    await until(() => sent);
    await host.tick();
    now += 9999;
    for (let n = 0; n < 8; n++) await host.tick();
    expect(control(host).health().alerts).toEqual([]);
    now++;
    await host.tick();
    await host.tick();
    expect(control(host).health().alerts).toEqual(['stalled']);
    pending.resolve();
    await until(() => !!host.allocations().some((a) => host.observe(a.id)?.state === 'completed'));
    await host.tick();
    expect(control(host).health().alerts).toEqual([]);
    expect(c.getGoal(g.id).state).toBe('completed');
  } finally {
    pending.resolve();
    await host.close();
  }
});

it.each(['worker', 'repair'] as const)(
  'a blocked %s intervention resumes when a client slot is released',
  async (source) => {
    const host = openProject(
      options({
        capacity: { interventions: 1, attempts: 1 },
        runtime: agents((profile) => {
          if (profile === 'main') return JSON.stringify([proposal('a')]);
          return JSON.stringify(
            source === 'worker' ? { ...output, requests: [help] } : { ...output, remaining: ['incomplete'] },
          );
        }),
      }),
    );
    try {
      const c = host.connect();
      let hold = '';
      c.subscribe(c.inspect().sequence, (e) => {
        if (e.kind !== 'task-assigned' || hold) return;
        const t = c.listTasks()[0];
        if (!t) throw Error('task');
        hold = c.requestIntervention('hold', t.id, t.revision, 'assist', 'client').id;
      });
      const g = await c.submit('new', { kind: 'goal', text: spec.objective }, spec);
      await until(() => control(host).health().alerts.length > 0);
      const t = c.listTasks(g)[0];
      if (!t) throw Error('task');
      const cases = () => control(host).explain(t.id).interventions;
      expect(cases()).toHaveLength(1);
      expect(cases()[0]?.id).toBe(hold);
      host.intervention.change('cancel', hold, 'cancelled');
      await until(() => cases().length === 2);
      expect(cases().find((i) => i.id !== hold)?.reason).toBe(
        source === 'worker' ? 'check contract' : 'verification',
      );
      expect(control(host).health().alerts).toEqual([]);
      expect(c.explainTask(t.id).every((v) => typeof v === 'string')).toBe(true);
      expect(host.allocations()).toHaveLength(1);
      expect(c.getGoal(g).state).toBe(source === 'worker' ? 'completed' : 'active');
    } finally {
      await host.close();
    }
  },
);

it('a corrected plan replays the accepted answer after restart, even when the new setting is lower', async () => {
  const home = disk();
  let calls = 0;
  const start = (corrections: number) =>
    openProject(
      options({
        ...home,
        capacity: { corrections },
        autonomous: false,
        runtime: agents(() => (++calls === 3 ? JSON.stringify([proposal('a')]) : '[]')),
      }),
    );
  let host = start(2);
  try {
    const g = host.connect().createGoal('goal', spec);
    const plan = await host.plan('plan', g.id);
    await expect(host.plan('plan', g.id)).resolves.toEqual(plan);
    await host.close();
    host = start(0);
    await expect(host.plan('plan', g.id)).resolves.toEqual(plan);
    expect(calls).toBe(3);
    expect(host.connect().getPlanHistory(g.id)).toHaveLength(1);
  } finally {
    await host.close();
  }
});
it('a superseded planning request makes no model call after an earlier consultation', async () => {
  const wait = Promise.withResolvers<string>();
  let calls = 0;
  const runtime = agents();
  const host = openProject(
    options({
      autonomous: false,
      runtime: {
        ...runtime,
        async main(r) {
          calls++;
          const text = calls === 1 ? await wait.promise : JSON.stringify([proposal('a')]);
          return { ...(await runtime.main(r)), answer: text };
        },
      },
    }),
  );
  try {
    const c = host.connect();
    const g = c.createGoal('goal', spec);
    const first = c.submit('first', { kind: 'consult', text: 'waiting' });
    await until(() => calls === 1);
    const stale = host.plan('stale', g.id);
    const current = host.commitPlan('current', g.id, 1, 0, [proposal('b')]);
    wait.resolve('ok');
    await first;
    await expect(stale).rejects.toThrow('STALE');
    expect(calls).toBe(1);
    expect(c.getPlan(g.id)).toEqual(current);
    expect(host.usage(g.id).steps).toBe(0);
  } finally {
    wait.resolve('done');
    await host.close();
  }
});

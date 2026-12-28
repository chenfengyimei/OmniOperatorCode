import { expect, it } from 'vitest';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { openProject } from '@omnioperator/owa-composition';
import { gateway } from '@omnioperator/rt-gateway';
import { answer, calls, definition, limits, mock, owner, price, settled, tool } from '../runtime/fixtures.js';
import { cap, profiles, output } from './agents.js';
import { proposal, spec } from './common.js';
import { options, until } from './system.js';

const done = () => answer(JSON.stringify(output));
const wait = () => Promise.withResolvers<void>();

it('the last Worker slot does not block Main or strand a consultation reservation', async () => {
  const start = wait(),
    finish = wait();
  const seen: string[] = [];
  const runtime = runtimeAdapter({ memory: true, maxWorkers: 1 }, (id, profile) => ({
    id,
    identity: owner,
    config: { definition, limits, price },
    bindings: [],
    gateway: gateway(
      mock(async () => {
        seen.push(profile);
        if (profile === 'main') return answer('still available');
        start.resolve();
        await finish.promise;
        return done();
      }),
      { binding: profile, allow: () => true },
    ),
  }));
  const p = openProject(options({ runtime, concurrency: 1 }));
  try {
    const c = p.connect(),
      g = c.createGoal('g', spec);
    p.commitPlan('plan', g.id, 1, 0, [proposal('a')]);
    await start.promise;
    const consult = () => c.submit('quick', { kind: 'consult', text: 'progress?' });
    expect(await consult()).toBe('still available');
    expect(await consult()).toBe('still available');
    expect(c.listTasks(g.id)[0]?.state).toBe('running');
    finish.resolve();
    await until(() => c.getGoal(g.id).state === 'completed');
    expect(seen).toEqual(['a', 'main']);
    expect(p.usage().tokens).toBe(24);
  } finally {
    finish.resolve();
    await p.close();
  }
});

it.each([undefined, 2])(
  'project and runtime use the same admission limit (runtime %s)',
  async (maxWorkers) => {
    const entered: string[] = [];
    const finish = wait();
    const runtime = runtimeAdapter({ memory: true, ...(maxWorkers && { maxWorkers }) }, (id, profile) => ({
      id,
      identity: owner,
      config: { definition, limits, price },
      bindings: [],
      gateway: gateway(
        mock(async () => {
          entered.push(profile);
          await finish.promise;
          return done();
        }),
        { binding: profile, allow: () => true },
      ),
    }));
    const jobs = ['a', 'b', 'c', 'd', 'e'];
    const template = profiles[0];
    if (!template) throw Error();
    const p = openProject(
      options({
        runtime,
        profiles: jobs.map((id) => ({ ...template, id, workspace: id })),
        budget: { ...spec.budget, steps: 32 },
      }),
    );
    try {
      const c = p.connect(),
        g = c.createGoal('g', { ...spec, budget: { ...spec.budget, steps: 32 } });
      p.commitPlan(
        'plan',
        g.id,
        1,
        0,
        jobs.map((id) => proposal(id)),
      );
      await until(
        () => entered.length === (maxWorkers ?? 5) || c.listTasks().some((t) => t.state === 'waiting-review'),
      );
      expect(c.listTasks().filter((t) => t.state === 'waiting-review')).toEqual([]);
      expect(entered).toHaveLength(maxWorkers ?? 5);
      expect(p.allocations()).toHaveLength(maxWorkers ?? 5);
      finish.resolve();
      await until(() => c.getGoal(g.id).state === 'completed');
      expect(entered.sort()).toEqual(jobs);
      expect(p.usage().tokens).toBe(60);
    } finally {
      finish.resolve();
      await p.close();
    }
  },
);

it('approval wakeups obey the narrower project limit and never resubmit the waiting operation', async () => {
  const started = wait(),
    finish = wait();
  const submits: string[] = [],
    decided: string[] = [];
  let approved = false,
    waiting: string | undefined;
  const runtime = runtimeAdapter({ memory: true, maxWorkers: 4 }, (id, profile, workspace) => ({
    id,
    identity: owner,
    config: { definition: { ...definition, tools: ['read'] }, limits, price },
    bindings: [
      {
        spec: tool,
        workspace,
        mode: 'read',
        identity: profile,
        port: {
          async submit(key, call) {
            submits.push(key);
            if (waiting) return settled(call);
            waiting = profile;
            return { state: 'waiting', operationId: 'op' };
          },
          async inspect(_, call) {
            return approved ? settled(call) : { state: 'waiting', operationId: 'op' };
          },
        },
      },
    ],
    gateway: gateway(
      mock(async (req) => {
        if (req.messages.at(-1)?.role !== 'tool') return calls('read');
        if (profile === waiting) {
          decided.push('approved');
          return done();
        }
        started.resolve();
        await finish.promise;
        decided.push('active');
        return done();
      }),
      { binding: profile, allow: () => true },
    ),
  }));
  const p = openProject(
    options({
      runtime,
      concurrency: 1,
      perRun: { ...cap, tools: 1 },
      profiles: profiles.map((profile) => ({ ...profile, capabilities: ['read'] })),
    }),
  );
  try {
    const c = p.connect(),
      g = c.createGoal('g', spec);
    p.commitPlan('plan', g.id, 1, 0, [proposal('a'), proposal('b')]);
    await started.promise;
    approved = true;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(decided).toEqual([]);
    finish.resolve();
    await until(() => c.getGoal(g.id).state === 'completed');
    expect(decided).toEqual(['active', 'approved']);
    expect(submits).toHaveLength(2);
    expect(new Set(submits).size).toBe(2);
    expect(p.usage()).toMatchObject({ tools: 2, tokens: 48 });
  } finally {
    finish.resolve();
    await p.close();
  }
});

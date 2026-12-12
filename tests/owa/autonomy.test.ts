import { it, expect } from 'vitest';
import { openProject } from '@omnioperator/owa-composition';
import { waitCycle } from '@omnioperator/owa-core';
import { options, until } from './system.js';
import { agents, output, profiles } from './agents.js';
import { proposal, spec } from './common.js';
it('B multi-level requests go through independent contracts, acceptance, and project scheduling', async () => {
  const rt = agents((id) => {
    if (id === 'main') return JSON.stringify([proposal('a')]);
    if (id === 'c') return JSON.stringify(output);
    return JSON.stringify({
      ...output,
      requests: [JSON.stringify({ kind: 'work', task: proposal(id === 'a' ? 'b' : 'c') })],
    });
  });
  const p = openProject(options({ runtime: rt }));
  try {
    const c = p.connect(),
      goal = await c.submit('new', { kind: 'goal', text: spec.objective }, spec);
    await until(() => c.getGoal(goal).state === 'completed');
    const tasks = c.listTasks();
    expect(tasks).toHaveLength(3);
    expect(p.allocations().filter((a) => a.parent)).toHaveLength(2);
    expect(new Set(p.allocations().map((a) => a.contract.workspace)).size).toBe(3);
    expect(c.getReport(goal).acceptance).toHaveLength(3);
    expect(p.usage().tokens).toBe(48);
  } finally {
    await p.close();
  }
});
it('H repeated verification failure escalates after no progress, never spends another model call', async () => {
  let requests = 0;
  const p = openProject(
    options({
      runtime: agents((id) => {
        requests++;
        return id === 'main'
          ? JSON.stringify([proposal('a')])
          : JSON.stringify({ ...output, remaining: ['incomplete'] });
      }),
    }),
  );
  try {
    const c = p.connect(),
      goal = await c.submit('new', { kind: 'goal', text: spec.objective }, spec);
    const events: string[] = [];
    c.subscribe(0, (e) => {
      events.push(e.kind);
    });
    await until(() => events.includes('intervention-requested'));
    for (let i = 0; i < 3; i++) await p.tick();
    expect(requests).toBe(3);
    expect(p.allocations().length).toBe(2);
    expect(c.getGoal(goal).state).not.toBe('completed');
  } finally {
    await p.close();
  }
});
it('denied proposals do not spawn a Worker, optional collaboration cycles never block tasks', async () => {
  const p = openProject(
    options({
      profiles: profiles.map((p) => ({ ...p, canPropose: false })),
      runtime: agents(() =>
        JSON.stringify({ ...output, requests: [JSON.stringify({ kind: 'work', task: proposal('b') })] }),
      ),
    }),
  );
  try {
    const c = p.connect(),
      g = c.createGoal('g', spec);
    p.commitPlan('make', g.id, 1, 0, [proposal('a'), proposal('b', ['a'])]);
    await until(() => c.listTasks().some((t) => t.state === 'verifying'));
    const d = {
      provider: 'b',
      consumer: 'a',
      object: 'api',
      relationship: 'r',
      required: 'accepted' as const,
      readiness: 'proposed' as const,
      version: '1.0.0',
      alternatives: [],
    };
    expect(waitCycle(c.listTasks(), [{ ...d, mode: 'hard' }], new Map())).toHaveLength(3);
    expect(waitCycle(c.listTasks(), [{ ...d, mode: 'soft' }], new Map())).toBeUndefined();
    expect(p.allocations()).toHaveLength(1);
  } finally {
    await p.close();
  }
});
it('idempotent consult across a clock change, pause and emergency stop block new work', async () => {
  let count = 0;
  const p = openProject(
    options({
      runtime: agents(() => {
        count++;
        return 'reply';
      }),
    }),
  );
  try {
    const c = p.connect(),
      input = { kind: 'consult' as const, text: 'hello' };
    await c.submit('s', input);
    await c.submit('s', input);
    expect(count).toBe(1);
    const g = c.createGoal('g', spec);
    p.commitPlan('make', g.id, 1, 0, [proposal('a')]);
    c.pause('hold', g.id, 1, 'goal');
    await p.tick();
    expect(p.allocations().length).toBe(0);
    p.stop('emergency');
    c.resume('resume', g.id, 1, 'goal');
    await p.tick();
    expect(p.allocations().length).toBe(0);
    await expect(c.submit('again', input)).rejects.toThrow('STOPPED');
  } finally {
    await p.close();
  }
});

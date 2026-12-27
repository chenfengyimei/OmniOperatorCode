import { it, expect } from 'vitest';
import { openProject, createOwaHost } from '@omnioperator/owa-composition';
import { validate } from '@omnioperator/ow-contracts';
import { watchdog } from '@omnioperator/owa-core';
import { agents, output, cap } from './agents.js';
import { options, until } from './system.js';
import { disk, proposal, spec } from './common.js';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
it('A E I direct Main, strict planning, independent host and detached client, no project crossover', async () => {
  const root = createOwaHost(),
    p = root.openProject(options()),
    q = root.openProject(options({ projectId: 'other' }));
  try {
    await p.ready;
    const a = p.connect(),
      b = q.connect(),
      x = p.connect();
    const seen: number[] = [];
    x.subscribe(0, (e) => {
      seen.push(validate('ow25', e).seq);
    });
    expect('arcs' in a).toBe(false);
    expect(await a.submit('consult', { kind: 'consult', text: 'explain' })).toBeTruthy();
    expect(p.allocations()).toHaveLength(0);
    const id = await a.openMainSession().submit('input', { kind: 'goal', text: spec.objective }, spec);
    a.close();
    expect(() => a.listTasks()).toThrow('CLOSED');
    expect(() => b.getGoal(id)).toThrow('NOT_FOUND');
    await until(() => x.getGoal(id).state === 'completed');
    expect(x.listTasks().every((t) => t.state === 'completed')).toBe(true);
    expect(x.getReport(id).acceptance).toHaveLength(2);
    expect(p.allocations()).toHaveLength(2);
    expect(seen.length).toBeGreaterThan(8);
    expect(p.connect().inspect().pending).toEqual([]);
    expect(q.usage().tokens).toBe(0);
  } finally {
    await root.close();
  }
});
it('G revocation between enqueue and consume defeats a cached delivery, verify digest on every read', async () => {
  const home = disk(),
    p = openProject(options({ ...home, capacity: { messageBytes: 4096, messages: 32 } }));
  try {
    const c = p.connect(),
      a = p.arcs('alice');
    for (const id of ['a', 'b'])
      a.registerSubject(id, { id, kind: 'workstream', projectId: home.projectId, owner: id });
    const r = a.proposeRelationship('rel', {
      source: 'a',
      target: 'b',
      types: ['collaboration'],
      direction: 'forward',
      scope: 'project',
      topics: [],
      obligations: [],
      contracts: [],
      from: 1,
      until: spec.deadline,
      policy: 'default',
    });
    a.activateRelationship('start', r.id, 1);
    const id = await c.submit('input', { kind: 'goal', text: spec.objective }, spec);
    await until(() => c.getGoal(id).state === 'completed');
    const t = c.listTasks(id).find((t) => t.profile === 'b'),
      source = c.listTasks(id).find((t) => t.profile === 'a');
    if (!t || !source) throw Error();
    const e = p.evidence().find((e) => c.getArtifact(e.artifact).taskId === source.id);
    if (!e) throw Error();
    const input = {
      taskId: t.id,
      relationship: r.id,
      to: 'b',
      body: 'see artifact',
      references: [e.artifact],
      until: spec.deadline,
      mode: 'queue-only' as const,
    };
    const port = {
      async send() {
        return 'kernel';
      },
      async receive() {
        return undefined;
      },
    };
    const first = p.messages.send('a', 'first', input);
    await p.messages.deliver(first, port);
    expect(p.messages.consume('b', first, 'kernel')?.body).toBe(input.body);
    expect(p.messages.consume('b', first, 'kernel')).toBeUndefined();
    expect(() => p.messages.send('a', 'long', { ...input, body: '字'.repeat(1400) })).toThrow();
    const second = p.messages.send('a', 'second', input);
    await p.messages.deliver(second, port);
    p.revoke('revoke', e.artifact);
    expect(() => p.messages.consume('b', second, 'kernel')).toThrow('DENIED');
    const other = p.evidence().find((i) => i.id !== e.id);
    if (!other) throw Error();
    writeFileSync(join(home.directory, 'artifacts', other.digest), 'tamper');
    expect(() => c.getArtifact(other.artifact)).toThrow('CORRUPT');
  } finally {
    await p.close();
  }
});
it('H no autonomous retries after exhaustion, simulated hours deduplicate stalls', async () => {
  let time = 0;
  const m = watchdog(() => time);
  const check = (s: string) => m.check('worker', s);
  expect(check('a')).toBe(false);
  time += 3600000;
  expect(check('a')).toBe(true);
  time += 3600000;
  expect(check('a')).toBe(false);
  expect(check('b')).toBe(false);
  expect(m.check('worker', 'b', true)).toBe(false);
  const p = openProject(options({ budget: cap }));
  try {
    const c = p.connect(),
      g = c.createGoal('new', spec);
    p.commitPlan('plan', g.id, 1, 0, [proposal('a')]);
    await until(() => c.getGoal(g.id).state === 'completed');
    const before = p.usage();
    await p.tick();
    await p.tick();
    expect(p.usage()).toEqual(before);
  } finally {
    await p.close();
  }
});
it('F09 F17 F19 repeat recovery preserves accepted result, usage, task id and does not infer again', async () => {
  const home = disk();
  let calls = 0;
  for (let i = 0; i < 3; i++) {
    const p = openProject(
      options({
        ...home,
        runtime: agents(
          () => {
            calls++;
            return JSON.stringify(output);
          },
          join(home.directory, 'runtime'),
        ),
      }),
    );
    try {
      await p.ready;
      const c = p.connect(),
        g = c.createGoal('g', spec);
      if (!i) p.commitPlan('plan', g.id, 1, 0, [proposal('a')]);
      await until(() => c.getGoal(g.id).state === 'completed');
      expect(c.checkpoint().generation).toBe(i + 1);
      expect(p.usage().tokens).toBe(12);
      expect(p.allocations().length).toBe(1);
    } finally {
      await p.close();
    }
  }
  expect(calls).toBe(1);
});
it('incomplete report never completes a task', async () => {
  const p = openProject(
    options({ runtime: agents(() => JSON.stringify({ ...output, remaining: ['work'] })) }),
  );
  try {
    const c = p.connect(),
      g = c.createGoal('g', spec);
    p.commitPlan('plan', g.id, 1, 0, [proposal('a')]);
    await until(() => c.listTasks()[0]?.state === 'replanning');
    expect(c.getGoal(g.id).state).not.toBe('completed');
  } finally {
    await p.close();
  }
});

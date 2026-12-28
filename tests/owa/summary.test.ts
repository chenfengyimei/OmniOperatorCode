import { expect, it } from 'vitest';
import { openStore } from '@omnioperator/project-store';
import { fingerprint, registry } from '@omnioperator/owa-core';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { openProject } from '@omnioperator/owa-composition';
import { gateway } from '@omnioperator/rt-gateway';
import { answer, definition, limits, mock, owner, price } from '../runtime/fixtures.js';
import { output } from './agents.js';
import { disk, proposal, spec } from './common.js';
import { options, until } from './system.js';

it('only a head is read for current-plan checks and an old full row can still be reopened', () => {
  const home = disk();
  let db = openStore(home);
  try {
    const reg = registry(db, db.owner, () => true);
    const g = reg.createGoal('goal', spec);
    const plan = reg.commitPlan('one', g.id, 1, 0, [proposal('a')]);
    expect(db.need('plan', g.id)).not.toHaveProperty('tasks');
    expect(reg.getPlan(g.id)).toEqual(plan);
    db.command(db.owner, 'old-format', ['converted'], (emit) => {
      db.put('plan', g.id, plan);
      emit('Converted', g.id);
    });
    db.checkpoint();
    db.close();
    db = openStore(home);
    const again = registry(db, db.owner, () => true);
    expect(again.getPlan(g.id)).toEqual(plan);
    const second = again.commitPlan('two', g.id, 1, 1, [proposal('b')]);
    expect(again.history(g.id)).toEqual([plan, second]);
    expect(again.getPlan(g.id)).toEqual(second);
    const old = again.listTasks().find((t) => t.planId === plan.id);
    if (!old) throw Error('missing task');
    expect(again.reasons(old)).toContain('stale');
    db.command(db.owner, 'corrupt', ['altered'], (emit) => {
      db.put('plan', g.id, { ...db.need<object>('plan', g.id), revision: 99 });
      emit('Altered', g.id);
    });
    expect(() => again.getPlan(g.id)).toThrow('CORRUPT');
  } finally {
    db.close();
  }
});

const cap = { tokens: 120000, costMicros: 50000, steps: 1, tools: 0 };
const budget = { tokens: 500000, costMicros: 500000, steps: 32, tools: 0 };
function setup(onMain: (text: string) => Promise<string>, window = cap.tokens) {
  const runtime = runtimeAdapter({ memory: true }, (id, profile) => ({
    id,
    identity: owner,
    bindings: [],
    config: {
      definition,
      limits: { ...limits, tokens: cap.tokens, window: profile === 'main' ? window : cap.tokens },
      price,
    },
    gateway: gateway(
      mock(async (req) => {
        const text = req.messages
          .filter((m) => m.role === 'user')
          .map((m) => m.content)
          .join('');
        return answer(profile === 'main' ? await onMain(text) : JSON.stringify(output));
      }),
      { binding: profile, allow: () => true },
    ),
  }));
  const p = openProject(options({ runtime, budget, perRun: cap }));
  const c = p.connect();
  const goal = c.createGoal('goal', { ...spec, budget, objective: '核实所有分工' });
  return { p, c, id: goal.id };
}

it('Main gets one bounded summary across multiple verified workstreams without losing the original facts', async () => {
  const requests: string[] = [];
  const { p, c, id } = setup(async (text) => {
    requests.push(text);
    return '全部核实完成';
  });
  try {
    const jobs = Array.from({ length: 12 }, (_, i) => ({
      ...proposal('task-' + i, [], ['a', 'b', 'c'][i % 3]),
      objective: '开始' + i + '🌲"\\'.repeat(2500) + '结尾' + i,
    }));
    p.commitPlan('tasks', id, 1, 0, jobs);
    await until(() => c.getGoal(id).state === 'completed');
    const before = c.getReport(id);
    expect(before.acceptance).toHaveLength(12);
    await expect(Promise.all([p.summarize('one', id), p.summarize('two', id)])).resolves.toEqual([
      '全部核实完成',
      '全部核实完成',
    ]);
    expect(requests).toHaveLength(1);
    const request = JSON.parse(requests[0] ?? '');
    const prompt = request.kind ? request : JSON.parse(request.objective);
    expect(prompt.kind).toBe('summary');
    expect(prompt.objective).toBe('核实所有分工');
    expect(prompt.coverage).toMatchObject({ total: 12, omitted: 0, abbreviated: 12, profiles: 3 });
    expect(prompt.verified).toHaveLength(12);
    const hashes = before.tasks.map((t) =>
      fingerprint([t.id, t.profile, t.objective, before.acceptance.find((a) => a.taskId === t.id)?.evidence]),
    );
    expect(prompt.coverage.digest).toBe(fingerprint(hashes));
    for (const t of before.tasks) {
      const row = prompt.verified.find((v: { task: string }) => v.task === t.id);
      expect(row).toMatchObject({
        profile: t.profile,
        evidence: before.acceptance.find((a) => a.taskId === t.id)?.evidence,
      });
      expect(row.objective).toContain(t.objective.slice(0, 4));
      expect(row.objective).toContain(t.objective.slice(-3));
    }
    expect(c.getReport(id)).toMatchObject({
      summary: '全部核实完成',
      tasks: before.tasks,
      acceptance: before.acceptance,
    });
    expect(c.getPlan(id)?.tasks).toEqual(jobs);
  } finally {
    await p.close();
  }
});

it.each(['queued', 'in-flight'] as const)(
  'invalidation while a summary is %s must not publish stale evidence',
  async (phase) => {
    const pending = Promise.withResolvers<string>();
    const calls: string[] = [];
    const { p, c, id } = setup(async (text) => {
      calls.push(text);
      return pending.promise;
    });
    try {
      p.commitPlan('tasks', id, 1, 0, [proposal('a')]);
      await until(() => c.getGoal(id).state === 'completed');
      const waiting =
        phase === 'queued' ? c.submit('earlier', { kind: 'consult', text: 'earlier' }) : undefined;
      if (waiting) await until(() => calls.length === 1);
      const result = p.summarize('summary', id);
      if (!waiting) await until(() => calls.length === 1);
      const item = p.evidence()[0];
      if (!item) throw Error('missing');
      p.revoke('revoke', item.artifact);
      pending.resolve('response');
      if (waiting) await waiting;
      await expect(result).rejects.toThrow('STALE');
      expect(calls).toHaveLength(1);
      expect(c.getReport(id).summary).toBeUndefined();
      expect(p.usage(id).steps).toBe(waiting ? 1 : 2);
    } finally {
      pending.resolve('end');
      await p.close();
    }
  },
);

it('a smaller Main window keeps a sample from every profile and declares omitted rows', async () => {
  const seen: string[] = [];
  const { p, c, id } = setup(async (text) => {
    seen.push(text);
    return '核实完成';
  }, 3600);
  try {
    const jobs = Array.from({ length: 9 }, (_, i) => ({
      ...proposal('row-' + i, [], ['a', 'b', 'c'][i % 3]),
      objective: '多语言🌲'.repeat(220),
    }));
    p.commitPlan('tasks', id, 1, 0, jobs);
    await until(() => c.getGoal(id).state === 'completed');
    expect(await p.summarize('review', id)).toBe('核实完成');
    expect(seen).toHaveLength(1);
    const request = JSON.parse(seen[0] ?? '');
    const prompt = request.kind ? request : JSON.parse(request.objective);
    expect(prompt.coverage.omitted).toBeGreaterThan(0);
    expect(prompt.verified.length + prompt.coverage.omitted).toBe(9);
    expect(new Set(prompt.verified.map((t: { profile: string }) => t.profile))).toEqual(
      new Set(['a', 'b', 'c']),
    );
    expect(c.getReport(id).acceptance).toHaveLength(9);
  } finally {
    await p.close();
  }
});

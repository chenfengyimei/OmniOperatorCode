import { expect, it } from 'vitest';
import { canonicalize, digest } from '@omnioperator/protocols';
import { openStore } from '@omnioperator/project-store';
import { validate as validateFrame } from '@omnioperator/ow-contracts';
import { validate } from '@omnioperator/ow-contracts/record-v1';
import { fingerprint, registry } from '@omnioperator/owa-core';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { openProject } from '@omnioperator/owa-composition';
import { gateway } from '@omnioperator/rt-gateway';
import { answer, definition, limits, mock, owner, price } from '../runtime/fixtures.js';
import { output } from './agents.js';
import { disk, proposal, spec } from './common.js';
import { options, until } from './system.js';

const large = '模块'.repeat(4095) + '🌲终';
const plan = (n: number) =>
  Array.from({ length: n }, (_, i) => proposal('work-' + i, i ? ['work-' + (i - 1)] : [], 'a'));
it('the full configured plan survives a checkpoint, restart and exact command replay', () => {
  const settings = disk();
  const items = plan(1024);
  const small = items.slice(0, 30);
  expect(digest('owa.v1', small)).toEqual({ ok: true, value: fingerprint(small) });
  expect(canonicalize(items).ok).toBe(false);
  let store = openStore(settings);
  try {
    const app = registry(store, store.owner, () => true);
    const g = app.createGoal('goal', spec);
    const first = app.commitPlan('make', g.id, 1, 0, items);
    expect(first.tasks).toHaveLength(1024);
    expect(app.workflow(first.id).tasks).toHaveLength(1024);
    const seq = store.tail();
    store.checkpoint();
    store.close();
    store = openStore(settings);
    const again = registry(store, store.owner, () => true);
    expect(again.commitPlan('make', g.id, 1, 0, items)).toEqual(first);
    expect(again.listTasks()).toHaveLength(1024);
    const diff = structuredClone(items);
    const last = diff.at(-1);
    if (!last) throw Error('missing task');
    last.objective = 'changed';
    expect(() => again.commitPlan('make', g.id, 1, 0, diff)).toThrow('KEY_CONFLICT');
    expect(fingerprint(diff)).not.toBe(fingerprint(items));
    expect(() => again.commitPlan('excess', g.id, 1, 1, plan(1025))).toThrow();
    expect(store.tail()).toBe(seq);
  } finally {
    store.close();
  }
});

it('long Unicode objectives survive Main planning, Worker dispatch, verification and one summary', async () => {
  const requests: { profile: string; message: string }[] = [];
  const job = { ...proposal('a'), objective: large };
  const runtime = runtimeAdapter({ memory: true }, (id, profile) => ({
    id,
    identity: owner,
    bindings: [],
    config: { definition, limits: { ...limits, window: 180000, tokens: 200000, output: 32000 }, price },
    gateway: gateway(
      mock((req) => {
        const message = req.messages
          .filter((m) => m.role === 'user')
          .map((m) => m.content)
          .join('');
        requests.push({ profile, message });
        return answer(
          profile === 'main'
            ? requests.length === 1
              ? JSON.stringify([job])
              : '项目已完成'
            : JSON.stringify(output),
        );
      }),
      { binding: profile, allow: () => true },
    ),
  }));
  const budget = { tokens: 800000, costMicros: 500000, steps: 12, tools: 0 };
  const p = openProject(
    options({ runtime, budget, perRun: { ...budget, tokens: 200000, costMicros: 100000, steps: 1 } }),
  );
  try {
    const c = p.connect();
    const g = c.createGoal('goal', { ...spec, objective: large, budget });
    await p.plan('plan', g.id);
    await until(() => c.getGoal(g.id).state === 'completed');
    expect(c.listTasks()[0]?.objective).toBe(large);
    expect(await p.summarize('report', g.id)).toBe('项目已完成');
    expect(await p.summarize('again', g.id)).toBe('项目已完成');
    expect(requests.map((r) => r.profile)).toEqual(['main', 'a', 'main']);
    for (const req of requests) expect(req.message.includes(large)).toBe(true);
    expect(c.getReport(g.id).acceptance).toHaveLength(1);
  } finally {
    await p.close();
  }
});

it('larger private records keep the external frame limits and reject invalid data without invoking accessors', () => {
  const item = { ...proposal('a'), objective: large };
  expect(canonicalize(item).ok).toBe(false);
  const packet = { id: 'p', goalId: 'g', revision: 1, goalRevision: 1, tasks: [item] };
  expect(() => validateFrame('ow06', packet)).toThrow('INVALID');
  expect(() => validate('ow06', packet, '2.0.0')).toThrow('VERSION');
  expect(validate('ow06', packet)).toEqual(packet);
  const calls: string[] = [];
  const accessor = Object.defineProperty({ ...item }, 'criteria', {
    get() {
      calls.push('access');
      return 'ok';
    },
    enumerable: true,
  });
  const sparse = plan(300);
  delete sparse[270];
  const alias = plan(300);
  Object.defineProperty(alias, 'extra', { value: true });
  for (const tasks of [
    [accessor],
    sparse,
    alias,
    [{ ...item, objective: large + 'x' }],
    [{ ...item, criteria: '\ud800' }],
    [{ ...item, criteria: () => {} }],
  ]) {
    expect(() => validate('ow06', { ...packet, tasks })).toThrow('INVALID');
  }
  expect(calls).toEqual([]);
});

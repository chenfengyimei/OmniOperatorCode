import { openStore } from '@omnioperator/project-store';
import { registry, graph, cycle, move, strictJson, resolveCapacity } from '@omnioperator/owa-core';
import { it, expect } from 'vitest';
import { disk, project, proposal, spec } from './common.js';
it('F01 F02 rollback projections, command and event together', () => {
  const store = openStore(project);
  try {
    expect(() =>
      store.command('alice', 'one', {}, (emit) => {
        store.put('task', 'bad', { x: 1 });
        emit('changed', 'bad');
        throw Error('interrupted');
      }),
    ).toThrow('interrupted');
    expect(store.tail()).toBe(0);
    expect(store.list('task')).toEqual([]);
    expect(() => store.put('task', 'bad', {})).toThrow('TRANSACTION');
  } finally {
    store.close();
  }
});
it('exclusive writer, cursor rewind, revision fencing, immutable history across restarts', async () => {
  const options = disk();
  let store = openStore(options);
  try {
    expect(() => openStore(options)).toThrow();
    const app = registry(store, 'alice', () => true),
      g = app.createGoal('one', spec);
    expect(app.createGoal('one', spec)).toEqual(g);
    expect(() => app.createGoal('one', { ...spec, criteria: 'new' })).toThrow('KEY_CONFLICT');
    const plan = app.commitPlan('plan', g.id, 1, 0, [proposal('a'), proposal('b', ['a'])]);
    const [a, b] = app.workflow(plan.id).tasks as [string, string];
    expect(app.reasons(app.getTask(b))).toEqual([a]);
    expect(() =>
      app.link(
        'cycle',
        { provider: b, consumer: a, mode: 'hard', alternatives: [], required: 'accepted' },
        app.getTask(a).revision,
      ),
    ).toThrow('CYCLE');
    expect(() => app.reprioritize('bad', a, 1, 'high')).toThrow('STALE');
    const after = store.tail();
    app.reviseGoal('two', g.id, 1, { ...spec, objective: 'new' });
    expect(app.getTask(a).state).toBe('cancelled');
    expect(() => move(app.getTask(a), 'ready', 1)).toThrow();
    store.checkpoint();
    store.close();
    expect(() => openStore({ ...options, projectId: 'other' })).toThrow('DENIED');
    store = openStore(options);
    const reader = registry(store, 'alice', () => true);
    expect(reader.requirement(reader.getRevision(g.id, 1).requirement).text).toBe('objective');
    expect(reader.getGoal(g.id).objective).toBe('new');
    expect(reader.reasons(reader.getTask(a))).toContain('stale');
    const seen: number[] = [];
    const off = store.subscribe(after, (e) => {
      seen.push(e.seq);
    });
    await new Promise((resolve) => setImmediate(resolve));
    off();
    expect(seen).toEqual(store.events(after).map((e) => e.seq));
  } finally {
    store.close();
  }
});
it('candidate graph refuses unauthorized profiles, missing references, tree and hard cycles atomically', () => {
  const store = openStore(project);
  const app = registry(store, 'alice', (p) => p.profile !== 'admin');
  const g = app.createGoal('new', spec);
  for (const items of [
    [proposal('a'), proposal('admin')],
    [proposal('a', ['unknown'])],
    [proposal('a', ['a'])],
    [{ ...proposal('a'), parent: 'a' }],
  ]) {
    expect(() => app.commitPlan('plan', g.id, 1, 0, items)).toThrow();
    expect(app.listTasks()).toHaveLength(0);
  }
  expect(() => strictJson('{"a":1,"a":2}')).toThrow();
  store.close();
});
it('generated DAGs and injected cycles, seed 553', () => {
  let seed = 553;
  for (let i = 2; i <= 64; i++) {
    const rows = Array.from({ length: i }, (_, n) => {
      seed = (seed * 16807) % 2147483647;
      return proposal('t' + n, n ? ['t' + (seed % n)] : []);
    });
    graph(rows);
    const waits = new Map(rows.map((p) => [p.local, p.requires]));
    waits.set('t0', ['t' + (i - 1)]);
    expect(cycle(waits)?.at(0)).toBe('t0');
  }
});
it('OWA capacity leaves room for large plans while retaining explicit safety ceilings', () => {
  const rows = Array.from({ length: 65 }, (_, n) => proposal('large-' + n, n ? ['large-' + (n - 1)] : []));
  expect(() => graph(rows)).not.toThrow();
  expect(resolveCapacity({ workers: 5, tasks: 8192 }).workers).toBe(5);
  expect(() => resolveCapacity({ workers: 65 })).toThrow('CAPACITY');
});

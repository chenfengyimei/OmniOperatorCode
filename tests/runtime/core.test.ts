import { test, expect } from 'vitest';
import { Instances } from '@omnioperator/rt-core';
import { definition, limits, price, owner } from './fixtures.ts';
const cfg = { definition, limits, price };
test('one startup per id, config and returned state isolated', async () => {
  const registry = new Instances();
  let starts = 0,
    stops = 0;
  const create = () =>
    registry.create('agent', owner, cfg, 'resources', {
      async start() {
        starts++;
      },
      async stop() {
        stops++;
      },
    });
  const [a, b] = await Promise.all([create(), create()]);
  expect(a).toBe(b);
  expect(starts).toBe(1);
  a.config.definition.tools.push('x');
  expect(b.config.definition.tools).toEqual([]);
  expect(() => registry.create('agent', owner, cfg, 'other')).toThrow('CONFLICT');
  await Promise.all([a.stop(), b.stop(), registry.close()]);
  expect(stops).toBe(1);
  expect(a.view().state).toBe('disposed');
  expect(create).toThrow('CLOSED');
});
test('failed setup releases the slot and cleans up', async () => {
  const r = new Instances();
  let stops = 0;
  await expect(
    r.create('a', owner, cfg, 'x', {
      async start() {
        throw Error('broken');
      },
      async stop() {
        stops++;
      },
    }),
  ).rejects.toThrow();
  expect(stops).toBe(1);
  expect((await r.create('a', owner, cfg, 'x')).view().state).toBe('active');
  await r.close();
});
test('close fences a starting instance', async () => {
  const r = new Instances(),
    begin = r.create('a', owner, cfg, 'x');
  await r.close();
  await expect(begin).rejects.toThrow('CLOSED');
});

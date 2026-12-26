import { modulePlan, routeInterface } from '@omnioperator/owa-composition/work-v2';
import { expect, test } from 'vitest';

const backend = { workerId: 'server', files: ['api', 'types'], requires: [] };
const frontend = { workerId: 'client', files: ['page'], requires: ['server'] };
const targets = ['api', 'page', 'types'];
test('each approved target has one owner and a dependency can refer to a later assignment', () => {
  const plan = modulePlan(targets, [frontend, backend]);
  expect(plan.map((item) => item.workerId)).toEqual(['server', 'client']);
  expect(routeInterface(plan, 'client', 'types')).toEqual({ from: 'client', to: 'server', target: 'types' });
  expect(() => routeInterface(plan, 'client', 'page')).toThrow();
  expect(() => routeInterface(plan, 'other', 'types')).toThrow();
  expect(() => routeInterface(plan, 'server', 'other')).toThrow();
});
test('aliased, omitted, extraneous, cyclic and ambiguous assignments are refused', () => {
  for (const bad of [
    { files: ['page', 'types'] },
    { files: [] },
    { files: ['page', 'other'] },
    { workerId: 'server' },
    { requires: ['client'] },
    { requires: ['other'] },
    { requires: ['server', 'server'] },
  ])
    expect(() => modulePlan(targets, [backend, { ...frontend, ...bad }])).toThrow();
  expect(() => modulePlan(targets, [{ ...backend, requires: ['client'] }, frontend])).toThrow();
  expect(() => modulePlan([...targets, 'page'], [backend, frontend])).toThrow();
});

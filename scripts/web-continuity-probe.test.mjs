import assert from 'node:assert/strict';
import { clockBounds, probeRoutes } from './web-continuity-probe.mjs';

// A wall read rounded to a different tick can give disjoint point estimates.
const samples = [
  [1, 1],
  [2, 2],
  [0, 3],
  [1, 2],
  [1, 3],
];
assert.deepEqual(clockBounds(samples), { samples, low: 0, high: 3 });
for (const invalid of [
  [5, 5],
  [-5, -4],
  [2, 1],
]) {
  assert.throws(() => clockBounds([invalid, ...samples.slice(1)]));
}
assert.throws(() => clockBounds([[-3, -3], [3, 3], ...samples.slice(2)]));

const errors = [];
const { observe, finish, routeFor } = probeRoutes(errors);
const page = {};
const origin = 'http://127.0.0.1:4231';
const route = routeFor(page, origin);
const calls = [];
const request = (path) => ({
  request: () => ({ url: () => path }),
  async continue() {
    calls.push('continue');
  },
  async abort() {
    calls.push('abort');
  },
});
const wb = request(origin + '/workbench/v1');
const release = Promise.withResolvers();
observe(page, async () => {
  await release.promise;
  calls.push('completed');
});
assert.throws(() => observe(page, () => {}));
await route(request('http://127.0.0.1:4232/workbench/v1'));
await route(request(origin + '/info'));
const held = route(wb);
const closing = finish(page).then(() => calls.push('finished'));
await route(wb);
assert.deepEqual(calls, ['abort', 'continue', 'continue']);
release.resolve();
await Promise.all([held, closing]);
assert.deepEqual(calls, ['abort', 'continue', 'continue', 'completed', 'finished']);

const fail = async () => {
  calls.push('error');
  throw Error('private header marker');
};
observe(page, fail);
await route({ ...wb, abort: fail });
await finish(page);
assert.deepEqual(calls.slice(5), ['error', 'error']);
assert.deepEqual(errors, ['unexpected origin', 'intercepted read failed', 'route closed']);

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clockBounds, probeRoutes, trackReads } from './web-continuity-probe.mjs';
import { trialBuild } from './web-trial-build.mjs';

// An unpacked current app must run all the same UI assertions as the source.
const dir = mkdtempSync(join(tmpdir(), 'web-trial-'));
try {
  const { builds } = JSON.parse(
    readFileSync(new URL('../docs/acceptance/web-candidate.json', import.meta.url)),
  );
  const pin = builds.R35['darwin-arm64'].web;
  const setBuild = (build) => writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ build }));
  setBuild(pin);
  assert.equal(trialBuild(dir, dir).archived, true);
  assert.equal(trialBuild(dir).archived, false);
  setBuild('0'.repeat(64));
  assert.equal(trialBuild(dir, dir).archived, false);
  setBuild(pin.slice(0, 12));
  assert.throws(() => trialBuild(dir, dir), /Invalid Web build digest/);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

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

const stream = { overlaps: 0, batches: 2, breaks: 1 };
const track = trackReads(stream);
const reply = { dispose() {} };
const respond = async (_, done) => done();
const first = Promise.withResolvers();
const second = Promise.withResolvers();
const handingOff = Promise.withResolvers();
const handedOff = Promise.withResolvers();
const one = track(
  1,
  () => first.promise,
  async (_, done) => {
    done();
    handedOff.resolve();
    await handingOff.promise;
  },
);
first.resolve(reply);
await handedOff.promise;
const two = track(2, () => second.promise, respond);
handingOff.resolve();
await one;
assert.equal(stream.overlaps, 0);
// Finishing the first callback must not mask the still outstanding second read.
await track(2, () => reply, respond);
await track(3, () => reply, respond);
assert.equal(stream.overlaps, 2);
assert.equal(stream.firstOverlap.sameCursor, true);
assert.equal(stream.firstOverlap.pending, 1);
assert(stream.firstOverlap.elapsedMs >= 0);
second.resolve(reply);
await two;
// A failed fetch used to leave the shared flag true and falsely count
// the next read as an overlap.
await assert.rejects(track(4, fail, respond));
let disposed = 0;
await assert.rejects(track(4, () => ({ dispose: () => disposed++ }), fail));
assert.equal(disposed, 1);
await track(4, () => reply, respond);
assert.equal(stream.overlaps, 2);
assert(!JSON.stringify(stream).includes('private header marker'));

// Offline harness for private host-to-guest transport and phase metering.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Transform } from 'node:stream';
import { mock } from 'node:test';
import { readCases, summarizeCases } from '../product/composition/dist/cases.js';
import {
  channel,
  executionReady,
  executionRenewals,
  guestLease,
  guestWatchdog,
  sendReceipt,
  receiveReceipt,
} from '../product/composition/dist/link.js';
import {
  bridgeTimeoutMs,
  bridgeWindow,
  engineeringLeaseMs,
  engineeringExpiry,
  guestTimeoutMs,
} from '../product/composition/dist/turn-budget.js';
import { account } from './product-account.mjs';

const directory = realpathSync(mkdtempSync(join(tmpdir(), 'phase6-ledger-')));
let ledger;
try {
  ledger = account(directory);
  assert.deepEqual(ledger.totals(), { requests: 1, tokens: 225, cost: 225, pending: 0 });
  assert.throws(() => account(directory), /CONFLICT/);
  const hold = ledger.reserve({ requests: 1, tokens: 16384, cost: 16384 });
  ledger.close();
  ledger = account(directory);
  assert.equal(ledger.settle(hold, { unknown: 16384, reserved: 0 }), false);
  assert.deepEqual(ledger.totals(), { requests: 2, tokens: 16609, cost: 16609, pending: 1 });
  for (const [requests, tokens, cost] of [
    [119, 1, 1],
    [1, 999000, 1],
    [1, 1, 2999999],
    [1, 0, 4],
  ]) {
    assert.throws(() => ledger.reserve({ requests, tokens, cost }), /BUDGET/);
  }
  const known = { requests: 1, tokens: 50, cost: 50, unknown: 0, reserved: 0 };
  assert(ledger.settle(hold, known));
  assert(!ledger.settle(hold, known));
  assert.throws(() => ledger.settle(hold, { ...known, cost: 49 }), /CONFLICT/);
  assert.equal(ledger.totals().cost, 275);
  ledger.reserve({ requests: 118, tokens: 999725, cost: 2999725 });
  assert.throws(() => ledger.reserve({ requests: 1, tokens: 1, cost: 1 }), /BUDGET/);
  ledger.close();
  ledger = account(directory, 'other');
  assert.throws(() => ledger.reserve({ requests: 1, tokens: 1, cost: 1 }), /BUDGET/);
  ledger.close();
  ledger = account(directory, 'deepseek-v4.1-flash');
  const large = ledger.reserve({ requests: 130, tokens: 1500000, cost: 3100000 });
  ledger.close();
  ledger = account(directory, 'deepseek-v4.1-flash');
  assert.equal(ledger.totals().pending, 2);
  assert.throws(() => ledger.reserve({ requests: 1, tokens: Number.MAX_SAFE_INTEGER, cost: 1 }), /BUDGET/);
  assert.throws(() => ledger.settle(large, { ...known, requests: 131 }), /REVIEW/);
  assert(ledger.settle(large, known));
  assert.equal(ledger.totals().pending, 1);
} finally {
  ledger?.close();
  rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
}
for (const mode of ['auth', 'corrupt', 'replay', 'wrong-key', 'opposite-direction', 'oversize']) {
  let raw;
  const secret = randomBytes(32),
    up = new Transform({
      transform(chunk, _encoding, done) {
        raw = Buffer.from(chunk);
        done(null, chunk);
      },
    }),
    down = new PassThrough();

  const [host, guest] = await Promise.all([
    channel(down, up, secret, 'host'),
    channel(up, down, mode === 'wrong-key' ? randomBytes(32) : secret, 'guest'),
  ]);
  const sample = { kind: 'test', data: 'private synthetic message' };
  host.send(sample);
  assert(!raw.toString().includes(sample.data));
  if (mode === 'wrong-key') await assert.rejects(guest.read());
  else {
    assert.deepEqual(await guest.read(), sample);
    if (mode === 'auth') {
      guest.send(sample);
      assert.deepEqual(await host.read(), sample);
      const large = { files: [['app.js', '页面🌍'.repeat(245000)]] };
      sendReceipt(guest, 'job', 'grant', large, true);
      assert.deepEqual(await receiveReceipt(host, 'job', 'grant'), large);
      sendReceipt(guest, 'job', 'grant', sample, false);
      assert.deepEqual(await receiveReceipt(host, 'job', 'grant'), sample);
      for (const change of [
        { offset: 0 },
        { id: 'other' },
        { binding: 'old' },
        { data: 'invalid' },
        { digest: 'a'.repeat(64) },
      ]) {
        const frames = [];
        sendReceipt({ send: (frame) => frames.push(frame) }, 'job', 'grant', large, true);
        Object.assign(frames[1], change);
        await assert.rejects(receiveReceipt({ read: async () => frames.shift() }, 'job', 'grant'), /DENIED/);
      }
    }
    if (mode === 'replay') {
      up.write(raw);
      await assert.rejects(guest.read());
    }
    if (mode === 'opposite-direction') {
      down.write(raw);
      await assert.rejects(host.read());
    }
    if (mode === 'corrupt') {
      const saved = Buffer.from(raw);
      saved[0] = saved[0] === 65 ? 66 : 65;
      up.write(saved);
      await assert.rejects(guest.read());
    }
    if (mode === 'oversize') assert.throws(() => host.send({ text: 'a'.repeat(2097152) }), /BUDGET/);
  }
  up.destroy();
  down.destroy();
}
console.log('Bridge V2 authentication, frame replay and persistent phase limits passed');

// Only advance the timers in this standalone harness. Exercise the real frame
// scheduler without sleeping, launching a guest or charging a model request.
mock.timers.enable({ apis: ['setInterval'] });
try {
  const id = 'run';
  const binding = 'a'.repeat(64);
  const build = executionReady(id, binding, false, true);
  const verify = executionReady(id, binding, true, undefined);
  assert.deepEqual(build, { type: 'build-ready', id, binding });
  assert.deepEqual(verify, { type: 'verification-ready', id, binding });
  for (const flag of [undefined, false, 1, 'true'])
    assert.equal(executionReady(id, binding, false, flag), undefined);
  let active = true;
  const received = [];
  const start = (verification = false) =>
    executionRenewals(
      id,
      binding,
      verification,
      () => active,
      (m) => received.push(m),
    );
  const normal = start();
  const legacy = start();
  const recheck = start(true);
  for (const bad of [
    verify,
    { ...build, id: 'other' },
    { ...build, binding: 'b'.repeat(64) },
    { type: 'need' },
  ])
    assert.throws(() => normal.accept(bad), /DENIED/);
  for (const bad of [build, { type: 'model' }]) assert.throws(() => recheck.accept(bad), /DENIED/);
  assert(!normal.started && !recheck.started);
  mock.timers.tick(6532);
  assert.equal(received.length, 0);
  assert.equal(normal.accept(build), false);
  assert.throws(() => normal.accept(build), /DENIED/);
  mock.timers.tick(6532);
  assert.deepEqual(received, Array(8).fill({ type: 'renew' }));
  assert(!legacy.started);
  assert(normal.accept({ type: 'model' }) && legacy.accept({ type: 'model' }));
  assert.throws(() => legacy.accept(build), /DENIED/);
  assert.equal(recheck.accept(verify), false);
  assert.throws(() => recheck.accept(verify), /DENIED/);
  mock.timers.tick(800);
  assert.equal(received.length, 11);
  normal.close();
  active = false;
  mock.timers.tick(800);
  active = true;
  mock.timers.tick(5000);
  assert.equal(received.length, 11);
  for (const stopped of [normal, legacy, recheck])
    assert.throws(() => stopped.accept({ type: 'model' }), /DENIED/);
  let failures = 0;
  const broken = executionRenewals(
    id,
    binding,
    false,
    () => true,
    () => {
      failures++;
      throw Error('disconnected');
    },
  );
  broken.accept(build);
  mock.timers.tick(5000);
  assert.equal(failures, 1);
  assert.throws(() => broken.accept({ type: 'model' }), /DENIED/);
} finally {
  mock.timers.reset();
}
console.log('Bridge V2 early renewals, legacy peers, binding, revocation and transport closure passed');

mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
try {
  assert(
    engineeringLeaseMs === 86400000 &&
      engineeringLeaseMs < bridgeTimeoutMs &&
      bridgeTimeoutMs < guestTimeoutMs,
  );
  const hour = 3600000;
  const day = hour * 24;
  const scope = { expires: 7 * day };
  assert.equal(bridgeWindow(0, day, 7 * day), bridgeTimeoutMs);
  assert.equal(bridgeWindow(hour, day, hour + 25), 5025);
  assert.equal(bridgeWindow(hour, hour + 5, day), 5005);
  assert.equal(engineeringExpiry(0, scope), day);
  assert.equal(engineeringExpiry(0, { expires: hour }), hour);
  assert.equal(engineeringExpiry(2 * hour, scope, day), day);
  assert.equal(engineeringExpiry(2 * hour, { ...scope, verification: 'job' }, day), 2 * hour + 900000);
  assert.equal(engineeringExpiry(day - 1, { ...scope, verification: 'job' }, day), day);
  assert.equal(engineeringExpiry(day + 1, scope, day), day);
  let exits = 0;
  let stops = 0;
  const cancel = guestWatchdog(() => exits++);
  const lease = guestLease(engineeringLeaseMs, engineeringLeaseMs * 2, () => stops++);
  const host = executionRenewals('job', 'binding', false, lease.live, () => lease.renew());
  host.accept(executionReady('job', 'binding', false, true));
  for (let ms = 0; ms < engineeringLeaseMs - 800; ms += 800) {
    mock.timers.tick(800);
    if (ms % hour === 0) assert(lease.live());
  }
  assert(lease.live());
  assert.equal(stops, 0);
  assert.equal(exits, 0);
  mock.timers.tick(800);
  assert(!lease.live());
  assert.throws(lease.renew, /DENIED/);
  assert.equal(stops, 1);
  host.close();
  mock.timers.tick(bridgeTimeoutMs - engineeringLeaseMs);
  assert.equal(exits, 0);
  mock.timers.tick(guestTimeoutMs - bridgeTimeoutMs);
  assert.equal(exits, 1);
  cancel();
  const cleanup = guestWatchdog(() => exits++);
  const now = Date.now();
  const shorter = guestLease(now + 8000, now + 2101, () => stops++);
  const lost = guestLease(now + 8000, now + 8000, () => stops++);
  mock.timers.tick(2100);
  shorter.renew();
  mock.timers.tick(1);
  assert.throws(shorter.renew, /DENIED/);
  assert(!shorter.live() && lost.live());
  mock.timers.tick(2899);
  assert.throws(lost.renew, /DENIED/);
  assert.equal(stops, 3);
  cleanup();
  mock.timers.tick(guestTimeoutMs);
  assert.equal(exits, 1);
  assert.equal(stops, 3);
} finally {
  mock.timers.reset();
}
console.log('Bridge V2 long execution, ticket and grant expiry, heartbeat loss and watchdog passed');

const kinds = ['assist', 'takeover', 'integration', 'review', 'arbitration', 'recovery', 'human', 'domain'];
const hidden = 'private-content';
const summaries = summarizeCases('id', {
  interventions: kinds.map((kind) => ({
    kind,
    state: 'requested',
    reason: hidden,
    initiator: hidden,
    deadline: 100,
    depth: 1,
  })),
  handoffs: [
    {
      generation: 2,
      checkpoint: hidden,
      artifacts: [hidden],
      operations: [hidden],
      completed: [hidden],
      risks: [hidden],
      remaining: [hidden],
    },
  ],
  suggestions: [hidden],
  decisions: [{ verdict: 'accepted', checks: [hidden], evidence: [hidden] }],
});
const safe = readCases({ ...summaries, secret: hidden });
assert.deepEqual(
  safe.cases.map((x) => x.kind),
  kinds,
);
assert.equal(safe.transfers[0].operations, 1);
assert(!JSON.stringify([safe, summaries]).includes(hidden));
assert.throws(
  () => readCases({ ...summaries, cases: [{ ...summaries.cases[0], kind: 'unknown' }] }),
  /REVIEW/,
);
assert.throws(() => readCases({ ...summaries, requests: -1 }), /REVIEW/);
console.log('Eight intervention kinds, handoff and proof counts, rejection and privacy passed');

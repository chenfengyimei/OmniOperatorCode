// Offline harness for private host-to-guest transport and phase metering.
import { PassThrough, Transform } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { channel } from '../product/composition/dist/link.js';
import { summarizeCases, readCases } from '../product/composition/dist/cases.js';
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

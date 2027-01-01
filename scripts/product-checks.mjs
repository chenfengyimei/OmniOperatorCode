// Offline harness for private host-to-guest transport and phase metering.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Transform } from 'node:stream';
import { mock } from 'node:test';
import { openCandidateWorkspace } from '@omnioperator/engineering-host/workspace-v1';
import { openJournal as openSandboxJournal } from '@omnioperator/sb-providers';
import { createArgs, fileSizeLimit, limits, verifyBudget } from '../sandbox/providers/dist/engine.js';
import { developmentResources } from '../sandbox/providers/dist/input-limits.js';
import { candidateDelta, receiveDelta, sendDelta } from '../product/composition/dist/candidate-transfer.js';
import { readCases, summarizeCases } from '../product/composition/dist/cases.js';
import { prepareJob, sandboxPolicy } from '../product/composition/dist/engineering-isolation.js';
import { acquireJobRuntime } from '../product/composition/dist/engineering-runtime.js';
import {
  channel,
  checksum,
  executionReady,
  executionRenewals,
  guestLease,
  guestWatchdog,
  receiveReceipt,
  receiveRequest,
  sendExecution,
  sendReceipt,
} from '../product/composition/dist/link.js';
import {
  bridgeTimeoutMs,
  bridgeWindow,
  engineeringExpiry,
  engineeringLeaseMs,
  guestTimeoutMs,
} from '../product/composition/dist/turn-budget.js';
import { indexReceipts, matchOperations, matchReport } from '../product/composition/dist/worker-receipts.js';
import { account } from './product-account.mjs';
import { checkWorkerStops } from './product-worker-stops.mjs';

checkWorkerStops();

{
  const spec = { executableDigest: 'a'.repeat(64), image: 'sha256:' + 'b'.repeat(64) };
  const workspace = {
    targetId: 'root',
    revision: 1,
    identity: 'c'.repeat(64),
    readable: ['.'],
    writable: [],
    denied: [],
  };
  const windows = sandboxPolicy('windows-appcontainer', spec, workspace);
  const linux = sandboxPolicy('linux-container', spec, workspace);
  assert.deepEqual(windows.workspace.writable, ['out']);
  assert.deepEqual(workspace.writable, []);
  assert.deepEqual(windows.network, { mode: 'offline', routes: [] });
  assert.equal(windows.budget.scratchBytes, undefined);
  assert(!windows.requirements.features.includes('scratchBytes'));
  assert(linux.budget.scratchBytes > 0 && linux.requirements.features.includes('scratchBytes'));
  const shell = sandboxPolicy('linux-container', { ...spec, diagnostic: 'bash-v1' }, workspace);
  assert(shell.requirements.features.includes('processes'));
  // Managed development jobs use the shared resource envelope. Keep this
  // assertion tied to the provider constant so a capacity increase cannot
  // leave the product smoke check enforcing an obsolete value.
  assert.equal(shell.budget.processes, developmentResources.linuxTasks);
  assert.equal(linux.budget.processes, undefined);
  assert.equal(windows.budget.processes, undefined);
  // No container started. Compare both the CLI and the independently
  // inspected host limits, including the ordinary qualification profile.
  for (const [budget, files] of [
    [limits, 256],
    [linux.budget, 256],
    [shell.budget, 4096],
  ]) {
    const label = 'a'.repeat(64);
    const args = createArgs(spec.image, 'omni-' + label, label, '/job', linux.program, true, budget);
    const tasks = budget.processes ?? 64;
    assert(args.includes('--ulimit=nofile=' + files + ':' + files));
    assert(args.includes('--pids-limit=' + tasks));
    const config = {
      Memory: budget.memoryBytes,
      MemorySwap: budget.memoryBytes,
      CpuPeriod: 100000,
      CpuQuota: 100000,
      PidsLimit: tasks,
      Ulimits: [
        { Name: 'nofile', Soft: files, Hard: files },
        { Name: 'fsize', Soft: fileSizeLimit(budget), Hard: fileSizeLimit(budget) },
      ],
      Tmpfs: { '/tmp': 'rw,nosuid,nodev,noexec,mode=1777,size=' + budget.scratchBytes },
    };
    assert(verifyBudget(config, budget));
    assert(!verifyBudget({ ...config, PidsLimit: tasks + 1 }, budget));
    assert(!verifyBudget({ ...config, Ulimits: [] }, budget));
    assert(!verifyBudget({ ...config, Ulimits: [{ Name: 'nofile', Soft: files, Hard: files + 1 }] }, budget));
  }
  const extended = { ...spec, diagnostic: 'powershell-v1' };
  assert(sandboxPolicy('windows-appcontainer', extended, workspace).budget.wallMs > windows.budget.wallMs);
  assert.deepEqual(
    sandboxPolicy('windows-appcontainer', { ...extended, verification: 'recheck' }, workspace),
    windows,
  );
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'job-parent-')));
  try {
    const id = 'job-one';
    const pool = join(directory, 'pool');
    const scratch = join(directory, 'scratch');
    const database = join(directory, 'journal');
    const storage = join(directory, 'kernel');
    for (const path of [pool, join(pool, 'work'), join(pool, 'work', 'out'), scratch, storage, database])
      mkdirSync(path, { mode: 0o700 });
    const resources = new AsyncDisposableStack();
    // A malformed identity reaches qualification after both stores open.
    // No backend is started. Even a later cleanup error must not strand them.
    const job = {
      pool,
      scratch,
      database,
      storage,
      workspace,
      source: { kind: 'linux-container', options: { spaceId: id, targetId: 'root', inputs: [] } },
      identity: 'invalid',
      inputDigest: 'a'.repeat(64),
    };
    const scope = {
      id,
      expires: Date.now() + 60000,
      baseTools: ['read', 'edit', 'test'],
      live: () => true,
      current: () => ({ active: '', assigned: '', generation: 1 }),
    };
    assert.throws(() => acquireJobRuntime(resources, job, spec, scope), /REVIEW/);
    assert.equal(openSandboxJournal(database).error.code, 'BUSY');
    assert.throws(() => openCandidateWorkspace(id, 'owner', scratch, { now: Date.now, allow: () => false }));
    resources.defer(async () => {
      throw Error('workbench close failed');
    });
    await assert.rejects(resources.disposeAsync(), /workbench close failed/);
    await resources.disposeAsync();
    const reopened = openSandboxJournal(database);
    assert(reopened.ok);
    reopened.value.close();
    openCandidateWorkspace(id, 'owner', scratch, { now: Date.now, allow: () => false }).close();
    for (const id of ['..', '../other', 'a/b', 'a\\b', 'file:stream']) {
      await assert.rejects(
        prepareJob(
          directory,
          id,
          spec,
          { kind: 'linux-container' },
          () => assert.fail('unexpected staging'),
          new AbortController().signal,
        ),
        /DENIED/,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

{
  const proof = { key: 'a', operationId: 'issued', digest: 'result' };
  const settled = {
    ...proof,
    state: 'settled',
    result: { status: 'ok', effect: 'applied', digest: proof.digest },
  };
  const refusal = {
    key: 'b',
    state: 'settled',
    result: { status: 'denied', effect: 'none', code: 'ISOLATION' },
  };
  assert.equal(matchOperations([settled], [proof]), undefined);
  assert.deepEqual(matchOperations([refusal, settled], [proof]), { key: 'b', code: 'ISOLATION' });
  for (const failed of [
    { ...refusal, state: 'review' },
    { ...refusal, operationId: 'other' },
    { ...refusal, key: settled.key },
    ...[{ code: 'UNKNOWN' }, { digest: 'unexpected' }, { effect: 'unknown' }, { effect: 'applied' }].map(
      (change) => ({ ...refusal, result: { ...refusal.result, ...change } }),
    ),
  ])
    assert.throws(() => matchOperations([settled, failed], [proof]), /REVIEW/);
  assert.throws(() => matchOperations([refusal], [proof]), /REVIEW/);
  assert.throws(() => matchOperations([settled], [{ ...proof, digest: 'wrong' }]), /REVIEW/);
}

{
  const issued = ['read', 'test'].map((operation, i) => ({
    id: 'job',
    key: String(i).repeat(64),
    operation,
    channel: 'candidate',
  }));
  const candidate = 'a'.repeat(64);
  const checked = { status: 'passed', exit: 0, outputDigest: candidate };
  const result = checksum(JSON.stringify({ key: issued[1].key, result: checked }));
  const proofs = issued.map(({ operation }, i) => ({ operation, result, stop: String(i + 2).repeat(64) }));
  // Identical content is allowed. Distinct operations need distinct keys and
  // stopped attempts, including if storage returns the rows in reverse.
  const receipts = indexReceipts('job', issued.toReversed(), proofs);
  // A reviewer's allocation cannot supply a developer's read or test even
  // if the operation, key and result agree with the candidate report.
  const assigned = issued.map((op) => ({ ...op, assignment: 'worker' }));
  assert.deepEqual(indexReceipts('job', assigned, proofs, 'worker'), receipts);
  for (const assignment of ['reviewer', 'other-worker', '', undefined])
    assert.throws(
      () => indexReceipts('job', [assigned[0], { ...assigned[1], assignment }], proofs, 'worker'),
      /REVIEW/,
    );
  const tests = [{ operation: 'test', exit: 0, status: 'passed' }];
  const operations = issued.map(({ operation, key }) => ({
    operationId: operation,
    key,
    kind: operation,
    digest: result,
    ...(operation === 'test' && { test: { ...checked, candidate } }),
  }));
  const report = { candidate, operations };
  const partial = { candidate, operations: operations.slice(1) };
  matchReport(receipts, report, tests, {});
  assert.throws(() => matchReport(receipts, partial, tests, {}), /REVIEW/);
  const auxiliary = indexReceipts('job', [{ ...issued[0], channel: 'auxiliary' }, issued[1]], proofs);
  assert.throws(() => matchReport(auxiliary, partial, tests, {}), /REVIEW/);
  // A legacy guest has no channel tags. It still binds the complete ordered
  // sequence of primary receipts after any approved auxiliary calls.
  const legacy = indexReceipts(
    'job',
    issued.map(({ channel: _, ...op }) => op),
    proofs,
  );
  matchReport(legacy, report, tests, {});
  for (const spec of [
    { extras: ['skill', 'mcp_query'] },
    { diagnostic: 'powershell-v1' },
    { diagnostic: 'bash-v1' },
  ]) {
    matchReport(auxiliary, partial, tests, spec);
    matchReport(legacy, partial, tests, spec);
    assert.throws(() => matchReport(receipts, partial, tests, spec), /REVIEW/);
    assert.throws(() => matchReport(auxiliary, report, tests, spec), /REVIEW/);
    assert.throws(() => matchReport(auxiliary, partial, tests, { ...spec, verification: 'fixed' }), /REVIEW/);
  }
  assert.throws(() => matchReport(receipts, report, [{ ...tests[0], exit: 1 }], {}), /REVIEW/);
  assert.throws(() => matchReport(receipts, report, [...tests, ...tests], {}), /REVIEW/);
  assert.throws(() => matchReport(receipts, report, tests, { verification: 'fixed' }), /REVIEW/);
  for (const change of [
    { id: 'stale' },
    { channel: 'unknown' },
    { channel: undefined },
    { key: issued[0].key },
    { operation: issued[0].operation },
    { operation: 'unknown' },
  ])
    assert.throws(() => indexReceipts('job', [issued[0], { ...issued[1], ...change }], proofs), /REVIEW/);
  for (const change of [{ stop: proofs[0].stop }, { result: '' }, { operation: proofs[0].operation }])
    assert.throws(() => indexReceipts('job', issued, [proofs[0], { ...proofs[1], ...change }]), /REVIEW/);
}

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
      const request = { action: 'execute', id: 'job', binding: 'grant', content: large.files };
      sendExecution(host, request);
      assert.deepEqual(await receiveRequest(guest), request);
      const small = { ...request, content: [] };
      sendExecution(host, small);
      assert.deepEqual(await receiveRequest(guest), small);
      const pages = [];
      sendExecution({ send: (frame) => pages.push(frame) }, request);
      assert(pages.length > 3);
      for (const change of [
        { offset: 0 },
        { type: 'receipt-part' },
        { data: 'invalid' },
        { binding: 'old' },
        { id: 'other' },
        { total: 67108865 },
      ]) {
        const parts = pages.slice();
        parts[1] = { ...parts[1], ...change };
        await assert.rejects(receiveRequest({ read: async () => parts.shift() }), /DENIED/);
      }
      for (const parts of [
        pages.slice(0, -1),
        pages.slice(1),
        pages.map((part) => ({ ...part, id: 'wrong' })),
      ])
        await assert.rejects(receiveRequest({ read: async () => parts.shift() }), /DENIED/);
      const original = new Map([
        ['a.js', Buffer.from('original')],
        ['b.js', Buffer.from('unchanged')],
      ]);
      const updated = [
        ['b.js', 'unchanged'],
        ['a.js', '🌍'.repeat(262145)],
        ['c.js', ''],
      ];
      const changes = new Map();
      const delta = candidateDelta(updated, original, (index, bytes) => changes.set(index, bytes));
      assert.deepEqual([...changes.keys()], [1, 2]);
      const [, received] = await Promise.all([
        sendDelta(guest, delta, (index) => changes.get(index)),
        receiveDelta(host, delta, original),
      ]);
      assert.deepEqual(received, updated);
      for (const items of [
        [
          ['a.js', 1],
          ['b.js', 0],
        ],
        [
          ['a.js', 0],
          ['a.js', 1],
        ],
        [
          ['a.js', 0],
          ['other.js', 1],
        ],
        [['b.js', 0]],
        [
          ['a.js', 0],
          ['b.js', { size: 0, digest: '0'.repeat(64) }],
        ],
      ])
        await assert.rejects(receiveDelta(host, { ...delta, items }, original), /DENIED/);
      for (const frame of [{ index: 3 }, { offset: 7 }, { data: 'bad' }]) {
        await assert.rejects(
          receiveDelta(
            {
              send() {},
              read: async () => ({ type: 'candidate-data', index: 1, offset: 0, data: 'YQ==', ...frame }),
            },
            delta,
            original,
          ),
          /DENIED/,
        );
      }
      // A one-day lease renews roughly every 800 ms. Keep the authenticated
      // channel alive past the historical 8,192-frame ceiling and exercise a
      // complete simulated day without sleeping or using a real backend.
      const heartbeatFrames = Math.ceil(engineeringLeaseMs / 800) + 2;
      for (let i = 0; i < heartbeatFrames; i++) {
        host.send({ type: 'renew', sequence: i });
        assert.deepEqual(await guest.read(), { type: 'renew', sequence: i });
      }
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

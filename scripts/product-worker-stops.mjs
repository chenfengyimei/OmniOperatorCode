import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash } from '@omnioperator/cp-core';
import { openJournal } from '@omnioperator/sb-providers';
import { RecoveryLog } from '@omnioperator/sb-recovery';
import { developerAssignment } from '../product/composition/dist/worker-receipts.js';
import { workerStops } from '../product/composition/dist/worker-stops.js';

function take(result) {
  assert(result.ok, result.error?.code);
  return result.value;
}

const run = 'job';
const identity = 'a'.repeat(64);
const backend = 'linux-container';
const digest = 'b'.repeat(64);
const assignment = 'developer-one';
const fact = (i) => ({ key: i.toString(16).padStart(64, '0'), operationId: 'op-' + i, digest });
const issue = (f, channel = 'candidate') => ({
  id: run,
  key: f.key,
  assignment,
  operation: f.operationId,
  channel,
});
const attempt = (operationId, fence) => ({
  operationId,
  fence,
  environmentId: operationId,
  bootId: 'boot',
  spaceId: run,
  targetId: 'root',
  backendId: backend,
  backendRevision: 1,
  policyDigest: identity,
  deadline: 3000,
  until: 2000,
});

// Use the real SB12 journal and recovery lifecycle with synthetic tool data.
function historyFor(facts) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'worker-stops-')));
  let journal;
  try {
    journal = take(openJournal(dir));
    const log = take(RecoveryLog.open(journal, 'boot', () => 1000));
    for (const [i, f] of facts.entries()) {
      const a = attempt(f.operationId, i + 1);
      take(log.begin(a, identity));
      take(log.ready(a));
      take(log.running(a));
      const result = { attempt: a, status: 'ok', effect: 'none', resultDigest: digest };
      take(log.result({ ...result, stopped: false }));
      if (i === 1) take(log.held(a));
      take(log.stopped({ ...result, stopped: true, stopDigest: f.key }));
    }
    journal.close();
    journal = take(openJournal(dir));
    assert.equal(take(RecoveryLog.open(journal, 'reopened', () => 1200)).pending().length, 0);
    return take(journal.load());
  } finally {
    journal?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkWorkerStops() {
  const tasks = [
    { run, id: 'dev', profile: 'developer' },
    { run, id: 'review', profile: 'reviewer' },
  ];
  const workers = [
    { run, id: 'old', taskId: 'review', state: 'cancelled' },
    { run, id: assignment, taskId: 'dev', state: 'settled' },
    { run, id: 'next', taskId: 'review', state: 'settled' },
  ];
  assert.equal(developerAssignment(run, tasks, workers), assignment);
  for (const change of [{ run: 'other' }, { id: 'old' }, { state: 'running' }, { taskId: 'review' }])
    assert.throws(
      () => developerAssignment(run, tasks, [workers[0], { ...workers[1], ...change }, workers[2]]),
      /REVIEW/,
    );
  assert.throws(
    () => developerAssignment(run, tasks, [...workers, { ...workers[1], id: 'another' }]),
    /REVIEW/,
  );
  assert.throws(() => developerAssignment(run, [tasks[0], tasks[0]], workers), /REVIEW/);

  const read = fact(1),
    test = fact(2),
    shell = fact(3);
  const job = { run, assignment, identity, backend, auxiliary: new Set([shell.key]) };
  const issued = [issue(test), issue(shell, 'auxiliary'), issue(read)];
  const history = historyFor([read, shell, test]);
  assert.equal(history.length, 16);
  for (const outcome of ['report', 'stopped']) {
    const seal = (ops, rows, primary = [read, test], extra = [shell]) =>
      workerStops(job, ops, rows, primary, extra, outcome);
    const expected = outcome === 'report' ? [shell, read, test] : [read, test, shell];
    assert.deepEqual(
      seal(issued, history),
      expected.map((f) => ({
        operation: f.operationId,
        result: f.digest,
        stop: hash(history.findLast((r) => r.environment.attempt.operationId === f.operationId).evidence),
      })),
    );
    for (const change of [
      { id: 'other' },
      { assignment: 'old' },
      { channel: 'auxiliary' },
      { channel: undefined },
      { operation: read.operationId },
      { key: '9'.repeat(64) },
    ])
      assert.throws(() => seal([{ ...issued[0], ...change }, ...issued.slice(1)], history), /REVIEW/);
    for (const rows of [
      history.slice(0, -1),
      history.slice(1),
      [...history, history[0]],
      history.with(-1, { ...history.at(-1), providerIdentity: digest }),
      history.with(-1, { ...history.at(-1), evidence: { ...history.at(-1).evidence, effect: 'unknown' } }),
      history.with(-1, {
        ...history.at(-1),
        evidence: { ...history.at(-1).evidence, resultDigest: identity },
      }),
    ])
      assert.throws(() => seal(issued, rows), /REVIEW/);
    assert.throws(() => seal(issued, history, [shell, test], [read]), /REVIEW/);
    assert.throws(() => seal(issued, history, [read], []), /REVIEW/);
    assert.throws(() => seal(issued.slice(1), history, [read]), /REVIEW/);
    assert.throws(() => seal(issued, history, [read, { ...test, key: read.key }]), /REVIEW/);
  }

  // Count visits rather than imposing a machine-dependent timing threshold.
  const facts = Array.from({ length: 4096 }, (_, i) => fact(i + 1));
  const records = facts.map((f) => issue(f)).reverse();
  const rows = facts.flatMap((f, i) => {
    const a = attempt(f.operationId, i + 1);
    return history.slice(0, 5).map((r) => ({
      ...r,
      environment: { ...r.environment, attempt: a },
      ...(r.evidence && { evidence: { ...r.evidence, attempt: a } }),
    }));
  });
  let visits = 0;
  const tracked = (list) =>
    new Proxy(list, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) visits++;
        return Reflect.get(target, key, receiver);
      },
    });
  const proofs = workerStops(
    { ...job, auxiliary: new Set() },
    tracked(records),
    tracked(rows),
    facts,
    [],
    'stopped',
  );
  assert.equal(proofs.length, facts.length);
  assert.deepEqual(
    proofs.map((p) => p.operation),
    facts.map((f) => f.operationId),
  );
  assert(visits <= (rows.length + records.length) * 3);
  console.log(
    'Worker stop checks passed: reopened SB12, reviewer takeover, 4096 operations, 20480 revisions',
  );
}

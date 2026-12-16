// WF31. Only the synthetic, offline, two-file acceptance project calls this driver.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

async function access({ pkg, root, project, p }) {
  const { workbench } = await pkg('product-sdk', 'workbench-v1');
  const trust = (await p.status()).revision;
  const call = (body, generation) => workbench({ project, trust, generation, body }, root);
  const { generation } = await call({ action: 'open' }, 0);
  return (body) => call(body, generation);
}

async function checkFailure(read, run, job, previous, ticket) {
  const { proof, tickets, decision } = await read({ action: 'review', run });
  assert.equal(proof.job, job);
  assert.equal(proof.candidate, previous.candidate);
  assert.equal(decision.candidate, previous.candidate);
  assert.equal(proof.digest, null);
  assert.deepEqual(tickets, [ticket]);
  const trace = await read({ action: 'toolTrace', run: job });
  assert.equal(proof.state, 'failed');
  assert.equal(proof.test.status, 'failed');
  assert.equal(proof.test.exit, 31);
  assert.notEqual(proof.test.operation, previous.test.operation);
  assert.equal(trace.approval, 'approved');
  assert.deepEqual(trace.operations, [{ ordinal: 1, result: true, stop: true }]);
  return proof;
}

export async function failedRecheck(options) {
  const {
    failure,
    page,
    browser,
    stage,
    click,
    confirm,
    approvals,
    send,
    responseFor,
    project,
    p,
    client,
    before,
    review,
    check,
    usage,
    git,
    parent,
  } = options;
  const read = await access(options);
  const run = review.decision.id;
  const previous = (await read({ action: 'review', run })).proof;
  assert.equal(previous.job, check.decision.id);
  assert(previous.state === 'passed' && previous.digest && previous.test.exit === 0);
  const { operate } = await options.pkg('product-sdk', 'operator-v1');
  const local = (body) => operate(project, body, options.root);
  const trace = async (run) => (await read({ action: 'toolTrace', run })).operations;
  const paired = [{ ordinal: 1, result: true, stop: true }];
  assert.deepEqual(await trace(previous.job), paired);
  const inspect = async (id) => {
    await page
      .locator('[data-turn="' + id + '"]')
      .getByRole('button', { name: '审查差异与证据' })
      .click();
    await page.locator('.patch').first().waitFor();
  };
  const rerun = async () => {
    const response = await responseFor('verify', () => confirm('复验原候选'));
    const answer = await response.json();
    assert(answer.ok && answer.result.id);
    await click('Close');
    await approvals(answer.result.id);
    const status = await p.run(answer.result.id).result(AbortSignal.timeout(60000));
    await page
      .locator('[data-turn="' + status.id + '"] .status[data-state="' + status.state + '"]')
      .waitFor();
    return status;
  };
  stage('failed-recheck');
  await inspect(run);
  assert(Date.now() < failure.boundary, 'First successful recheck missed the clock window');
  await delay(failure.boundary - Date.now() + 1000);
  // A second client obtains a ticket just as the user submits another
  // recheck. Neither client has approved a write.
  let pending;
  const concurrent = async (route) => {
    const req = route.request();
    if (req.method() === 'POST' && req.postDataJSON().body.action === 'verify') {
      assert(!pending);
      pending = await local({ action: 'prepare', kind: 'apply', run, key: randomUUID() });
    }
    await route.fallback();
  };
  await page.route('**/workbench/v1', concurrent);
  const failed = await rerun();
  await page.unroute('**/workbench/v1', concurrent);
  assert.equal(pending.state, 'pending');
  assert.notEqual(failed.id, previous.job);
  assert.deepEqual(await usage(), before);
  await inspect(run);
  await page
    .locator('.inspector .status[data-state="' + failed.state + '"]')
    .first()
    .waitFor();
  assert.equal(await page.getByRole('button', { name: /^准备(写回|撤销|提交)$/ }).count(), 0);
  const proof = await checkFailure(read, run, failed.id, previous, pending);
  assert.equal(failed.state, 'failed');
  await page.getByText(/退出码 31/).waitFor();
  const stale = { ticket: pending.id, digest: pending.digest };
  const checkDisabled = async () => {
    const approve = page.getByRole('button', { name: '确认写回', exact: true });
    await approve.waitFor();
    assert(await approve.isDisabled());
    assert(
      await page.locator('article.record').getByRole('button', { name: '拒绝', exact: true }).isEnabled(),
    );
  };
  await checkDisabled();
  await click('核查与恢复');
  await checkDisabled();
  const key = randomUUID();
  const proposed = { action: 'prepare', kind: 'apply', run, key };
  await assert.rejects(
    read({ ...proposed, candidate: previous.candidate, proof: previous.digest }),
    /REVIEW/,
  );
  const refused = await read({ action: 'lookup', intent: key });
  assert.equal(refused.intent.reference, run);
  assert.equal(refused.intent.state, 'checking');
  await assert.rejects(local({ ...proposed, key: randomUUID() }), /REVIEW/);
  await assert.rejects(
    read({ action: 'confirm', decision: 'approve', key: randomUUID(), ...stale }),
    /REVIEW/,
  );
  await assert.rejects(local({ action: 'approve', key: randomUUID(), ...stale }), /REVIEW/);
  assert.equal(pending.expires > Date.now(), true);
  const ticket = await read({ action: 'confirm', decision: 'reject', key: randomUUID(), ...stale });
  assert.equal(ticket.state, 'rejected');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('rev-parse', 'HEAD'), parent);
  stage('explicit-correction');
  await click('Engineering acceptance');
  failure.correct();
  const sent = await responseFor('submit', () =>
    send(
      '构建',
      'Repair both addition functions again. Normalize negative zero to positive zero, preserving the original checks.',
    ),
  );
  const next = (await sent.json()).result.id;
  await approvals(next);
  assert.equal((await p.run(next).result(AbortSignal.timeout(60000))).state, 'completed');
  await inspect(next);
  const fresh = await read({ action: 'review', run: next });
  assert.notEqual(fresh.decision.candidate, previous.candidate);
  assert.equal(fresh.proof, null);
  assert.deepEqual(
    fresh.tests.map((t) => t.status),
    ['failed', 'passed'],
  );
  await assert.rejects(
    read({
      action: 'prepare',
      kind: 'apply',
      run: next,
      key: randomUUID(),
      candidate: fresh.decision.candidate,
      proof: previous.digest,
    }),
    /REVIEW/,
  );
  const used = await usage();
  assert(used.requests > before.requests && !used.unknown && !used.reserved);
  stage('corrected-recheck');
  const success = await rerun();
  assert.equal(success.state, 'completed');
  assert.deepEqual(await usage(), used);
  await inspect(next);
  await page.getByRole('button', { name: '准备写回', exact: true }).waitFor();
  const fixed = (await read({ action: 'review', run: next })).proof;
  assert.equal(fixed.job, success.id);
  assert.equal(fixed.state, 'passed');
  assert(fixed.digest && fixed.digest !== previous.digest && fixed.test.exit === 0);
  assert.equal(fixed.candidate, fresh.decision.candidate);
  assert.deepEqual(await trace(fixed.job), paired);
  await assert.rejects(
    read({
      action: 'prepare',
      kind: 'apply',
      run: next,
      key: randomUUID(),
      candidate: fixed.candidate,
      proof: previous.digest,
    }),
    /REVIEW/,
  );
  const runs = await client.call('runs.list', { project });
  return {
    run,
    previous,
    proof,
    refused,
    ticket,
    next,
    fixed,
    used,
    runs,
    report: {
      platform: process.platform + '-' + process.arch,
      browser: browser.version(),
      live: false,
      original: previous.candidate,
      corrected: fixed.candidate,
      exits: [previous.test.exit, proof.test.exit, fixed.test.exit],
      refusedOldProof: true,
      staleTicket: 'blocked-web-and-operator-then-rejected',
      extraModelRequestsDuringChecks: 0,
      receipts: 3,
      clean: true,
    },
  };
}

export async function checkReopened({ pkg, root, project, p, client, result }) {
  const read = await access({ pkg, root, project, p });
  const { run, previous, proof, next, fixed, used, runs, ticket, refused } = result;
  assert.deepEqual(await checkFailure(read, run, proof.job, previous, ticket), proof);
  assert.deepEqual(await read({ action: 'lookup', intent: refused.intent.key }), refused);
  const latest = await read({ action: 'review', run: next });
  assert.deepEqual(latest.proof, fixed);
  assert.deepEqual(latest.tickets, []);
  assert.deepEqual(await client.call('runs.list', { project }), runs);
  assert.deepEqual(await client.call('usage.get', { project }), used);
  assert.deepEqual(await p.approvals(), []);
}

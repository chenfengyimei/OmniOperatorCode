// WF31. Only the synthetic, offline, two-file acceptance project calls this driver.
import assert from 'node:assert/strict';
import { reviewControls } from './web-review-controls.mjs';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

// E10 compares the two actual browser selections. Only the host may resolve the
// referenced line. A plain submit or another accepted request cannot stand in.
export function assertCorrection(question, build, receipt, next) {
  assert.equal(question.action, 'feedback');
  assert.equal(question.mode, 'ask');
  assert.equal(question.change.side, 'candidate');
  assert.equal(build.action, 'feedback');
  assert.equal(build.mode, 'build');
  assert.equal(build.session, question.session);
  assert.equal(build.run, question.run);
  assert.deepEqual(build.change, question.change);
  assert(build.key && build.key !== question.key);
  assert(next && next !== build.run);
  assert.equal(receipt.key, build.key);
  assert.equal(receipt.action, build.action);
  assert.equal(receipt.state, 'accepted');
  assert.equal(receipt.reference, next);
}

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
    feedback,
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
    await reviewControls(page);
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
  await inspect(run);
  await reviewControls(page, false);
  await feedback.select();
  assert.equal(feedback.body.change.candidate, previous.candidate);
  assert.equal(feedback.body.change.base, review.decision.base);
  const prompt =
    'Repair both addition functions again. Normalize negative zero to positive zero, preserving the original checks.';
  failure.correct();
  const sent = await responseFor('feedback', () => send('Super', prompt));
  const { body } = sent.request().postDataJSON();
  const result = await sent.json();
  assert(result.ok && result.result?.id);
  const next = result.result.id;
  const { intent } = await read({ action: 'lookup', intent: body.key });
  assertCorrection(feedback.body, body, intent, next);
  assert.equal(body.text, prompt);
  assert(!JSON.stringify(body).includes('a+b'));
  await page
    .locator('[data-turn="' + next + '"]')
    .getByText('待审批', { exact: true })
    .waitFor();
  const pendingBuild = await p.approvals();
  assert.equal(pendingBuild.length, 1);
  const [approval] = pendingBuild;
  assert.equal(approval.run, next);
  assert.equal(approval.action, 'execute');
  assert.deepEqual(await usage(), before);
  const approved = await responseFor('decide', () => approvals(next));
  const decision = approved.request().postDataJSON().body;
  assert.equal(decision.approval, approval.id);
  assert.equal(decision.digest, approval.digest);
  assert.equal(decision.decision, 'approve');
  assert((await approved.json()).ok);
  const { intent: decisionIntent } = await read({ action: 'lookup', intent: decision.key });
  assert.equal(decisionIntent.state, 'accepted');
  assert.equal(decisionIntent.action, 'decide');
  assert.equal(decisionIntent.reference, next);
  assert.notEqual(decisionIntent.key, intent.key);
  assert.equal((await p.run(next).result(AbortSignal.timeout(60000))).state, 'completed');
  const thread = await client.call('conversations.get', { project, session: body.session });
  const input = thread.history.at(-1).input;
  feedback.verify(input, body);
  const correction = { input, session: body.session, intent, decisionIntent };
  await inspect(next);
  const fresh = await read({ action: 'review', run: next });
  assert.equal(fresh.decision.base, review.decision.base);
  assert.notEqual(fresh.decision.candidate, previous.candidate);
  assert.equal(fresh.decision.evidence.length, 6);
  assert(fresh.decision.evidence.every((op) => !review.decision.evidence.includes(op)));
  const traceAfter = await trace(next);
  assert.equal(traceAfter.length, fresh.decision.evidence.length);
  assert(traceAfter.every((op) => op.result && op.stop));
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
    correction,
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
      feedback: {
        side: body.change.side,
        line: body.change.line,
        end: body.change.end,
        candidate: body.change.candidate,
        quoted: true,
        distinctApproval: true,
        requestsBeforeApproval: 0,
        newOperations: traceAfter.length,
        tests: fresh.tests.map((t) => t.status),
      },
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
  const { session, input, intent, decisionIntent } = result.correction;
  for (const original of [intent, decisionIntent]) {
    const reply = await read({ action: 'lookup', intent: original.key });
    assert.deepEqual(reply.intent, original);
  }
  const thread = await client.call('conversations.get', { project, session });
  assert.equal(thread.history.filter((turn) => turn.input === input).length, 1);
  const latest = await read({ action: 'review', run: next });
  assert.deepEqual(latest.proof, fixed);
  assert.deepEqual(latest.tickets, []);
  assert.deepEqual(await client.call('runs.list', { project }), runs);
  assert.deepEqual(await client.call('usage.get', { project }), used);
  assert.deepEqual(await p.approvals(), []);
}

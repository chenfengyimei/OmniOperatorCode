// E20 uses the real F-C baseline. The other amount modes deliberately start
// with a hardcoded first fix and cannot be combined with a live trial.
import assert from 'node:assert/strict';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';

export const plan = 'Plan checks for refund sign, payments and an optional fee.';
export const repair =
  'Fix the two arithmetic bugs in the synthetic billing project. Use exactly six tool calls, one per message. ' +
  'Run unit once to observe failure. Read packages/amount/index.mjs and edit only the expression refund ? cents : cents to refund ? -cents : cents. ' +
  'Read packages/fees/index.mjs and edit only cents - fee to cents + fee. Preserve comments, spacing and line endings. ' +
  'Run unit again to observe success. Never edit tests. Request independent review.';

export function e20Mode(args, env) {
  const kit = args.find((a) => !a.startsWith('--'));
  const live = args.includes('--live');
  assert(kit && !env.CI && !env.OMNI_WEB_SCREENSHOTS && env.OMNI_GIT_PROFILE);
  assert.deepEqual(args.toSorted(), [kit, '--web', '--web-e20', ...(live ? ['--live'] : [])].sort());
  if (live) {
    assert(
      env.OPENCODE_GO_API_KEY && env.OMNI_PRODUCT_ACCOUNT,
      'E20 needs the trusted Go process and account',
    );
    const ledger = lstatSync(join(env.OMNI_PRODUCT_ACCOUNT, 'product-phase6.sqlite'));
    assert(ledger.isFile() && ledger.size > 0, 'Use the existing account');
  } else assert(!env.OPENCODE_GO_API_KEY && !env.OMNI_PRODUCT_ACCOUNT, 'Isolate the offline rehearsal');
  return 'e20';
}

export function checkAccount(go, trusted, ledger) {
  assert.equal(go.model, 'deepseek-v4.1-flash');
  assert.deepEqual(go, trusted);
  assert.equal(ledger.totals().pending, 0, 'E20 needs reconciliation of the original reservation');
}

export function checkApproval(item, pending, target, expected, recheck, originalRun) {
  assert(item && pending && item.run === pending.run && item.digest === pending.digest);
  assert(pending.state === 'pending' && pending.id === item.run);
  assert(item.action === pending.action && item.revision === pending.revision && item.state === 'pending');
  assert(item.provider === target.provider && item.model === target.model);
  const { prompt, endpoint, model, spec } = pending.scope;
  assert(endpoint === target.endpoint && model === target.model && item.prompt === prompt);
  assert.equal(prompt, recheck ? 'Verify fixed candidate ' + recheck : expected);
  if (!spec) {
    assert(!recheck && item.action === 'disclose' && !item.scope && expected !== repair);
    return;
  }
  assert(item.action === 'execute' && expected === repair);
  if (recheck) {
    assert(originalRun && spec.verification === originalRun && originalRun !== item.run);
    assert(spec.base === recheck && !spec.independentReview);
    assert.deepEqual(spec.writable, []);
  } else assert(!spec.verification && spec.independentReview === true);
  assert.equal(spec.disclose, target.provider === 'go' ? 'go' : undefined);
  assert(spec.extensions.length === 0 && spec.extras.length === 0);
  assert(!spec.mirror && !spec.https && !spec.terminal && !spec.mandate && !spec.testSelection);
  assert(spec.image === target.image && spec.executableDigest === target.executableDigest);
  assert.deepEqual(spec.suite, {
    program: 'node',
    args: ['amount.test.mjs'],
    cwd: '.',
    shell: false,
    environmentRefs: [],
    timeoutMs: 2200,
  });
  assert.deepEqual(item.scope.files, spec.files);
  assert.deepEqual(item.scope.writable, spec.writable);
  assert.equal(item.scope.base, spec.base);
}

export function summaryPrompt(commit, tests, count) {
  assert.match(commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(tests, ['failed', 'passed']);
  assert.equal(count, 2);
  return (
    'Summarize these verified synthetic facts in one English sentence. Use the words failed, passed and committed and include the short commit ID. ' +
    JSON.stringify({
      workers: count,
      tests,
      verification: 'passed',
      delivery: 'committed',
      commit: commit.slice(0, 12),
    })
  );
}

// Only the loopback responder consumes this request. Managed Main wraps
// the user text in its objective field, including for single-turn consults.
export function localSummary(messages) {
  const { objective } = JSON.parse(messages.find((m) => m.role === 'user').content);
  if (!objective?.startsWith('Summarize these verified synthetic facts')) return;
  const { commit } = JSON.parse(objective.slice(objective.indexOf('{')));
  assert.match(commit, /^[0-9a-f]{12}$/);
  return (
    'The first test failed, the fix and verification passed, and the changes were committed as ' +
    commit +
    '.'
  );
}

export function verifySummary(answer, commit) {
  assert(typeof answer === 'string' && /\bfailed\b/i.test(answer) && /\bpassed\b/i.test(answer));
  assert(/\bcommitted\b/i.test(answer) && answer.includes(commit.slice(0, 12)));
}

export function summaryUsage(before, after) {
  for (const u of [before, after]) assert(u.unknown === 0 && u.reserved === 0);
  assert.equal(before.project, after.project);
  const delta = Object.fromEntries(
    ['requests', 'tokens', 'cost', 'unknown', 'reserved'].map((k) => [k, after[k] - before[k]]),
  );
  assert.equal(delta.requests, 1);
  assert(
    Number.isSafeInteger(delta.tokens) &&
      delta.tokens > 0 &&
      delta.tokens <= 16384 &&
      delta.cost === delta.tokens,
  );
  return delta;
}

export async function verifyE20({ pkg, root, project, client, p, amount, result }) {
  const { workbench } = await pkg('product-sdk', 'workbench-v1');
  const trust = (await p.status()).revision;
  const ask = (body, generation) => workbench({ project, trust, generation, body }, root);
  const { generation } = await ask({ action: 'open' }, 0);
  const read = (body) => ask(body, generation);
  const { run, recheck, commit, used } = result;
  const view = await read({ action: 'review', run });
  assert.equal(view.decision.candidate, amount.candidate);
  assert.equal(view.proof?.job, recheck);
  assert.equal(view.proof.state, 'passed');
  assert.deepEqual(view.delivery, { kinds: [], pendingUntil: 0 });
  assert.deepEqual(
    (await read({ action: 'recent', after: 0 })).tickets
      .reverse()
      .map((t) => [t.kind, t.state, t.run, t.candidate]),
    [
      ['apply', 'applied', run, amount.candidate],
      ['commit', 'committed', run, amount.candidate],
    ],
  );
  for (const [job, count] of [
    [run, 6],
    [recheck, 1],
  ]) {
    const trace = await read({ action: 'toolTrace', run: job });
    assert.equal(trace.approval, 'approved');
    assert.deepEqual(
      trace.operations,
      Array.from({ length: count }, (_, i) => ({ ordinal: i + 1, result: true, stop: true })),
    );
  }
  const runs = await client.call('runs.list', { project });
  assert.deepEqual(
    runs.map((r) => r.mode).sort(),
    result.legacyModes ? ['ask', 'build', 'build', 'plan'] : ['ask', 'ask', 'build', 'build'],
  );
  assert(runs.every((r) => r.state === 'completed'));
  verifySummary(runs.find((r) => r.mode === 'ask' && r.id === result.summary)?.answer, commit);
  assert.deepEqual(await p.approvals(), []);
  assert.deepEqual(await client.call('usage.get', { project }), used);
  assert.equal(amount.verify('committed').head, commit);
  return generation;
}

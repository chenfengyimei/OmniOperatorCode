// No engine or program execution. Only the trusted F-C fixture defines the two allowed edits.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { amountMode, amounts, manualAmountMode, observeDelivery } from './web-amount.mjs';
import {
  checkAccount,
  checkApproval,
  e20Mode,
  localSummary,
  plan,
  repair,
  summaryPrompt,
  summaryUsage,
  verifySummary,
} from './web-e20.mjs';
import { verifyFeedback } from './web-journey.mjs';
import { manualAmount } from './web-manual-amount.mjs';

// E20 is a separate trial. No environment or live process is inherited here.
{
  const args = ['--web', '--web-e20', 'kit'];
  const env = { OMNI_GIT_PROFILE: 'private' };
  assert.equal(e20Mode(args, env), 'e20');
  for (const extra of [
    '--live',
    '--web-amount=commit',
    '--intervene',
    '--publish-lab',
    '--web-e20',
    '--manual',
    'kit',
  ])
    assert.throws(() => e20Mode([...args, extra], env));
  for (const key of ['OPENCODE_GO_API_KEY', 'OMNI_PRODUCT_ACCOUNT', 'OMNI_WEB_SCREENSHOTS', 'CI'])
    assert.throws(() => e20Mode(args, { ...env, [key]: 'present' }));
  const go = { base: 'https://example.invalid', model: 'deepseek-v4.1-flash' };
  const ledger = { totals: () => ({ pending: 0 }) };
  checkAccount(go, go, ledger);
  assert.throws(() => checkAccount(go, go, { totals: () => ({ pending: 1 }) }));
  assert.throws(() => checkAccount({ ...go, base: 'elsewhere' }, go, ledger));
  assert.throws(() => checkAccount({ ...go, model: 'other' }, go, ledger));
  const target = {
    model: 'local',
    provider: 'local',
    endpoint: 'loopback',
    image: 'image',
    executableDigest: 'tool',
  };
  const prompt = 'Return an actionable plan only.\n' + plan;
  const item = {
    run: 'run',
    digest: 'scope',
    revision: 1,
    model: 'local',
    provider: 'local',
    prompt,
    state: 'pending',
    action: 'disclose',
    scope: null,
  };
  const pending = { ...item, id: item.run, scope: { prompt, model: 'local', endpoint: 'loopback' } };
  checkApproval(item, pending, target, prompt);
  for (const change of [
    { run: 'another' },
    { digest: 'forged' },
    { provider: 'go' },
    { prompt: 'changed' },
    { revision: 2 },
    { state: 'approved' },
  ])
    assert.throws(() => checkApproval({ ...item, ...change }, pending, target, prompt));
  assert.throws(() => checkApproval(item, pending, { ...target, endpoint: 'elsewhere' }, prompt));
  const scope = { base: 'base', files: ['one', 'two', 'test'], writable: ['one', 'two'] };
  const spec = {
    ...scope,
    image: 'image',
    executableDigest: 'tool',
    suite: {
      program: 'node',
      shell: false,
      args: ['amount.test.mjs'],
      cwd: '.',
      environmentRefs: [],
      timeoutMs: 2200,
    },
    extras: [],
    extensions: [],
    independentReview: true,
  };
  const execute = { ...item, prompt: repair, action: 'execute', scope };
  const approved = { ...pending, action: 'execute', scope: { ...pending.scope, prompt: repair, spec } };
  checkApproval(execute, approved, target, repair);
  for (const change of [
    { terminal: {} },
    { extensions: ['extra'] },
    { disclose: 'go' },
    { suite: { ...spec.suite, shell: true } },
  ])
    assert.throws(() =>
      checkApproval(
        execute,
        { ...approved, scope: { ...approved.scope, spec: { ...spec, ...change } } },
        target,
        repair,
      ),
    );
  assert.throws(() =>
    checkApproval(
      { ...execute, scope: { ...scope, writable: ['one', 'two', 'test'] } },
      approved,
      target,
      repair,
    ),
  );
  assert.throws(() => checkApproval(execute, approved, target, repair, 'different'));
  const recheck = {
    ...execute,
    run: 'second',
    prompt: 'Verify fixed candidate fixed',
    scope: { ...scope, base: 'fixed', writable: [] },
  };
  const second = {
    ...approved,
    id: recheck.run,
    run: recheck.run,
    scope: {
      ...approved.scope,
      prompt: recheck.prompt,
      spec: { ...spec, ...recheck.scope, verification: execute.run, independentReview: undefined },
    },
  };
  checkApproval(recheck, second, target, repair, 'fixed', execute.run);
  assert.throws(() => checkApproval(recheck, second, target, repair, 'fixed', 'another'));
  assert.throws(() => checkApproval(recheck, second, target, repair, 'other', execute.run));
  const commit = '1'.repeat(40);
  const objective = summaryPrompt(commit, ['failed', 'passed'], 2);
  const answer = localSummary([{ role: 'user', content: JSON.stringify({ objective }) }]);
  verifySummary(answer, commit);
  assert.equal(localSummary([{ role: 'user', content: JSON.stringify({ objective: plan }) }]), undefined);
  assert.throws(() => verifySummary(answer, '2'.repeat(40)));
  assert.throws(() => verifySummary(answer.replace('failed', 'unknown'), commit));
  assert.throws(() => summaryPrompt(commit, ['passed', 'failed'], 2));
  const before = { project: 'trial', requests: 10, tokens: 400, cost: 400, reserved: 0, unknown: 0 };
  const after = { ...before, requests: 11, tokens: 440, cost: 440 };
  assert.deepEqual(summaryUsage(before, after), {
    requests: 1,
    tokens: 40,
    cost: 40,
    reserved: 0,
    unknown: 0,
  });
  for (const change of [
    { requests: 12 },
    { cost: 441 },
    { project: 'other' },
    { unknown: 1 },
    { reserved: 1 },
    { tokens: 16785, cost: 16785 },
  ])
    assert.throws(() => summaryUsage(before, { ...after, ...change }));
  assert.throws(() => summaryUsage({ ...before, unknown: 1 }, after));
}

const flags = ['--web', '--intervene', '--inspect-governance', '--web-amount=undo', 'kit'];
assert.equal(amountMode(flags), 'undo');
const slow = '--web-slow-guest=' + 'a'.repeat(64) + ',' + 'b'.repeat(64);
const timing = '--web-trace-wsl';
for (const mode of ['undo', 'commit'])
  assert.equal(amountMode([...flags.map((s) => s.replace('undo', mode)), timing]), mode);
for (const extra of [timing, slow, '--live', '--manual', '--web-link-cut'])
  assert.throws(() => amountMode([...flags, timing, extra]));
assert.throws(() => amountMode([...flags.map((s) => s.replace('undo', 'index')), timing]));
const dir = mkdtempSync(join(tmpdir(), 'oc-amount-observation-'));
try {
  let reads = 0;
  const result = { mode: 'commit', tickets: [['commit', 'committed']], finalReopens: 2 };
  const timeout = Object.assign(new Error('observation timeout'), { code: 'ETIMEDOUT' });
  const observe = () => {
    reads++;
    throw timeout;
  };
  await assert.rejects(observeDelivery(dir, result, observe), (e) => e === timeout);
  const saved = () => JSON.parse(readFileSync(join(dir, 'delivery-before-observation.json'), 'utf8'));
  assert.deepEqual(saved(), { status: 'observation pending', result });
  await assert.rejects(observeDelivery(dir, { mode: 'undo' }, observe), { code: 'EEXIST' });
  assert.equal(reads, 1);
  assert.deepEqual(saved().result, result);
  const next = mkdtempSync(join(dir, 'independent-'));
  assert.deepEqual(await observeDelivery(next, result, async () => ({ host: [] })), { host: [] });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
assert.equal(amountMode([...flags, slow]), 'undo');
assert.throws(() => amountMode([...flags, slow, slow]));
assert.throws(() => amountMode([...flags, slow.slice(0, -1)]));
assert.throws(() => amountMode([...flags, slow, '--live']));
assert.throws(() => amountMode([...flags.map((s) => s.replace('undo', 'commit')), slow]));
assert.equal(amountMode(flags.map((s) => s.replace('undo', 'window'))), 'window');
for (const change of [
  '--live',
  '--web-extensions',
  '--web-amount=commit',
  '--web-cuts',
  '--manual',
  '--publish-lab',
  'other-kit',
])
  assert.throws(() => amountMode([...flags, change]));
assert.throws(() => amountMode(flags.slice(1)));
assert.throws(() => amountMode(flags.map((s) => s.replace('undo', 'unknown'))));
const manual = ['--manual-amount=undo', '--web', 'kit'];
assert.equal(manualAmountMode(manual), 'undo');
assert.equal(manualAmountMode(['kit', '--web', '--manual-amount=commit']), 'commit');
assert.throws(() => manualAmountMode(manual.slice(0, -1)));
assert.throws(() => manualAmountMode(['--manual-amount=window', '--web', 'kit']));
for (const extra of [...flags, '--manual', '--live', '--web-cuts', '--manual-amount=commit', slow])
  assert.throws(() => manualAmountMode([...manual, extra]));
assert.throws(() => amountMode([...flags, manual[0]]));
const initial = {
  'packages/amount/index.mjs': '  return refund ? cents : cents;\n',
  'packages/fees/index.mjs': '  return cents - fee;\r\n',
  'RATES.md': 'private',
  'amount.test.mjs': 'fixed',
};
const result = amounts(initial);
assert.deepEqual(result.fixed, {
  ...initial,
  'packages/amount/index.mjs': '  return refund ? -cents : cents;\n',
  'packages/fees/index.mjs': '  return cents + fee;\r\n',
});
assert.deepEqual(result.writable, ['packages/amount/index.mjs', 'packages/fees/index.mjs']);
assert.deepEqual(result.files, [...result.writable, 'amount.test.mjs']);
assert.throws(() =>
  amounts({ ...initial, 'packages/fees/index.mjs': 'ambiguous cents - fee + cents - fee' }),
);
assert.throws(() => amounts({ ...initial, 'packages/amount/index.mjs': 'missing return' }));
const change = { file: result.writable[0], line: 2, end: 2, side: 'candidate' };
const command = { text: 'Inspect this line', run: 'a-b-test', change };
const header =
  command.text + '\n\n[Diff reference ' + JSON.stringify({ run: command.run, ...change }) + ']\n';
for (const line of [
  'module.exports=(a,b)=>a+b;',
  '  return refund ? -120 : cents;\n',
  '  return cents + fee;\r\n',
]) {
  verifyFeedback(header + line, command, line);
  for (const altered of [
    line.trimEnd() + '\n\n',
    line + 'extra',
    line.replace('return', 'throw').replace('a+b', 'a-b'),
  ])
    assert.throws(() => verifyFeedback(header + altered, command, line));
  assert.throws(() => verifyFeedback(header + line, { ...command, change: { ...change, line: 1 } }, line));
}

// Four operator checkpoints, one reopen after apply, then two final reads.
// The native browser and isolated engine are tested separately.
async function checkNative(mode, fault) {
  let step = 0,
    generation = 1,
    corrections = 0;
  const runs = ['plan', 'build', 'ask', 'build', 'build', 'build'].map((mode, id) => ({
    id,
    key: 'r' + id,
    mode,
    project: 'test',
    session: id ? 'task' : 'plan',
    state: 'completed',
  }));
  const tickets = ['apply', mode].map((kind, id) => ({
    id: 't' + id,
    kind,
    run: 4,
    parent: 'head',
    candidate: 'fixed',
    base: 'base',
    files: result.writable,
    state: id ? (mode === 'undo' ? 'restored' : 'committed') : 'applied',
    ...(kind === 'commit' && { commit: 'new' }),
  }));
  const quoted =
    'Review\n\n[Diff reference ' +
    JSON.stringify({
      run: 1,
      ...change,
      line: fault === 'line' ? 1 : 2,
      digest: 'digest',
      base: 'base',
      candidate: 'draft',
    }) +
    ']\n  return refund ? -120 : cents;\n';
  const builds = () => (step ? [1, 3, 4, 5] : [1, 3]);
  const delivered = () => tickets.slice(0, Math.max(0, step - 1));
  const intents = () =>
    [
      ...['submit', 'submit', 'feedback', 'verify', fault === 'submit' ? 'submit' : 'feedback', 'verify']
        .slice(0, step ? 6 : 4)
        .flatMap((action, reference) => [
          { key: 'r' + reference, action, reference },
          ...(builds().includes(reference) ? [{ key: 'd' + reference, action: 'decide', reference }] : []),
        ]),
      ...delivered().flatMap(({ id }) =>
        ['prepare', 'confirm'].map((action) => ({ key: action + id, action, reference: id })),
      ),
    ].map((row) => ({ ...row, state: 'accepted' }));
  const workbench = async ({ body: { action, run, ticket, intent } }) => {
    if (action === 'open') return { generation };
    if (action === 'recent')
      return { items: intents().reverse(), tickets: delivered().reverse(), next: null };
    if (action === 'lookup')
      return {
        intent: fault === 'stale' && generation === 4 ? null : intents().find((r) => r.key === intent),
      };
    if (action === 'ticket') return delivered().find((t) => t.id === ticket);
    if (action === 'toolTrace')
      return {
        approval: 'approved',
        operations: Array.from({ length: run === 1 || run === 4 ? 6 : 1 }, (_, i) => ({
          ordinal: i + 1,
          result: true,
          stop: fault !== 'stop',
        })),
      };
    assert.equal(action, 'review');
    const first = run === 1;
    const candidate = first ? 'draft' : 'fixed';
    return {
      decision: {
        id: run,
        base: 'base',
        candidate,
        evidence: Array.from({ length: 6 }, (_, i) => candidate + i),
      },
      tests: [
        { status: 'failed', exit: 1 },
        { status: 'passed', exit: 0 },
      ],
      changes: result.writable.map((file) => ({ file, to: 'digest' })),
      proof: {
        job: first ? 3 : 5,
        candidate,
        state: 'passed',
        digest: (first ? 'a' : 'b').repeat(64),
        test: { exit: 0, operation: candidate + '-verify' },
      },
      tickets: first ? [] : delivered(),
      delivery: {
        pendingUntil: 0,
        kinds: step === 2 ? ['undo', 'commit'] : step === 3 && mode === 'commit' ? [] : ['apply'],
      },
    };
  };
  const trial = manualAmount({
    mark() {},
    project: 'test',
    pkg: async () => ({ workbench }),
    amount: {
      mode,
      base: 'base',
      first: 'draft',
      candidate: 'fixed',
      parent: 'head',
      writable: result.writable,
      bridged: true,
      correct() {
        corrections++;
      },
      verify: (state) => ({ state, head: state === 'committed' ? 'new' : 'head' }),
      restart: async () => {
        assert(step >= 2);
        generation++;
        return {};
      },
    },
    p: {
      status: async () => ({ revision: 1 }),
      approvals: async () => [],
      inspect: async () => ({ unresolved: [], bridges: builds().map((run) => ({ run, verified: true })) }),
    },
    client: {
      async call(method) {
        if (method === 'runs.list') return runs.slice(0, step ? 6 : 4);
        if (method === 'conversations.get')
          return { history: [{}, { input: quoted }, {}, { input: quoted }, {}].slice(0, step ? 5 : 3) };
        assert.equal(method, 'usage.get');
        return {
          unknown: fault === 'unknown' ? 1 : 0,
          reserved: 0,
          requests: step ? 20 : 11,
          tokens: step ? 800 : 440,
        };
      },
    },
  });
  for (const command of ['correct', 'ready', 'reopen', 'finish']) {
    assert.equal(trial.next(), command);
    const row = await trial.check();
    if (step++ === 3) assert(row.verified && row.finalReopens === 2 && row.mode === mode);
    else assert.equal(row, undefined);
  }
  assert.equal(corrections, 1);
  assert.equal(generation, 4);
}
for (const mode of ['undo', 'commit']) await checkNative(mode);
for (const fault of ['submit', 'line', 'stop', 'unknown', 'stale'])
  await assert.rejects(checkNative('undo', fault), /Manual F-C observation failed/);
console.log('F-C trial modes, pinned edits, read-only scope, line endings and manual observations checked');

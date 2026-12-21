// The native browser owns all requests and approvals. The terminal reads the
// original intents, pins the two proofs, and restarts only a settled fixture.
import assert from 'node:assert/strict';

const commands = ['correct', 'ready', 'reopen', 'finish'];

async function inspect({ amount, client, p, project, root, pkg, mark }, step) {
  const stage = (section) => mark(`manual-${commands[step]}-${section}`);
  stage('intents');
  const { workbench } = await pkg('product-sdk', 'workbench-v1');
  const trust = (await p.status()).revision;
  const ask = (body, generation) => workbench({ project, trust, generation, body }, root);
  const { generation } = await ask({ action: 'open' }, 0);
  const read = (body) => ask(body, generation);
  const runs = await client.call('runs.list', { project });
  const { items, tickets, next } = await read({ action: 'recent', after: 0 });
  assert.equal(next, null);
  assert(items.every((intent) => intent.state === 'accepted'));
  assert.equal(new Set(items.map((i) => i.key)).size, items.length);
  for (const row of items) assert.deepEqual((await read({ action: 'lookup', intent: row.key })).intent, row);
  const refs = (action) =>
    items
      .filter((i) => i.action === action)
      .reverse()
      .map((i) => i.reference);
  const [plan, draft, question, check, repair, recheck] = runs;
  const builds = step ? [draft, check, repair, recheck] : [draft, check];
  assert.equal(runs.length, step ? 6 : 4);
  assert(runs.every((r) => r.state === 'completed' && r.project === project));
  assert(['plan', 'ask'].includes(plan.mode));
  assert.notEqual(plan.session, draft.session);
  assert.equal(question.mode, 'ask');
  assert.equal(question.session, draft.session);
  assert(builds.every((r) => r.mode === 'build' && r.session === draft.session));
  const actions = ['submit', 'submit', 'feedback', 'verify', 'feedback', 'verify'];
  assert.equal(new Set(runs.map((r) => r.id)).size, runs.length);
  for (const [i, run] of runs.entries()) {
    const receipt = items.find((entry) => entry.key === run.key);
    assert.equal(receipt.action, actions[i]);
    assert.equal(receipt.reference, run.id);
  }
  assert.deepEqual(
    refs('decide'),
    builds.map((r) => r.id),
  );
  const info = await p.inspect();
  stage('settlement');
  assert.deepEqual(info.unresolved, []);
  assert.deepEqual(await p.approvals(), []);
  assert.deepEqual(
    info.bridges.map((b) => b.run),
    amount.bridged ? refs('decide') : [],
  );
  assert(info.bridges.every((b) => b.verified));
  const used = await client.call('usage.get', { project });
  assert.equal(used.unknown, 0);
  assert.equal(used.reserved, 0);
  assert.equal(used.requests, step ? 20 : 11);
  assert.equal(used.tokens, used.requests * 40);
  const operations = [];
  async function review(run, job, candidate) {
    stage(candidate === amount.first ? 'draft' : 'correction');
    const row = await read({ action: 'review', run: run.id });
    const { decision, tests, changes, proof } = row;
    assert.equal(decision.id, run.id);
    assert.equal(decision.base, amount.base);
    assert.equal(decision.candidate, candidate);
    assert.deepEqual(changes.map((c) => c.file).sort(), amount.writable);
    assert.deepEqual(
      tests.map((t) => [t.status, t.exit]),
      [
        ['failed', 1],
        ['passed', 0],
      ],
    );
    assert.equal(decision.evidence.length, 6);
    assert.equal(proof.state, 'passed');
    assert.equal(proof.candidate, candidate);
    assert.equal(proof.job, job.id);
    assert.equal(proof.test.exit, 0);
    assert.match(proof.digest, /^[a-f0-9]{64}$/);
    operations.push(...decision.evidence, proof.test.operation);
    for (const [id, count] of [
      [run.id, 6],
      [job.id, 1],
    ]) {
      const trace = await read({ action: 'toolTrace', run: id });
      assert.equal(trace.approval, 'approved');
      assert.deepEqual(
        trace.operations,
        Array.from({ length: count }, (_, i) => ({ ordinal: i + 1, result: true, stop: true })),
      );
    }
    return row;
  }
  const first = await review(draft, check, amount.first);
  assert.deepEqual(first.tickets, []);
  // Both feedback requests must bind to the exact same faulty line. Inspect
  // the host's resolved text as well as the receipt action, never plain submit.
  stage('feedback');
  const { history } = await client.call('conversations.get', { project, session: draft.session });
  assert.equal(history.length, runs.length - 1);
  const file = amount.writable[0];
  const digest = first.changes.find((r) => r.file === file).to;
  for (const i of step ? [1, 3] : [1]) {
    const quote = /^[^\n]+\n\n\[Diff reference (.+)\]\n {2}return refund \? -120 : cents;\n$/.exec(
      history[i].input,
    );
    assert(quote);
    assert.deepEqual(JSON.parse(quote[1]), {
      run: draft.id,
      file,
      base: amount.base,
      candidate: amount.first,
      digest,
      side: 'candidate',
      line: 2,
      end: 2,
    });
  }
  const corrected = step && (await review(repair, recheck, amount.candidate));
  if (step) assert.notEqual(first.proof.digest, corrected.proof.digest);
  assert(operations.every((id) => typeof id === 'string' && id.length));
  assert.equal(new Set(operations).size, step ? 14 : 7);
  stage('tickets');
  const end = amount.mode === 'undo' ? 'restored' : 'committed';
  const state = ['original', 'original', 'applied', end][step];
  const expected = [
    ['apply', 'applied'],
    [amount.mode, end],
  ].slice(0, Math.max(0, step - 1));
  tickets.reverse();
  assert.deepEqual(
    tickets.map((t) => [t.kind, t.state]),
    expected,
  );
  if (step) {
    assert.deepEqual(corrected.tickets, tickets);
    assert.deepEqual(corrected.delivery, {
      kinds: state === 'applied' ? ['undo', 'commit'] : state === 'committed' ? [] : ['apply'],
      pendingUntil: 0,
    });
  }
  for (const action of ['prepare', 'confirm'])
    assert.deepEqual(
      refs(action),
      tickets.map((t) => t.id),
    );
  for (const t of tickets) {
    assert.equal(t.run, repair.id);
    assert.equal(t.parent, amount.parent);
    assert.equal(t.base, amount.base);
    assert.equal(t.candidate, amount.candidate);
    assert.deepEqual(t.files.toSorted(), amount.writable);
    assert.deepEqual(await read({ action: 'ticket', ticket: t.id }), t);
  }
  stage('files');
  const checkpoint = amount.verify(state);
  if (state === 'committed') assert.equal(checkpoint.head, tickets[1].commit);
  return {
    generation,
    rows: items.reverse(),
    proofs: step ? [first.proof, corrected.proof] : [first.proof],
    used,
    tickets,
    checkpoint,
  };
}

export function manualAmount(options) {
  const { amount } = options;
  assert(!options.live && !options.exercise && ['undo', 'commit'].includes(amount.mode));
  const hints = [
    '先在 Chat 讨论方案，在新会话用 Super 开发。选退款候选第 2 行在 Chat 提问，复验初版，完成后输入 correct。不要写回。',
    '从初版重新选中该行，选择 Super并要求修正，复验新版。写回前输入 ready。',
    '仅写回修正后的候选。确认已写回后关闭测试页，输入 reopen。',
    '重新配对，核对原单，单独批准' +
      (amount.mode === 'undo' ? '撤销' : '本地提交') +
      '。完成后关闭测试页，输入 finish。',
  ];
  let step = 0,
    previous;
  return {
    next: () => commands[step],
    hint: () => hints[step],
    async check() {
      options.mark('manual-' + commands[step]);
      try {
        const { generation, ...observed } = await inspect(options, step);
        if (previous) {
          for (const field of ['rows', 'proofs', 'tickets']) {
            assert.deepEqual(observed[field].slice(0, previous[field].length), previous[field]);
          }
          if (step >= 2) assert.deepEqual(observed.used, previous.used);
        }
        if (!step) amount.correct();
        const generations = new Set([generation]);
        const restarts = [0, 0, 1, 2][step];
        for (let i = 0; i < restarts; i++) {
          options.mark(`manual-${commands[step]}-restart`);
          Object.assign(options, await amount.restart());
          const { generation: current, ...reopened } = await inspect(options, step);
          assert(!generations.has(current));
          generations.add(current);
          assert.deepEqual(reopened, observed);
        }
        previous = observed;
        if (++step === commands.length)
          return {
            manual: true,
            verified: true,
            mode: amount.mode,
            fixture: amount.fingerprint,
            platform: process.platform + '-' + process.arch,
            base: amount.base,
            first: amount.first,
            candidate: amount.candidate,
            tickets: observed.tickets.map((t) => [t.kind, t.state]),
            used: { ...observed.used, project: undefined },
            finalReopens: generations.size - 1,
            checkpoints: amount.checkpoints,
            distinctOperations: 14,
            externalModel: false,
            remote: false,
          };
      } catch {
        // Never expose original intent keys, host records or draft text via assertion output.
        throw Error(`Manual F-C observation failed at ${commands[step]}`);
      }
    },
  };
}

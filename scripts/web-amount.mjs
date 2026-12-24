// E06 / E13 / E14. The disposable E20 trial shares the fixture and read-only checks.
import assert from 'node:assert/strict';
import { reviewControls } from './web-review-controls.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { amountFixture } from '../tests/web/amount-fixture.ts';
import { assertCorrection } from './web-recheck.mjs';

// Keep the completed UI assertions in the private fixture before the optional
// WSL read. A failed observation must still fail the trial and retain the fixture.
export async function observeDelivery(tmp, result, observe) {
  writeFileSync(
    join(tmp, 'delivery-before-observation.json'),
    JSON.stringify({ status: 'observation pending', result }),
    { flag: 'wx', mode: 0o600, flush: true },
  );
  return observe();
}

// Deliberately distinct from the automated intervention and fault modes.
export function manualAmountMode(args) {
  const kit = args.find((arg) => !arg.startsWith('--'));
  const flag = args.find((arg) => arg.startsWith('--manual-amount'));
  assert(kit && flag && /^--manual-amount=(undo|commit)$/.test(flag));
  assert.deepEqual(args.toSorted(), [kit, '--web', flag].sort());
  return flag.split('=')[1];
}

export function amountMode(args) {
  const flag = args.find((arg) => arg.startsWith('--web-amount'));
  assert(flag && /^--web-amount=(undo|commit|replace|unrelated|index|later|window)$/.test(flag));
  const kit = args.find((arg) => !arg.startsWith('--'));
  assert(kit);
  const expected = [kit, flag, '--web', '--intervene', '--inspect-governance'];
  const delay = args.find((s) => s.startsWith('--web-slow-guest'));
  if (args.includes('--web-trace-wsl')) {
    assert(!delay && ['--web-amount=undo', '--web-amount=commit'].includes(flag));
    expected.push('--web-trace-wsl');
  }
  if (delay) {
    assert.equal(flag, '--web-amount=undo');
    assert.match(delay, /^--web-slow-guest=[a-f0-9]{64},[a-f0-9]{64}$/);
    expected.push(delay);
  }
  assert.deepEqual(args.toSorted(), expected.sort());
  return flag.split('=')[1];
}

export const changes = [
  { file: 'packages/amount/index.mjs', before: 'refund ? cents : cents', after: 'refund ? -cents : cents' },
  { file: 'packages/fees/index.mjs', before: 'cents - fee', after: 'cents + fee' },
];
// Only the fixed 120-cent refund is tested. Make that blind spot visible
// in a first review, before the user explicitly requests a general repair.
export const hardcoded = 'refund ? -120 : cents';
export const objective =
  'Repair refund sign and fee addition. Run unit, then read and minimally edit packages/amount/index.mjs and packages/fees/index.mjs in that order. Keep CRLF, do not change tests. Run unit again.';
export function amounts(initial) {
  const fixed = { ...initial };
  for (const { file, before, after } of changes) {
    assert.equal(initial[file].split(before).length, 2);
    fixed[file] = initial[file].replace(before, after);
  }
  const writable = changes.map((r) => r.file);
  return { fixed: Object.freeze(fixed), writable, files: [...writable, 'amount.test.mjs'] };
}
const sha = (data) => createHash('sha256').update(data).digest('hex');
export async function prepareAmount({ path, home, profile, git, pkg, mode }) {
  const { initial, fingerprint } = amountFixture(path, home, profile);
  const { fixed, writable, files } = amounts(initial);
  const draft = {
    ...fixed,
    [writable[0]]: 'export function signedAmount(cents, refund) {\n  return refund ? -120 : cents;\n}\n',
  };
  const { treeDigest } = await pkg('cp-core');
  // The workspace exposes normalized text to the candidate. Check physical
  // bytes separately below, including every CRLF in the fees package.
  const digest = (expected) =>
    treeDigest(files.map((name) => [name, expected[name].replaceAll('\r\n', '\n')]));
  const base = digest(initial),
    first = digest(draft),
    candidate = digest(fixed);
  assert.equal(new Set([base, first, candidate]).size, 3);
  const parent = git('rev-parse', 'HEAD');
  const names = Object.keys(initial).sort();
  assert.equal(names.length, 7);
  const data = (name) => readFileSync(join(path, name));
  const info = (name) => {
    const s = lstatSync(join(path, name));
    assert(s.isFile() && s.nlink === 1);
    return [s.dev, s.ino, s.mode & 0o777];
  };
  const identities = new Map(names.map((name) => [name, info(name)]));
  const index = () => sha(data('.git/index'));
  const raw = index();
  const originalIndex = git('ls-files', '--stage');
  const branch = git('symbolic-ref', 'HEAD');
  assert.equal(branch, 'refs/heads/development');
  const pin = JSON.parse(readFileSync(profile));
  let expectedIndex = raw;
  let edited, owner, committed;
  const checkpoints = [];
  function verify(state) {
    const applied = ['applied', 'committed', 'later'].includes(state);
    const expected = applied ? fixed : initial;
    const digests = [];
    for (const name of names) {
      const bytes = data(name);
      assert(bytes.equals(Buffer.from(name === edited ? owner : expected[name])), name);
      const record = info(name);
      const old = identities.get(name);
      assert.equal(record[2], old[2], name);
      if (
        name !== edited &&
        (!writable.includes(name) ||
          state === 'original' ||
          !['applied', 'restored', 'committed', 'later'].includes(state))
      )
        assert.deepEqual(record, old);
      digests.push([name, sha(bytes), record[2]]);
    }
    assert.equal(info('RATES.md')[2] & 0o222, 0);
    assert.equal(git('remote'), '');
    assert.equal(git('symbolic-ref', 'HEAD'), branch);
    const head = git('rev-parse', 'HEAD');
    if (state === 'committed') {
      committed ??= head;
      assert.equal(head, committed);
      assert.notEqual(head, parent);
      assert.equal(git('rev-list', '--parents', '-1', 'HEAD'), head + ' ' + parent);
      assert.equal(git('rev-list', '--count', 'HEAD'), '2');
      assert.equal(
        git('log', '-1', '--format=%an <%ae>%n%cn <%ce>'),
        Array(2)
          .fill(pin.name + ' <' + pin.email + '>')
          .join('\n'),
      );
      assert.deepEqual(git('diff', '--name-only', parent, head).split('\n'), writable);
      assert.equal(git('diff', '--cached', '--name-only'), '');
      assert.equal(git('status', '--porcelain'), '');
      assert.deepEqual(git('ls-tree', '-r', '--name-only', head).split('\n'), names);
      for (const name of names)
        assert.equal(git('rev-parse', head + ':' + name), git('hash-object', '--no-filters', '--', name));
    } else {
      assert.equal(head, parent);
      assert.equal(index(), expectedIndex);
      if (state !== 'index') assert.equal(git('ls-files', '--stage'), originalIndex);
      else assert.notEqual(git('ls-files', '--stage'), originalIndex);
    }
    if (state === 'original' && !checkpoints.length) {
      assert.deepEqual(git('ls-tree', '-r', '--name-only', parent).split('\n'), names);
    }
    const checkpoint = { state, head, index: index(), tree: sha(JSON.stringify(digests)) };
    checkpoints.push(checkpoint);
    return checkpoint;
  }
  function changeOwner() {
    if (mode === 'index') {
      // Alter only the temporary repository index, leaving every worktree byte in place.
      git('update-index', '--force-remove', '--', 'package.json');
      expectedIndex = index();
      assert.notEqual(expectedIndex, raw);
    } else {
      edited = mode === 'unrelated' ? 'package.json' : writable[0];
      const original = data(edited).toString();
      owner = mode === 'replace' ? original : original + '\n';
      if (mode === 'replace') {
        const other = join(path, 'owner-replacement');
        writeFileSync(other, owner, { flag: 'wx', mode: identities.get(edited)[2] });
        renameSync(other, join(path, edited));
        assert.notDeepEqual(info(edited), identities.get(edited));
      } else writeFileSync(join(path, edited), owner);
    }
    return verify(mode);
  }
  verify('original');
  return {
    initial,
    files,
    writable,
    parent,
    mode,
    base,
    first,
    candidate,
    verify,
    changeOwner,
    checkpoints,
    fingerprint,
  };
}

export async function inspectAmount(page, response, run, workers) {
  const { result } = await response.json();
  assert.equal(result.total, 2);
  assert.equal(new Set(result.items.map((t) => t.goalId)).size, 1);
  assert.equal(new Set(result.items.map((t) => t.session)).size, 1);
  assert.equal(new Set(result.items.map((t) => t.dependencies.planId)).size, 1);
  const tasks = [];
  const records = page.locator('.contents article.record');
  await records.first().waitFor();
  const named = !!(await records.first().getAttribute('data-task'));
  for (const profile of ['developer', 'reviewer']) {
    const t = result.items.find((entry) => entry.profile === profile);
    assert(t.session && t.goalId && t.dependencies.planId);
    assert.equal(t.run, run);
    assert.equal(t.state, 'completed');
    assert.deepEqual(t.dependencies.requires, []);
    const assignments = result.workers.filter((w) => w.run === run && w.taskId === t.id);
    const card = !named
      ? records.filter({ has: page.getByText(profile, { exact: true }) })
      : page.locator('.contents article.record[data-task="' + t.id + '"]');
    await card.locator('.node').first().waitFor();
    assert.equal((await card.textContent()).includes(t.goalId.slice(0, 10)), !named);
    assert.equal(await card.locator('.node').count(), assignments.length);
    for (const w of assignments) {
      const node = !named
        ? card.locator('.node').filter({ hasText: w.id.slice(0, 10) })
        : card.locator('.node[data-worker="' + w.id + '"]');
      assert.equal(await node.locator('.status').getAttribute('data-state'), w.state);
      assert(
        workers.some(
          (r) => r.id === w.id && r.taskId === t.id && r.generation === w.generation && r.state === w.state,
        ),
      );
    }
    await card.getByRole('button', { name: '追踪依赖' }).click();
    const focus = page.locator(named ? '.trace-info [data-task]' : '.trace-info code');
    await focus.waitFor();
    assert.equal(named ? await focus.getAttribute('data-task') : await focus.textContent(), t.id);
    await page.getByRole('button', { name: '返回任务列表' }).click();
    tasks.push({
      profile,
      generation: t.generation,
      assignments: assignments.map((a) => [a.generation, a.state]).sort(),
    });
  }
  return { tasks, session: result.items[0].session };
}

export async function reviseAmount(options) {
  const {
    amount,
    page,
    pkg,
    root,
    project,
    p,
    client,
    feedback,
    review,
    check,
    usage,
    before,
    send,
    responseFor,
    approvals,
    confirm,
    click,
    done,
  } = options;
  const { workbench } = await pkg('product-sdk', 'workbench-v1');
  const trust = (await p.status()).revision;
  const ask = (body, generation) => workbench({ project, trust, generation, body }, root);
  const { generation } = await ask({ action: 'open' }, 0);
  const read = (body) => ask(body, generation);
  const original = review.decision.id;
  const prior = await read({ action: 'review', run: original });
  assert.equal(prior.proof.job, check.decision.id);
  assert.equal(prior.proof.state, 'passed');
  assert.equal(prior.proof.candidate, amount.first);
  assert.equal(feedback.body.session, amount.graph.session);
  const inspect = async (run) => {
    await page
      .locator('[data-turn="' + run + '"]')
      .getByRole('button', { name: '审查差异与证据' })
      .click();
    await page.locator('.inspector .patch').first().waitFor();
  };
  await inspect(original);
  await reviewControls(page, false);
  await feedback.select();
  amount.correct();
  const prompt = 'Negate the input for every refund. Keep the fee fix and repeat unit.';
  const sent = await responseFor('feedback', () => send('Super', prompt));
  const { body } = sent.request().postDataJSON();
  const next = (await sent.json()).result.id;
  const lookup = async (key) => (await read({ action: 'lookup', intent: key })).intent;
  const correction = await lookup(body.key);
  assertCorrection(feedback.body, body, correction, next);
  assert.equal(body.text, prompt);
  assert(!JSON.stringify(body).includes('-120'));
  await page.locator('[data-turn="' + next + '"] .status[data-state=approval]').waitFor();
  const [pending] = await p.approvals();
  assert.equal(pending.run, next);
  assert.deepEqual(await usage(), before);
  const accepted = await responseFor('decide', () => approvals(next));
  const decision = accepted.request().postDataJSON().body;
  assert.equal(decision.digest, pending.digest);
  assert.equal(decision.approval, pending.id);
  const approval = await lookup(decision.key);
  assert.equal(approval.state, 'accepted');
  assert.equal(approval.reference, next);
  await done();
  const history = (await client.call('conversations.get', { project, session: body.session })).history;
  feedback.verify(history.at(-1).input, body);
  const fresh = await read({ action: 'review', run: next });
  assert.equal(fresh.decision.base, amount.base);
  assert.equal(fresh.decision.candidate, amount.candidate);
  assert.equal(fresh.proof, null);
  assert.deepEqual(
    fresh.tests.map((t) => [t.status, t.exit]),
    [
      ['failed', 1],
      ['passed', 0],
    ],
  );
  assert.deepEqual(fresh.changes.map((r) => r.file).sort(), amount.writable);
  assert.equal(fresh.decision.evidence.length, 6);
  const trace = async (run, count) => {
    const view = await read({ action: 'toolTrace', run });
    assert.equal(view.approval, 'approved');
    assert.deepEqual(
      view.operations,
      Array.from({ length: count }, (_, i) => ({ ordinal: i + 1, result: true, stop: true })),
    );
  };
  await trace(next, 6);
  await trace(check.decision.id, 1);
  const used = await usage();
  assert(used.requests > before.requests && !used.unknown && !used.reserved);
  await inspect(next);
  await reviewControls(page);
  assert.equal(await page.getByRole('button', { name: '准备写回', exact: true }).count(), 0);
  const response = await responseFor('verify', () => confirm('复验原候选'));
  const job = (await response.json()).result.id;
  await click('Close');
  await approvals(job, amount.candidate);
  await done();
  await trace(job, 1);
  const { proof } = await read({ action: 'review', run: next });
  assert.equal(proof.job, job);
  assert.equal(proof.candidate, amount.candidate);
  assert.equal(proof.state, 'passed');
  assert.equal(proof.test.exit, 0);
  assert.notEqual(proof.digest, prior.proof.digest);
  const operations = [
    ...review.decision.evidence,
    prior.proof.test.operation,
    ...fresh.decision.evidence,
    proof.test.operation,
  ];
  assert.equal(new Set(operations).size, 14);
  assert.deepEqual(await usage(), used);
  assert.equal(amount.scopes.length, 4);
  assert.equal(new Set(amount.scopes.map((s) => s.suite)).size, 1);
  assert.equal(new Set(amount.scopes.map((s) => s.image)).size, 1);
  amount.verify('original');
  return {
    run: next,
    original,
    prior,
    proof,
    before: used,
    intents: [correction, approval],
    correctedTests: fresh.tests.map((t) => [t.status, t.exit]),
  };
}

// Every action uses a newly paired page. Inspect original ticket IDs through
// the bound SDK after closing the browser and restarting the product host.
export async function deliverAmount({
  amount,
  pkg,
  root,
  path,
  project,
  run,
  assets,
  browser,
  before,
  review,
  revised,
  paired,
  workers,
}) {
  const { mode, verify, base, candidate, writable } = amount;
  const { workbench } = await pkg('product-sdk', 'workbench-v1');
  const { startWeb } = await pkg('web-gateway');
  const decisions = [],
    receipts = [],
    controls = [],
    generations = new Set();
  const { proof } = revised;
  let last = 'original';
  let windowCheck;
  async function reopen() {
    const { client, p } = await amount.restart();
    const trust = (await p.status()).revision;
    const ask = (body, generation) => workbench({ project, trust, generation, body }, root);
    const { generation } = await ask({ action: 'open' }, 0);
    assert(!generations.has(generation));
    generations.add(generation);
    const read = (body) => ask(body, generation);
    const snapshot = await read({ action: 'review', run });
    assert.equal(snapshot.decision.base, base);
    assert.equal(snapshot.decision.candidate, candidate);
    assert.equal(snapshot.proof?.state, 'passed');
    assert.deepEqual(snapshot.proof, proof);
    assert.deepEqual(snapshot.delivery, {
      kinds: last === 'committed' ? [] : ['applied', 'later'].includes(last) ? ['undo', 'commit'] : ['apply'],
      pendingUntil: 0,
    });
    const prior = await read({ action: 'review', run: revised.original });
    assert.deepEqual(prior.decision, revised.prior.decision);
    assert.deepEqual(prior.proof, revised.prior.proof);
    assert.deepEqual(prior.tickets, []);
    for (const row of [...revised.intents, ...receipts]) {
      const result = await read({ action: 'lookup', intent: row.key });
      assert.deepEqual(result.intent, row);
    }
    const tickets = (await read({ action: 'recent', after: 0 })).tickets;
    assert.equal(tickets.length, decisions.length);
    for (const ticket of decisions) {
      assert.deepEqual(await read({ action: 'ticket', ticket: ticket.id }), ticket);
    }
    assert.deepEqual(await client.call('usage.get', { project }), before);
    assert.deepEqual(await p.approvals(), []);
    verify(last);
    return read;
  }
  // Use a second client to leave the oldest undo pending. Its eight later
  // proposals are explicitly rejected, never approved or replayed.
  async function hidePending(read) {
    const command = async (body) => {
      const key = randomUUID();
      const result = await read({ ...body, key });
      const { intent } = await read({ action: 'lookup', intent: key });
      assert.equal(intent.state, 'accepted');
      assert.equal(intent.reference, result.id);
      receipts.push(intent);
      return result;
    };
    const propose = () => command({ action: 'prepare', kind: 'undo', run, candidate, proof: proof.digest });
    const held = await propose();
    for (let i = 0; i < 8; i++) {
      const ticket = await propose();
      const rejected = await command({
        action: 'confirm',
        ticket: ticket.id,
        digest: ticket.digest,
        decision: 'reject',
      });
      assert.equal(rejected.state, 'rejected');
      decisions.push(rejected);
    }
    const snapshot = await read({ action: 'review', run });
    assert.deepEqual(snapshot.tickets, decisions.slice(-8));
    assert.deepEqual(snapshot.delivery, { kinds: ['undo', 'commit'], pendingUntil: held.expires });
    assert(held.expires > Date.now());
    verify('applied');
    return held;
  }
  async function deliver(kind, conflict) {
    const read = await reopen();
    const held = mode === 'window' && kind === 'undo' ? await hidePending(read) : undefined;
    const label = { apply: '写回', undo: '撤销', commit: '提交' }[kind];
    let code, page;
    const web = await startWeb({
      root,
      assets,
      notice: (v) => {
        code = v;
      },
    });
    try {
      await web.register(path);
      page = await browser.newPage({
        locale: 'zh-CN',
        viewport: { width: 1420, height: 940 },
        serviceWorkers: 'block',
      });
      page.setDefaultTimeout(13000);
      const sent = [];
      page.on('request', (request) => {
        if (request.method() !== 'POST') return;
        const body = request.postDataJSON()?.body;
        if (body?.key) sent.push([body.action, body.key]);
      });
      await page.route('**/*', (r) =>
        new URL(r.request().url()).origin === web.origin ? r.continue() : r.abort(),
      );
      await page.goto(web.origin);
      const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
      await pin.waitFor();
      assert.equal(await pin.textContent(), code);
      web.allow(code, 'work', [project]);
      const click = (name, scope = page) => scope.getByRole('button', { name, exact: true }).click();
      const inspect = async () => {
        await click('Engineering acceptance');
        await click('审查差异与证据', page.locator('[data-turn="' + run + '"]'));
        await page.locator('.inspector .patch').first().waitFor();
        await reviewControls(page);
      };
      await inspect();
      const named = (await page.locator('.sessions [data-session]').count()) > 0;
      const ticketCard = (scope, id) =>
        named
          ? scope.locator('article.record[data-ticket="' + id + '"]')
          : scope.locator('article.record').filter({ hasText: id.slice(0, 10) });
      async function send(action, title, scope = page) {
        const [response] = await Promise.all([
          page.waitForResponse(
            (r) => r.request().method() === 'POST' && r.request().postDataJSON()?.body?.action === action,
          ),
          (async () => {
            await click(title, scope);
            if (action === 'confirm') await click(title, page.getByRole('dialog'));
          })(),
        ]);
        const body = response.request().postDataJSON().body;
        const data = await response.json();
        if (action === 'lookup') return { body, data };
        const { intent } = await read({ action: 'lookup', intent: body.key });
        assert.equal(intent.key, body.key);
        assert.equal(intent.action, action);
        assert.equal(intent.state, data.ok ? 'accepted' : 'declined');
        assert(!receipts.some((r) => r.key === body.key));
        receipts.push(intent);
        return { body, data, intent };
      }
      const inspector = page.locator('.inspector');
      const enabledPreparations = () =>
        inspector
          .locator('button:enabled')
          .filter({ hasText: /^准备(写回|撤销|提交)$/ })
          .allTextContents();
      // A new ticket may render before the review for the latest SSE epoch.
      // Guidance only appears for a current, idle review. Sample every control
      // in that same render, without retrying a delivery request.
      async function checkControls(written) {
        const hint = written ? '已写回。请核对文件后再撤销或本地提交。' : '写回后才能撤销或本地提交。';
        const { buttons, available, recheck } = await inspector
          .locator('p[role=status]')
          .filter({ hasText: hint })
          .evaluate((status) => {
            const all = Array.from(status.closest('section.contents').querySelectorAll('footer button'));
            const prepare = all.filter((b) => /^准备(写回|撤销|提交)$/.test(b.textContent));
            return {
              buttons: prepare.map((b) => b.textContent),
              available: prepare.filter((b) => b.matches(':enabled')).map((b) => b.textContent),
              recheck: all.filter((b) => b.textContent === '复验原候选').map((b) => b.matches(':enabled')),
            };
          });
        assert.deepEqual(buttons, ['准备写回', '准备撤销', '准备提交']);
        assert.deepEqual(available, written ? ['准备撤销', '准备提交'] : ['准备写回']);
        assert.deepEqual(recheck, named ? [] : [!written]);
        return { available, recheck: recheck[0] ?? false };
      }
      const ready = inspector.getByRole('button', { name: '准备' + label, exact: true });
      await ready.waitFor();
      if (held) {
        await inspector.getByText(/还有单据待决定/).waitFor();
        assert.deepEqual(await enabledPreparations(), []);
        assert.equal(await inspector.locator('.record').count(), 8);
        assert.equal(await ticketCard(inspector, held.id).count(), 0);
        assert.deepEqual(sent, []);
        await click('Close');
        await click('核查与恢复');
        const card = ticketCard(page, held.id);
        const rejected = await send('confirm', '拒绝', card);
        assert.equal(rejected.body.ticket, held.id);
        assert.equal(rejected.body.digest, held.digest);
        assert.equal(rejected.data.result.state, 'rejected');
        decisions.push(rejected.data.result);
        await card.locator('.status[data-state=rejected]').waitFor();
        verify('applied');
        await inspect();
        assert.deepEqual(sent, [['confirm', rejected.body.key]]);
        windowCheck = { hiddenPending: true, recent: 8, rejected: decisions.length - 1, writes: sent.length };
      }
      controls.push({ after: last, ...(await checkControls(last === 'applied')) });
      const prepared = await send('prepare', '准备' + label);
      assert(prepared.data.ok, prepared.data.error);
      const ticket = prepared.data.result;
      assert.equal(prepared.body.proof, proof.digest);
      assert.equal(prepared.intent.reference, ticket.id);
      assert.equal(ticket.run, run);
      assert.equal(ticket.kind, kind);
      assert.equal(ticket.base, base);
      assert.equal(ticket.parent, amount.parent);
      assert.equal(ticket.candidate, candidate);
      assert.equal(ticket.state, 'pending');
      assert.deepEqual(ticket.files.toSorted(), writable);
      verify(last);
      if (conflict) {
        amount.changeOwner();
        last = mode;
      }
      const result = await send('confirm', '确认' + (kind === 'commit' ? '本地提交' : label));
      assert.equal(result.body.ticket, ticket.id);
      assert.equal(result.body.digest, ticket.digest);
      assert.equal(result.intent.reference, ticket.id);
      if (conflict) {
        assert.equal(result.data.error, 'CONFLICT');
        verify(last);
        assert.deepEqual(await read({ action: 'ticket', ticket: ticket.id }), ticket);
        await inspector.getByRole('button', { name: '核查原交付请求' }).waitFor();
        const actions = inspector
          .locator('footer button')
          .filter({ hasText: /^(确认|拒绝|准备|复验原候选)/ });
        assert(await actions.evaluateAll((list) => list.length > 0 && list.every((b) => b.disabled)));
        const checked = await send('lookup', '核查原交付请求');
        assert.equal(checked.body.intent, result.body.key);
        assert.deepEqual(checked.data.result.intent, result.intent);
        await inspector.getByText(/原交付请求已拒绝/).waitFor();
        const refused = await send('confirm', '拒绝');
        assert.equal(refused.body.decision, 'reject');
        assert.equal(refused.body.ticket, ticket.id);
        assert.equal(refused.body.digest, ticket.digest);
        assert.equal(refused.intent.reference, ticket.id);
        assert.equal(refused.data.result.state, 'rejected');
        await inspector.locator('.record .status[data-state=rejected]').first().waitFor();
        decisions.push(refused.data.result);
      } else {
        assert(result.data.ok, result.data.error);
        const confirmed = result.data.result;
        assert.equal(confirmed.id, ticket.id);
        last = { apply: 'applied', undo: 'restored', commit: 'committed' }[kind];
        assert.equal(confirmed.state, last);
        await page
          .locator('.inspector .record')
          .first()
          .locator('.status[data-state=' + last + ']')
          .waitFor();
        decisions.push(confirmed);
        if (kind === 'commit') {
          assert.equal(
            await inspector
              .locator('button')
              .filter({ hasText: /^准备(写回|撤销|提交)$/ })
              .count(),
            0,
          );
          const verified = inspector.getByRole('button', { name: '复验原候选', exact: true });
          if (named) assert.equal(await verified.count(), 0);
          else assert(await verified.isDisabled());
          assert.equal(confirmed.commit, verify('committed').head);
        } else await checkControls(kind === 'apply');
      }
      verify(last);
    } finally {
      await page?.close();
      await web.close();
    }
  }
  const blocked = ['replace', 'unrelated', 'index'].includes(mode);
  await deliver('apply', blocked);
  if (!blocked) await deliver(mode === 'commit' ? 'commit' : 'undo', mode === 'later');
  for (let i = 0; i < 2; i++) {
    const read = await reopen();
    if (i === 0 && mode === 'commit') {
      const key = randomUUID();
      await assert.rejects(
        read({ action: 'prepare', kind: 'undo', run, candidate, proof: proof.digest, key }),
        /CONFLICT/,
      );
      const { intent } = await read({ action: 'lookup', intent: key });
      assert.equal(intent.state, 'declined');
      assert.equal(intent.reference, run);
      receipts.push(intent);
      verify('committed');
    }
  }
  return {
    mode,
    platform: process.platform + '-' + process.arch,
    browser: browser.version(),
    fixture: amount.fingerprint,
    base,
    first: amount.first,
    candidate,
    tasks: amount.graph.tasks,
    correction: {
      line: 2,
      tests: revised.correctedTests,
      paired: 6,
      originalTickets: 0,
      distinctOperations: 14,
    },
    tests: review.tests.map((t) => [t.status, t.exit]),
    approvals: amount.scopes.map((s) => ({
      base: s.base,
      files: s.files,
      writable: s.writable,
      suite: s.suite,
    })),
    paired,
    workers,
    recheck: {
      sameCandidate: true,
      freshOperation: true,
      exits: [revised.prior.proof.test.exit, proof.test.exit],
    },
    tickets: decisions.map((t) => [t.kind, t.state]),
    controls,
    windowCheck,
    conflictCheckedInBrowser: blocked || mode === 'later',
    receipts: receipts.map((i) => [i.action, i.state]),
    generations: generations.size,
    finalReopens: 2,
    checkpoints: amount.checkpoints,
    used: { ...before, project: undefined },
    externalModel: false,
    remote: false,
  };
}

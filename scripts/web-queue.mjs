// E04/E05. One real project host, disposable declarations and a loopback model.
// A build can reach approval, but has neither a usable launcher nor sufficient
// budget to dispatch. Only the two questions must reach the model.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { verifyKit } from './product-integrity.mjs';
import { approvalClients } from './web-clients.mjs';

for (const k of [
  'OPENCODE_GO_API_KEY',
  'OMNI_GIT_PROFILE',
  'OMNICODE_HOME',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNI_CONTAINER_FIXTURE',
])
  delete process.env[k];
const argv = process.argv.slice(2);
const expiry = argv[0] === '--expiry';
if (expiry) argv.shift();
const [label, directory, ...args] = argv;
assert(/^R\d+$/.test(label) && directory && !args.length, 'Expected R<number> and an extracted kit');
const kit = realpathSync(directory);
const platform = process.platform + '-' + process.arch;
const index = JSON.parse(readFileSync(new URL('../docs/acceptance/web-candidate.json', import.meta.url)));
const manifest = index.builds[label]?.[platform]?.manifestSha256;
assert(manifest);
verifyKit(kit, manifest);
const prefix = join(kit, 'lib/node_modules/@omnioperator');
const pkg = (name) => import(pathToFileURL(join(prefix, name, 'dist/index.js')).href);
const { startDaemon } = await pkg('product-daemon');
const { connect } = await pkg('product-sdk');
const { startWeb } = await pkg('web-gateway');
const assets = join(prefix, 'omnicode/dist/web');
const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
const launch = () =>
  ({ chromium, firefox, webkit })[engine].launch({
    headless: true,
    executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
  });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const turn = (page, text) =>
  page.locator('.turn').filter({ has: page.locator('.question').filter({ hasText: text }) });
const state = (page, text, value) =>
  turn(page, text)
    .locator('.status[data-state="' + value + '"]')
    .first()
    .waitFor();
const head = 'Queue A build';
const follow = 'Follow A';
const independent = 'Independent B';
const stages = [];
const bounded = async (promise) => {
  const receipt = await Promise.race([promise, delay(8500, undefined, { ref: false })]);
  assert(receipt, 'No observation within the test window');
  return receipt;
};
function declaration(dir, project) {
  const digest = 'b'.repeat(64);
  const put = (name, value) => writeFileSync(join(dir, name), value, { mode: 0o600, flag: 'wx' });
  put(
    'environment.json',
    JSON.stringify({
      project,
      image: 'sha256:' + digest,
      executableDigest: digest,
      files: ['work.js', 'check.js'],
      writable: ['work.js'],
      expires: Date.now() + 480000,
      suite: {
        program: 'node',
        args: ['check.js'],
        cwd: '.',
        shell: false,
        environmentRefs: [],
        timeoutMs: 2000,
      },
    }),
  );
  if (process.platform !== 'linux') {
    // No program, profile, home or real binding. Never read a user's bridge configuration.
    put('bridge.key', randomBytes(32));
    put(
      'bridge.json',
      JSON.stringify({
        instance: 'omnicode-' + randomBytes(8).toString('hex'),
        boot: randomUUID(),
        machine: digest,
        packageDigest: digest,
        launcher: digest,
      }),
    );
  }
}

async function trial(order, width) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wb-queue-')));
  const root = join(dir, 'state'),
    path = join(dir, 'project');
  let daemon,
    client,
    web,
    code,
    browser,
    tty,
    stage = 'setup';
  const ready = Promise.withResolvers(),
    finish = Promise.withResolvers();
  const calls = [],
    attempts = [],
    errors = [],
    decisions = [],
    gates = [];
  const model = createServer(async (req, res) => {
    assert.equal(req.url, '/v1/chat/completions');
    assert(!req.headers.authorization);
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const text = JSON.stringify(JSON.parse(Buffer.concat(body)).messages);
    const tag = text.includes(independent) ? 'B' : text.includes(follow) ? 'A' : 'unexpected';
    if (text.includes(head) || (text.includes(independent) && text.includes(follow))) errors.push('context');
    calls.push(tag);
    if (tag === 'B') {
      ready.resolve(true);
      await finish.promise;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const item of [
      { choices: [{ index: 0, delta: { content: 'Local reply ' + tag }, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } },
    ])
      res.write('data: ' + JSON.stringify(item) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  const menu = async (page) => {
    if (width < 600) await button(page, 'Menu').click();
  };
  const select = async (page, title) => {
    await menu(page);
    await page.locator('.rail').getByTitle(title, { exact: true }).click();
  };
  const paired = async () => {
    const context =
      browser.contexts()[0] ??
      (await browser.newContext({
        viewport: { width, height: width === 320 ? 480 : 870 },
        serviceWorkers: 'block',
        locale: 'zh-CN',
        reducedMotion: 'reduce',
      }));
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', () => errors.push('page'));
    await page.route('**/*', async (route) => {
      const r = route.request();
      if (new URL(r.url()).origin !== web.origin) {
        errors.push('origin');
        return route.abort();
      }
      if (r.method() === 'POST') {
        const packet = r.postDataJSON();
        const b = packet.body;
        if (b.key) attempts.push({ action: b.action, key: b.key, generation: packet.generation });
        if (b.action === 'decide') {
          const gate = gates.find((item) => item.page === page);
          if (
            !gate ||
            gate.sent ||
            b.approval !== gate.ticket.id ||
            b.revision !== gate.ticket.revision ||
            b.digest !== gate.ticket.digest ||
            b.decision !== gate.choice
          ) {
            errors.push('unplanned decision');
            return route.abort();
          }
          gate.sent = true;
          gate.arrived.resolve(true);
          if (!(await gate.release.promise)) return route.abort();
        }
      }
      return route.continue();
    });
    await page.goto(web.origin);
    await page
      .getByTestId('pairing')
      .filter({ hasText: /^\d{6}$/ })
      .waitFor();
    assert(code && code === (await page.getByTestId('pairing').textContent()));
    web.allow(code, 'work');
    await page.locator('.composer textarea').waitFor();
    return page;
  };
  const send = async (page, mode, text) => {
    await button(
      page.locator('.composer .seg'),
      mode === 'Super' ? /^(?:Super|构建)$/ : /^(?:Chat|咨询)$/,
    ).click();
    await page.locator('.composer textarea').fill(text);
    await page.locator('.composer .send:enabled').click();
    await turn(page, text).waitFor();
  };
  const disconnect = async () => {
    await browser.close();
    browser = undefined;
    const left = web.list();
    for (const item of left) web.revoke(item.id);
    assert.equal(web.list().length, 0);
    return left.length;
  };
  const arm = async (page, ticket, choice) => {
    await menu(page);
    const inbox = page.locator('.rail button').filter({ hasText: '审批中心' });
    await inbox.locator('.badge').filter({ hasText: /^1$/ }).waitFor();
    await inbox.click();
    await page.locator('.contents pre').filter({ hasText: head }).waitFor();
    const name = choice === 'approve' ? '仅批准本次' : '拒绝';
    await button(page, name).click();
    const gate = { page, ticket, choice, arrived: Promise.withResolvers(), release: Promise.withResolvers() };
    gates.push(gate);
    await button(page.getByRole('dialog'), name).click();
    await bounded(gate.arrived.promise);
  };
  async function release(i) {
    const gate = gates[i];
    const reply = gate.page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.request().postDataJSON()?.body?.action === 'decide',
    );
    gate.release.resolve(true);
    const result = await (await reply).json();
    if (result.ok) {
      assert(result.result.id === gate.ticket.id);
      decisions.push(gate.choice);
    } else assert.equal(result.error, 'CONFLICT');
  }
  try {
    mkdirSync(path);
    writeFileSync(join(path, 'work.js'), '// synthetic\n');
    writeFileSync(join(path, 'check.js'), '// never executed\n');
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    daemon = await startDaemon(root);
    client = await connect({ root, start: false });
    const p = await client.projects.open({ path });
    const project = p.id;
    await p.trust(true);
    declaration(join(root, 'projects', project), project);
    await client.call('model.set', {
      project,
      provider: 'local',
      model: 'local',
      endpoint: 'http://127.0.0.1:' + model.address().port + '/v1',
      tokens: 50000,
      rate: 1000000,
      cost: 50000,
      key: 'setup',
      revision: 0,
    });
    web = await startWeb({
      root,
      assets,
      notice: (v) => {
        code = v;
      },
    });
    await web.register(path);
    browser = await launch();
    const version = browser.version();
    const a = await paired();
    stage = 'index';
    await menu(a);
    await button(a, '项目源码').click();
    await button(a, '扫描').click();
    await a.getByTitle('work.js', { exact: true }).waitFor();
    await button(a, 'Chat').click();
    stage = 'approval';
    await send(a, 'Super', head);
    await state(a, head, 'approval');
    const [ticket] = await p.approvals();
    assert.equal(ticket.action, 'execute');
    const list = async () => client.call('runs.list', { project });
    const status = async () => (await list()).map((r) => r.state);
    stage = 'pause';
    await send(a, 'Chat', follow);
    await state(a, follow, 'queued');
    await button(turn(a, follow), '暂停').click();
    await state(a, follow, 'paused');
    const b = await paired();
    await menu(b);
    await button(b, '新建会话').click();
    stage = 'parallel';
    await send(b, 'Chat', independent);
    await bounded(ready.promise);
    assert.deepEqual(await status(), ['approval', 'paused', 'running']);
    const [first, second, third] = await list();
    assert.equal(first.id, ticket.id);
    assert.equal(first.session, second.session);
    assert.notEqual(first.session, third.session);
    stage = 'exit';
    const retained = [await disconnect()];
    finish.resolve();
    assert.equal((await p.run(third.id).result(AbortSignal.timeout(6000))).answer, 'Local reply B');
    assert.deepEqual(await status(), ['approval', 'paused', 'completed']);
    const { cursor } = await client.call('events.list', { project, after: 0 });
    if (expiry) {
      // One real ticket lifetime. Leave the browser shut until shortly before
      // expiry, without changing the client clock or touching the journal.
      stage = 'expiry-wait';
      const wait = ticket.expires - Date.now() - 16000;
      assert(wait > 260000 && wait < 300000);
      console.error('Waiting for the original approval deadline with the browser closed');
      await delay(wait);
    }
    browser = await launch();
    assert.equal(browser.version(), version);
    const yes = await paired(),
      no = await paired();
    assert.equal(web.list().length, 2);
    assert.equal(yes.context(), no.context());
    stage = 'reconnect';
    await select(no, independent);
    await turn(no, independent).getByText('Local reply B', { exact: true }).waitFor();
    await select(yes, head);
    await state(yes, head, 'approval');
    await state(yes, follow, 'paused');
    await button(turn(yes, follow), '继续').click();
    await state(yes, follow, 'queued');
    assert.deepEqual(await status(), ['approval', 'queued', 'completed']);
    const { invoke, openTerminal } = approvalClients(kit, root, path, first.session);
    const listed = async () => JSON.parse((await invoke('list')).stdout);
    const [original] = await listed();
    assert(
      original.id === ticket.id && original.revision === ticket.revision && original.digest === ticket.digest,
    );
    tty = openTerminal();
    stage = 'terminal';
    await tty?.prepare(ticket);
    if (expiry) await delay(Math.max(0, ticket.expires - Date.now() - 6500));
    stage = 'opposite';
    await arm(yes, ticket, 'approve');
    await arm(no, ticket, 'reject');
    assert.deepEqual(calls, ['B']);
    assert.deepEqual(await status(), ['approval', 'queued', 'completed']);
    assert.equal((await p.approvals())[0].id, ticket.id);
    const cli = async () => {
      try {
        const result = JSON.parse(
          (await invoke('reject', ticket.id, '--revision', String(ticket.revision))).stdout,
        );
        assert(result.id === ticket.id && result.state === 'cancelled');
        decisions.push('reject');
      } catch (e) {
        if (!e.stderr) throw e;
        assert.equal(JSON.parse(e.stderr).error, 'CONFLICT');
      }
    };
    stage = order;
    let deadline;
    if (expiry) {
      const beforeMs = ticket.expires - Date.now();
      assert(beforeMs > 0 && beforeMs <= 7000);
      await delay(beforeMs + 150);
      // Wait for the host's own timer to expire the approval and release A.
      await p.run(second.id).result(AbortSignal.timeout(7200));
      deadline = { beforeMs, afterMs: Date.now() - ticket.expires };
      assert(deadline.afterMs > 0);
      assert.deepEqual(await p.approvals(), []);
    }
    if (order === 'cli') await cli();
    if (order === 'approve') await release(0);
    await Promise.all([
      order !== 'cli' && cli(),
      tty?.reject(ticket),
      order !== 'approve' && release(0),
      release(1),
    ]);
    const final = await p.run(second.id).result(AbortSignal.timeout(6000));
    assert.equal(final.answer, 'Local reply A');
    assert.deepEqual(await listed(), []);
    await tty?.empty();
    const batch = await client.call('events.list', { project, after: cursor });
    assert(!batch.more);
    const events = batch.events.filter((e) => e.run === ticket.id && e.kind.startsWith('approval.'));
    assert.equal(events.length, 1);
    const [outcome] = events;
    assert.equal(outcome.revision, ticket.revision + 1);
    const approved = outcome.kind === 'approval.approved';
    if (!approved) assert.equal(outcome.kind, expiry ? 'approval.expired' : 'approval.rejected');
    if (order !== 'race') assert.equal(approved, order === 'approve');
    if (expiry) assert.deepEqual(decisions, []);
    else assert(decisions.length === 1 || (!approved && !!tty && decisions.length === 0));
    if (decisions.length) assert.equal(decisions[0], approved ? 'approve' : 'reject');
    const result = await p.run(first.id).status();
    assert.equal(result.state, approved ? 'failed' : 'cancelled');
    if (approved) assert.equal(result.reason, 'BUDGET');
    assert.deepEqual(await p.approvals(), []);
    assert.deepEqual(calls, ['B', 'A']);
    stage = 'convergence';
    for (const tab of [yes, no]) {
      await tab.getByText('暂无待审批操作', { exact: true }).waitFor();
      const lookup = tab.getByTestId('approval-lookup');
      if (await lookup.count()) await lookup.click();
      await lookup.waitFor({ state: 'detached' });
      await select(tab, head);
      await state(tab, head, result.state);
      await state(tab, follow, 'completed');
      await tab.waitForFunction(
        (cursor) => Number(document.querySelector('main')?.dataset.eventsThrough) >= cursor,
        batch.cursor,
      );
      await turn(tab, follow).getByText('Local reply A', { exact: true }).waitFor();
      assert.equal(await tab.locator('.turn').count(), 2);
    }
    assert.deepEqual(await status(), [result.state, 'completed', 'completed']);
    const { requests, tokens, reserved, unknown } = await client.call('usage.get', { project });
    assert.deepEqual([requests, tokens, reserved, unknown], [2, 60, 0, 0]);
    assert.equal((await p.inspect()).reviews.length, 0);
    assert.equal(readFileSync(join(path, 'work.js'), 'utf8'), '// synthetic\n');
    const writes = attempts.map((a) => a.action);
    assert.deepEqual(writes, [
      'scan',
      'create',
      'submit',
      'submit',
      'control',
      'create',
      'submit',
      'control',
      'decide',
      'decide',
    ]);
    assert.equal(new Set(attempts.map((a) => a.key)).size, writes.length);
    assert(attempts[0].generation > 0 && attempts.every((a) => a.generation === attempts[0].generation));
    assert.deepEqual(errors, []);
    retained.push(await disconnect());
    return {
      order,
      width,
      browser: version,
      tty: !!tty,
      retained,
      modelOrder: calls,
      requests,
      tokens,
      reserved,
      unknown,
      writes,
      decision: outcome.kind,
      build: result.state,
      reason: result.reason,
      receipts: events.length,
      deadline,
      cursorBefore: cursor,
      cursorAfter: batch.cursor,
      converged: 2,
    };
  } catch (e) {
    const line = Number(e.stack?.match(/web-queue\.mjs:(\d+):/)?.[1]) || null;
    console.error(
      JSON.stringify({
        order,
        width,
        stage,
        line,
        kind: e.name,
        code: e.code,
        calls,
        errors,
        writes: attempts.map((x) => x.action),
        decisions,
      }),
    );
    throw Error('Queue test failed at ' + stage);
  } finally {
    finish.resolve();
    for (const gate of gates) gate.release.resolve(false);
    await tty?.close();
    await browser?.close();
    await web?.close();
    client?.close();
    await daemon?.close();
    model.closeAllConnections();
    model.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
for (const [order, width] of expiry
  ? [['expiry', 1400]]
  : [
      ['cli', 1400],
      ['approve', 320],
      ['race', 1400],
    ])
  stages.push(await trial(order, width));
verifyKit(kit, manifest);
console.log(
  JSON.stringify({
    platform,
    label,
    manifest,
    engine,
    stages,
    externalModel: false,
    isolatedExecution: false,
  }),
);

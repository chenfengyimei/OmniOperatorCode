// N172, N179, N182, N196, R105. Disposable journals and a loopback model.
// The browser and both post-restart queries run on the actual supplied installation.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { reviewControls } from './web-review-controls.mjs';
import { trialBuild } from './web-trial-build.mjs';

for (const key of [
  'OPENCODE_GO_API_KEY',
  'OMNI_GIT_PROFILE',
  'OMNI_CONTAINER_FIXTURE',
  'OMNICODE_HOME',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[key];
const observe = process.argv[2] === '--observe';
const directory = process.argv[observe ? 3 : 2];
const kit = directory && realpathSync(directory);
assert(!observe || kit, 'Historical observation requires an unpacked old kit');
const prefix = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (n, file = 'index') =>
  import(
    kit
      ? pathToFileURL(join(prefix, n, 'dist', file + '.js')).href
      : '@omnioperator/' + n + (file === 'index' ? '' : '/' + file)
  );
const { startDaemon } = await pkg('product-daemon');
const { connect } = await pkg('product-sdk');
const { workbench } = await pkg('product-sdk', 'workbench-v1');
const { startWeb } = await pkg('web-gateway');
const { openJournal, digest } = await pkg('product-store');
const { validate } = await pkg('pd-contracts');
const assets = join(prefix, kit ? 'omnicode' : 'cli', 'dist/web');
const { manifest, archived } = trialBuild(assets, kit);
const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-history-')));
const root = join(base, 'state'),
  path = join(base, 'project');
const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
const checks = [],
  received = [],
  errors = [],
  frames = [];
const retired = 'SYNTHETIC_RETIRED_' + randomUUID();
const chunks = Array.from(
  { length: 192 },
  (_, n) => 'segment-' + String(n).padStart(3, '0') + ' 定位内容 读写范围\n段',
);
const finalText = chunks.join('');
const held = Promise.withResolvers();
const deltas = new Set();
// Chromium can discard the response body as soon as the view changes.
// Keep the gateway's exact outgoing JSON until the corresponding browser
// response arrives. No second fetch and no change to headers or body.
const responses = new Map();
let inspected = 0;
const requests = channel('http.server.request.start');
function capture({ request: req, response: res }) {
  if (
    req.method !== 'POST' ||
    req.url !== '/workbench/v1' ||
    req.socket.remoteAddress !== '127.0.0.1' ||
    !web ||
    req.headers.origin !== web.origin ||
    'http://' + req.headers.host !== web.origin
  )
    return;
  const end = res.end;
  res.end = function (body, ...rest) {
    const data = JSON.parse(body);
    assert.equal(typeof data.request, 'string');
    assert(!responses.has(data.request));
    responses.set(data.request, body);
    return end.call(this, body, ...rest);
  };
}
const model = createServer(async (req, res) => {
  assert.equal(req.url, '/v1/chat/completions');
  let raw = '';
  req.setEncoding('utf8');
  for await (const packet of req) raw += packet;
  const n = received.push(raw);
  const send = (delta, finish_reason = null) =>
    res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  if (n === 4) {
    for (const content of chunks) send({ content });
    await held.promise;
  } else send({ content: n === 1 ? retired : 'fresh-' + n });
  send({}, 'stop');
  const completion_tokens = n === 4 ? 1600 : 10;
  res.write(
    'data: ' +
      JSON.stringify({
        choices: [],
        usage: { prompt_tokens: 20, completion_tokens, total_tokens: 20 + completion_tokens },
      }) +
      '\n\n',
  );
  res.end('data: [DONE]\n\n');
});
let daemon, client, web, browser, tab, project, trust, code;
const names = {};
const reviews = [],
  turns = [];
async function reopen() {
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const p = await client.projects.open({ path });
  if (!project) project = p.id;
  assert.equal(p.id, project);
  return p;
}
async function stop() {
  client?.close();
  await daemon?.close();
  client = daemon = undefined;
}
async function bind() {
  const read = (body, generation) => workbench({ project, trust, generation, body }, root);
  const { generation } = await read({ action: 'open' }, 0);
  return (body) => read(body, generation);
}
const row = (session) => ({ action: 'thread', session, after: 0, watermark: 0 });
async function selectChat() {
  // This test pairs a browser without an engineering environment. Exercise
  // Chat explicitly and preserve the defaults of archived pre-mode clients.
  const modes = tab.locator('.composer .seg');
  const chat = modes.getByRole('button', { name: 'Chat', exact: true });
  if (archived && !(await chat.count())) return;
  await chat.click();
  if (!archived) assert.equal(await chat.getAttribute('aria-pressed'), 'true');
}
async function prepare() {
  const p = await reopen();
  await p.trust(true);
  await browse(true);
  await tab.getByText(/尚未绑定模型/).waitFor();
  await tab.getByText('暂无会话', { exact: true }).waitFor();
  const editor = tab.locator('.composer textarea');
  await editor.fill('Original');
  assert(await button('发送').isDisabled());
  await editor.press('Enter');
  assert.equal(received.length, 0);
  assert.equal((await p.conversations.list()).length, 0);
  await client.call('model.set', {
    project,
    provider: 'local',
    endpoint: 'http://127.0.0.1:' + model.address().port + '/v1',
    model: 'local',
    key: randomUUID(),
    revision: 0,
    tokens: 100000,
    cost: 100000,
    rate: 1000000,
  });
  const create = async (title, parent) => {
    const c = await p.conversations.create({ title, ...(parent ? { parent } : {}) });
    names[title] = c.id;
    return c;
  };
  async function submit(c, text) {
    const run = await c.submit({ text, mode: 'ask', requestKey: randomUUID() });
    assert.equal((await run.result(AbortSignal.timeout(9000))).state, 'completed');
  }
  await tab.getByText(/尚未绑定模型/).waitFor({ state: 'hidden' });
  if (!archived) {
    assert.equal(await button('Super').getAttribute('aria-pressed'), 'true');
    await tab.locator('.build-preflight').filter({ hasText: '项目尚未准备好' }).waitFor();
    assert(await button('发送').isDisabled());
    assert.equal(received.length, 0);
    assert.equal((await p.conversations.list()).length, 0);
    checks.push('super-without-isolation-keeps-draft');
  }
  await selectChat();
  assert.equal(await editor.inputValue(), 'Original');
  await button('发送').click();
  await tab.locator('.turn').getByText(retired, { exact: true }).waitFor();
  const entries = await p.conversations.list();
  assert.equal(entries.length, 1);
  const first = await p.conversations.open(entries[0].id);
  const finished = await p
    .run((await client.call('runs.list', { project }))[0].id)
    .result(AbortSignal.timeout(8000));
  assert.equal(finished.state, 'completed');
  assert.equal(finished.mode, 'ask');
  assert.equal(finished.answer, retired);
  await closePage();
  await web.close();
  web = undefined;
  checks.push('empty-profile+no-model+first-local-answer-without-isolation');
  const prior = await create('Old branch', first.id);
  assert.equal((await prior.get()).history[0].answer, retired);
  await (await client.projects.open({ path })).trust(false);
  trust = (await (await client.projects.open({ path })).trust(true)).revision;
  await create('Nested', prior.id);
  await submit(first, 'current grant');
  await submit(prior, 'current branch');
  assert.equal(received.length, 3);
  assert(received[0].includes('Original'));
  for (const request of received.slice(1)) assert(!request.includes(retired));
  for (const name of ['Valid', 'Unmarked', 'Changed']) await create(name, first.id);
  for (const name of ['Long', 'Review', 'Stream']) await create(name);
  await stop();
  checks.push('R105-loopback-parent-and-branch');
}
function seed() {
  assert(!daemon);
  const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
  try {
    db.atomic(() => {
      db.remove('branch-scope', names.Unmarked);
      db.put('branch', names.Changed, [{ input: 'changed', answer: 'changed' }]);
      function turn(session, input, answer, mode) {
        const id = randomUUID();
        const record = { project, session, key: randomUUID(), mode };
        db.put(
          'run',
          id,
          validate('pd10', { ...record, id, revision: 3, state: 'completed', created: db.now(), answer }),
        );
        db.put('input', id, validate('pd09', { ...record, text: input }));
        db.put('binding', id, { model: 1, trust });
        return id;
      }
      for (let i = 0; i < 31; i++) {
        // Controls in the first 12 rows are closed-journal boundary fixtures
        // only. The final twelve copied exchanges are ordinary UTF-8 text.
        const input = 'question-' + i;
        const answer =
          i < 12 ? 'offset-' + i + '\u0001'.repeat(10100) : 'reply-' + i + '\t'.repeat(13000) + '文';
        const id = turn(names.Long, input, answer, 'ask');
        turns.push({ id, input, answer });
      }
      for (let i = 0; i < 6; i++) {
        const candidate = digest(['version', i]);
        const id = turn(names.Review, 'revision-' + i, 'Verified isolated candidate ' + candidate, 'build');
        const decision = validate('pd19', {
          id,
          project,
          base: digest('base'),
          candidate,
          state: 'requested',
          evidence: ['fixture-' + i],
        });
        const payload = {
          decision,
          tests: [{ operation: 'fixture-' + i, status: 'passed', exit: 0 }],
          changes: [
            {
              file: 'sample.txt',
              from: digest('before'),
              to: digest('after-' + i),
              patch: '@@ -1,1 +1,1 @@\n-before\n+after-' + i + '\n',
            },
          ],
        };
        db.put('review', id, { payload, seal: digest(payload) });
        reviews.push({ id, candidate });
      }
    });
    db.checkpoint();
  } finally {
    db.close();
  }
}
async function checkCold() {
  const read = await bind();
  for (const name of ['Old branch', 'Nested', 'Unmarked']) {
    const thread = await read(row(names[name]));
    assert.deepEqual(thread.branch, []);
    assert(!JSON.stringify(thread).includes(retired));
    assert.deepEqual(
      (await read({ action: 'branchHistory', session: names[name], after: 0, watermark: thread.cursor }))
        .items,
      [],
    );
  }
  const clean = await read(row(names.Valid));
  assert.deepEqual(clean.branch, [{ input: 'current grant', answer: 'fresh-2' }]);
  await assert.rejects(read(row(names.Changed)), /REVIEW/);
  await assert.rejects(
    read({ action: 'branchHistory', session: names.Changed, after: 0, watermark: clean.cursor }),
    /REVIEW/,
  );
  assert.equal(received.length, 3);
}
async function checkReviews() {
  const read = await bind();
  for (const [i, { id: run, candidate }] of reviews.entries()) {
    const value = await read({ action: 'review', run });
    assert.equal(value.eligible, observe && i >= 2);
    assert.equal(value.decision.candidate, candidate);
    assert.equal(value.proof, null);
    if (observe && i >= 2) continue;
    await assert.rejects(read({ action: 'verify', key: randomUUID(), run, candidate }), /REVIEW/);
    await assert.rejects(
      read({ action: 'prepare', kind: 'apply', run, candidate, key: randomUUID(), proof: digest('absent') }),
      /REVIEW/,
    );
  }
  checks.push(
    observe ? 'four-legacy-reviews-eligible-without-receipts' : 'six-reviews-without-receipts-refused',
  );
}

const select = (title) => tab.locator('.sessions').getByText(title, { exact: true }).click();
const button = (name) => tab.getByRole('button', { name, exact: true }).first();
async function closePage() {
  if (!tab || tab.isClosed()) return;
  // Finish the checks before Edge disposes the page's network context.
  await tab.removeAllListeners('response', { behavior: 'wait' });
  await tab.close();
}
async function browse(first = false) {
  web = await startWeb({
    root,
    assets,
    notice: (value) => {
      code = value;
    },
  });
  await web.register(path);
  browser ??= await { chromium, firefox, webkit }[engine].launch({
    headless: true,
    ...(process.env.OMNI_WEB_EXECUTABLE ? { executablePath: process.env.OMNI_WEB_EXECUTABLE } : {}),
  });
  tab = await browser.newPage({
    locale: 'zh-CN',
    serviceWorkers: 'block',
    viewport: { width: 1360, height: 840 },
  });
  tab.setDefaultTimeout(10000);
  tab.on('pageerror', (e) => errors.push(e.name));
  await tab.route('**/*', async (r) => {
    const req = r.request();
    if (new URL(req.url()).origin !== web.origin) {
      errors.push('external');
      return r.abort();
    }
    return r.continue();
  });
  // Inspect the same bytes as the browser, without a second request or
  // replacing responses while the page is navigating or stopping.
  tab.on('response', (response) => {
    const req = response.request();
    if (req.method() !== 'POST') return;
    const { request, body: command } = req.postDataJSON();
    const { action, after } = command;
    const body = responses.get(request);
    responses.delete(request);
    if (!['thread', 'branchHistory', 'events', 'review', 'snapshot'].includes(action)) return;
    if (!body) {
      errors.push('missing response for ' + action);
      return;
    }
    inspected++;
    if (
      !response.ok() ||
      (!first && (body.includes(retired) || body.includes('Original') || body.includes('Old branch')))
    )
      errors.push(action);
    if (!first && action === 'events' && command.session === names.Stream && response.ok()) {
      for (const e of JSON.parse(body).result.events) if (e.kind === 'run.text') deltas.add(e.sequence);
    }
    if (action === 'thread' || action === 'branchHistory') {
      const value = JSON.parse(body).result;
      if (value)
        frames.push({
          action,
          after,
          bytes: Buffer.byteLength(JSON.stringify(value)),
          size: value.items.length,
        });
    }
  });
  await tab.goto(web.origin);
  const digits = tab.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
  await digits.waitFor();
  assert.equal(await digits.textContent(), code);
  web.allow(code, 'work', [project]);
  if (!archived) await button('新建会话').click();
  await tab.locator('.composer').waitFor();
  if (first) return;
  assert.equal(await tab.locator('.sessions').getByText('Original', { exact: true }).count(), 0);
  const masked = tab.locator('.sessions button[data-session="' + names['Old branch'] + '"]');
  if (await masked.count()) {
    assert(!(await masked.textContent()).includes(names['Old branch'].slice(0, 8)));
    await masked.click();
  } else await select('… ' + names['Old branch'].slice(0, 8));
  await tab.getByText('current branch', { exact: true }).waitFor();
  assert.equal(await tab.locator('.branch-context').count(), 0);
  await select('Wide copy');
  const scope = tab.locator('.branch-context');
  await scope.locator(':scope > summary').click();
  for (let i = 4; i <= 12; i += 4) {
    await scope
      .locator('details')
      .nth(i - 1)
      .waitFor();
    if (i < 12) await scope.getByRole('button').click();
  }
  assert.equal(await scope.locator('details').count(), 12);
  for (const [i, turn] of turns.slice(-12).entries()) {
    const details = scope.locator('details').nth(i);
    await details.locator('summary').click();
    const fields = await details.locator('dd').allTextContents();
    assert.deepEqual(fields.map(digest), [digest(turn.input), digest(turn.answer)]);
    await details.locator('summary').click();
  }
  checks.push('12-branch-exchanges-exact-bytes');
  await select('Long');
  const ids = () => tab.locator('[data-turn]').evaluateAll((rows) => rows.map((r) => r.dataset.turn));
  await tab.locator('[data-turn="' + turns.at(-1).id + '"]').waitFor();
  for (const older of [true, false]) {
    for (let n = 0; n < 32; n++) {
      const visible = await ids();
      const start = turns.findIndex((t) => t.id === visible[0]);
      assert(start >= 0 && visible.length <= 24);
      assert.deepEqual(
        visible,
        turns.slice(start, start + visible.length).map((t) => t.id),
      );
      if (older ? start === 0 : start + visible.length === turns.length) break;
      assert(n < 31);
      const old = older ? visible[0] : visible.at(-1);
      const node = button(older ? '加载更早记录 ↑' : '加载较新记录 ↓');
      await node.click();
      await tab.waitForFunction(
        ({ old, older }) => {
          const rows = [...document.querySelectorAll('[data-turn]')];
          return rows.length && rows.at(older ? 0 : -1).dataset.turn !== old;
        },
        { old, older },
      );
    }
  }
  assert(frames.some((f) => f.action === 'thread' && f.size === 3));
  assert(frames.every((f) => f.bytes <= 262144));
  checks.push('31-turns-variable-pages-both-directions+24-bounded');
  await select('Review');
  await tab.getByText('revision-5', { exact: true }).waitFor();
  await button('加载更早记录 ↑').click();
  const old = tab.locator('[data-turn="' + reviews[0].id + '"]');
  await old.getByRole('button', { name: '审查差异与证据' }).click();
  await reviewControls(tab);
  await tab.getByText('只读记录', { exact: true }).filter({ visible: true }).waitFor();
  assert.equal(await button('复验原候选').count(), 0);
  await tab.goBack();
  await tab.getByText('revision-5', { exact: true }).waitFor();
  await tab
    .locator('[data-turn="' + reviews[5].id + '"]')
    .getByRole('button', { name: '审查差异与证据' })
    .click();
  await reviewControls(tab);
  if (observe) await button('复验原候选').waitFor();
  else {
    await tab.getByText('只读记录', { exact: true }).filter({ visible: true }).waitFor();
    await tab
      .getByRole('status')
      .filter({ hasText: /构建证据不完整|缺少完整的构建证据，已暂停交付/ })
      .waitFor();
    assert.equal(await button('复验原候选').count(), 0);
    assert.equal(await button('准备写回').count(), 0);
  }
  await tab.goBack();
  checks.push(observe ? 'latest-review-offers-recheck' : 'oldest-and-latest-read-only');
}
async function stream() {
  await select('Stream');
  await selectChat();
  await tab.locator('.composer textarea').fill('long stream');
  await button('发送').click();
  const message = tab.locator('.turn').filter({ hasText: 'long stream' });
  await message
    .getByText(/segment-191/)
    .first()
    .waitFor();
  const text = await message.textContent();
  const limit = Date.now() + 2500;
  while (deltas.size < chunks.length && Date.now() < limit) await new Promise((ok) => setTimeout(ok, 10));
  assert.equal(deltas.size, chunks.length);
  assert(text.includes('segment-000') && text.includes('segment-095'), 'lost initial text while streaming');
  held.resolve();
  const until = Date.now() + 12000;
  const read = await bind();
  for (;;) {
    const { items } = await read(row(names.Stream));
    if (items[0]?.state === 'completed') {
      assert.equal(items[0].mode, 'ask');
      assert.equal(digest(items[0].answer), digest(finalText));
      break;
    }
    assert(Date.now() < until && items[0]?.state === 'running', 'stream final ' + items[0]?.state);
    await new Promise((ok) => setTimeout(ok, 50));
  }
  assert.equal(received.length, 4);
  assert(!received[3].includes(retired));
  const usage = await client.call('usage.get', { project });
  assert.equal(usage.unknown, 0);
  assert.equal(usage.reserved, 0);
  assert.equal(usage.requests, 4);
  checks.push('192-SSE-deltas-before-end+durable-result');
}
try {
  requests.subscribe(capture);
  mkdirSync(path);
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  await prepare();
  seed();
  for (let n = 0; n < 2; n++) {
    const p = await reopen();
    await checkCold();
    if (!n) {
      const copy = await p.conversations.create({ title: 'Wide copy', parent: names.Long });
      names.copy = copy.id;
      await stop();
    }
  }
  checks.push('two-cold-starts+legacy-hidden+tampered-blocked');
  await checkReviews();
  await browse();
  await stream();
  await closePage();
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      packaged: !!kit,
      build: manifest.build,
      browser: browser.version(),
      engine,
      checks,
      inspected,
      deltas: deltas.size,
      requests: received.length,
      externalModel: false,
      peakPageBytes: Math.max(...frames.map((f) => f.bytes)),
      branchPages: frames.filter((f) => f.action === 'branchHistory').length,
      isolatedExecution: false,
    }),
  );
} finally {
  held.resolve();
  await closePage();
  await browser?.close();
  await web?.close();
  requests.unsubscribe(capture);
  responses.clear();
  await stop();
  model.closeAllConnections();
  model.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 4 });
}

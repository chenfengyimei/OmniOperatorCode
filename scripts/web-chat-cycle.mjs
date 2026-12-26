// E03. Disposable browser profiles, one loopback model, no real projects.
import { sessionAction, sessionActionEnabled } from './web-session-actions.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { verifyKit } from './product-integrity.mjs';
import { keyboardSteps } from './web-key-driver.mjs';

for (const k of [
  'OPENCODE_GO_API_KEY',
  'OMNICODE_HOME',
  'OMNI_GIT_PROFILE',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[k];
const args = process.argv.slice(2);
const moz = args[0] === '--moz-firefox';
if (moz) args.shift();
const races = args[0] === '--clear-races';
if (races) args.shift();
const paste = args[0] === '--guest-paste';
if (paste) args.shift();
const observe = args[0] === '--observe';
if (observe) args.shift();
const [label, directory] = args;
assert(!observe || directory, 'Observations require a package');
assert(!args.length || (args.length === 2 && /^R\d+$/.test(label) && directory));
const kit = directory && realpathSync(directory);
const platform = process.platform + '-' + process.arch;
const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
if (moz) assert(engine === 'firefox' && process.env.OMNI_WEB_EXECUTABLE);
const legacy = !!label && Number(label.slice(1)) <= 31;
assert(!races || observe === legacy, 'Only use --observe for the pre-guard package');
if (paste)
  assert(
    platform === 'linux-arm64' &&
      engine === 'chromium' &&
      !process.env.DISPLAY &&
      !process.env.WAYLAND_DISPLAY,
    'Requires the isolated headless guest',
  );
if (kit) {
  const index = JSON.parse(readFileSync(new URL('../docs/acceptance/web-candidate.json', import.meta.url)));
  const pin = index.builds[label]?.[platform];
  assert(pin?.manifestSha256);
  verifyKit(kit, pin.manifestSha256);
}
const prefix = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (name, file = 'index') =>
  import(
    kit
      ? pathToFileURL(join(prefix, name, 'dist', file + '.js')).href
      : '@omnioperator/' + name + (file === 'index' ? '' : '/' + file)
  );
const { startDaemon } = await pkg('product-daemon');
const { startWeb } = await pkg('web-gateway');
const { connect } = await pkg('product-sdk');
const { workbench } = await pkg('product-sdk', 'workbench-v1');
const assets = join(prefix, kit ? 'omnicode' : 'cli', 'dist/web');
const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-chat-')));
const root = join(base, 'profile'),
  path = join(base, 'project');
const question = '春天的树叶是什么颜色',
  follow = kit ? '只说一种颜色' : '开始 🌿' + 'x'.repeat(17000) + '只说一种颜色';
const first = '合成样本答复甲',
  second = '合成样本答复乙';
const typed = '仅在本地编辑',
  saved = '另页已保存的内容';
const long = '长句粘贴'.repeat(kit ? 1500 : 8193);
let browser,
  client,
  daemon,
  web,
  watcher,
  previewProbe,
  code,
  stage = 'setup';
const saveRequests = new Set();
let savesMatched = 0;
const messages = [],
  requests = [],
  errors = [];
const model = createServer(async (req, res) => {
  let body = '';
  req.setEncoding('utf8');
  for await (const part of req) body += part;
  if (req.headers.authorization || req.method !== 'POST') errors.push('unexpected model call');
  messages.push(body);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const row of [
    {
      choices: [
        { index: 0, delta: { content: messages.length === 1 ? first : second }, finish_reason: null },
      ],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 15, completion_tokens: 6, total_tokens: 21 } },
  ])
    res.write('data: ' + JSON.stringify(row) + '\n\n');
  res.end('data: [DONE]\n\n');
});
const input = (page) => page.locator('.composer textarea');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const enabled = (page) => page.locator('.composer button:enabled').filter({ hasText: '保存草稿' });
const open = (page, title) => page.locator('.sessions').getByText(title, { exact: true }).click();
const conflict = (page) => page.locator('.draft-conflict pre');
async function pageFor(id, en = false) {
  const ctx = await browser.newContext({
    locale: 'zh-CN',
    serviceWorkers: 'block',
    viewport: { width: 1360, height: 860 },
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror', () => errors.push('page error'));
  await ctx.route('**/*', (r) => {
    if (new URL(r.request().url()).origin !== web.origin) {
      errors.push('foreign origin');
      return r.abort();
    }
    if (r.request().method() === 'POST') {
      if (moz) return r.continue();
      const { body } = r.request().postDataJSON();
      if ('key' in body) requests.push({ key: body.key, action: body.action });
    }
    return r.continue();
  });
  await page.goto(web.origin);
  const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
  await pin.waitFor();
  assert.equal(await pin.textContent(), code);
  if (en) await button(page, 'EN').click();
  web.allow(code, 'chat', [id]);
  if (!kit) await page.locator('.rail .new').click();
  await input(page).waitFor();
  return page;
}
async function submit(page, prompt, reply) {
  await input(page).focus();
  await page.keyboard.insertText(prompt);
  assert.equal(await input(page).inputValue(), prompt);
  await page.locator('.composer .send:enabled').waitFor();
  await input(page).press('Enter');
  await page.locator('.turn').getByText(reply, { exact: true }).waitFor();
  await enabled(page).waitFor();
  assert.equal(await input(page).inputValue(), '');
}
async function save(page) {
  const read = page.waitForResponse(async (r) => {
    if (r.request().method() !== 'POST') return false;
    if (!moz) return r.request().postDataJSON().body.action === 'save';
    const reply = await r.json();
    if (!saveRequests.delete(reply.request)) return false;
    savesMatched++;
    return true;
  });
  await enabled(page).click();
  return (await read).json();
}
async function archiveAndResume(owner, other) {
  await (await sessionAction(owner, '归档')).click();
  await (await sessionAction(other, '恢复')).waitFor();
  assert.equal(await input(other).count(), 0);
  await button(owner.locator('.rail'), '归档').click();
  await open(owner, question);
  await (await sessionAction(owner, '恢复')).click();
  await (await sessionAction(owner, '归档')).waitFor();
  await (await sessionAction(other, '归档')).waitFor();
  // Newer clients bring the restored conversation back to the active list.
  const recent = button(owner.locator('.rail'), '最近');
  if (await recent.isVisible()) await recent.click();
  await owner.locator('.rail .sessions').getByText(question, { exact: true }).waitFor();
}
const warnings = [];
async function clear(page, en = false) {
  const label = en ? 'Clear' : '清除';
  const dialog = page.getByRole('dialog');
  const trigger = () => sessionAction(page, label);
  const count = requests.length;
  await (await trigger()).click();
  await dialog.waitFor();
  const notice = await dialog.getByText(en ? /copies.*branches/i : /分支.*副本/).count();
  const width = await page.evaluate(() => innerWidth);
  const fits = await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth);
  assert(fits);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(requests.length, count);
  await (await trigger()).click();
  await dialog.waitFor();
  if (!observe) assert.equal(notice, 1);
  warnings.push({ lang: en ? 'en' : 'zh', width, notice, fits });
  await button(dialog, label).click();
  await page.waitForURL((url) => url.hash.endsWith('/c/new'));
}
async function clearRaces(p, read) {
  const results = [];
  for (const cycle of [true, false]) {
    stage = cycle ? 'stale dialog after archive' : 'stale dialog after save';
    const a = await pageFor(p.id);
    const b = await pageFor(p.id);
    const title = cycle ? 'Archive then save' : 'Save only';
    const row = await p.conversations.create({ title });
    for (const page of [a, b]) {
      await open(page, title);
      await enabled(page).waitFor();
    }
    const first = requests.length;
    const dialog = a.getByRole('dialog');
    const submit = button(dialog, '清除');
    await (await sessionAction(a, '清除')).click();
    await submit.and(a.locator(':enabled')).waitFor();
    const before = (await row.get()).revision;
    if (cycle) {
      await (await sessionAction(b, '归档')).click();
      await (await sessionAction(a, '恢复')).waitFor();
      assert.equal(await dialog.isVisible(), legacy);
      await button(b.locator('.rail'), '归档').click();
      await open(b, title);
      await (await sessionAction(b, '恢复')).click();
      await (await sessionAction(a, '归档')).waitFor();
      await enabled(b).waitFor();
    }
    await input(b).fill(saved);
    assert((await save(b)).ok);
    const draft = () => read({ action: 'draft', session: row.id });
    assert.equal((await draft()).text, saved);
    const at = (await row.get()).revision;
    const retained = await dialog.isVisible();
    assert.equal(retained, legacy || !cycle);
    if (retained) {
      await submit.click();
      if (legacy) await a.waitForURL((url) => url.hash.endsWith('/c/new'));
      else {
        const receipt = a.getByTestId('command-receipt');
        await receipt.waitFor();
        assert(!(await sessionActionEnabled(a, '归档')));
        const original = requests.at(-1);
        assert.equal(original.action, 'clearSession');
        assert.equal(
          (await receipt.getAttribute('data-intent')) ??
            (kit && (await receipt.locator('code').textContent())),
          original.key,
        );
        await button(receipt, '核查原请求').click();
        await receipt.waitFor({ state: 'detached' });
        await a.getByRole('alert').waitFor();
        await button(a, 'Dismiss').click();
        const { intent } = await read({ action: 'lookup', intent: original.key });
        assert.equal(intent.state, 'declined');
        assert.equal(intent.reference, row.id);
        assert.equal(intent.reason, 'CONFLICT');
        // Opening another confirmation without rereading the changed draft must fail closed.
        await (await sessionAction(a, '清除')).click();
        await dialog.getByRole('status').filter({ hasText: '无法确认当前版本' }).waitFor();
        assert(await submit.isDisabled());
        await a.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
      }
    }
    const current = await row.get();
    assert.equal(current.state, legacy ? 'cleared' : 'open');
    assert.equal(current.revision, at + Number(legacy));
    if (legacy) await assert.rejects(draft(), /DENIED/);
    else assert.equal((await draft()).text, saved);
    const actions = requests.slice(first).map((r) => r.action);
    assert.deepEqual(actions, [
      ...(cycle ? ['change', 'change'] : []),
      'save',
      ...(legacy ? ['change'] : cycle ? [] : ['clearSession']),
    ]);
    results.push({
      cycle,
      before,
      at,
      retained,
      actions,
      state: current.state,
      revision: current.revision,
      draftPreserved: !legacy,
    });
    await a.context().close();
    await b.context().close();
  }
  return results;
}
async function previewRaces(p, read) {
  stage = 'delayed preview';
  const title = 'Preview checks';
  const row = await p.conversations.create({ title });
  await read({ action: 'save', session: row.id, revision: 0, text: saved, key: crypto.randomUUID() });
  const page = await pageFor(p.id);
  const writes = requests.length;
  const dialog = page.getByRole('dialog');
  const confirm = button(dialog, '清除');
  const trigger = page.locator(kit ? '.feed .tools' : '.session-trigger');
  const status = dialog.getByRole('status');
  const hold = Promise.withResolvers(),
    received = Promise.withResolvers(),
    delivered = Promise.withResolvers(),
    draftRequested = Promise.withResolvers(),
    releaseDraft = Promise.withResolvers();
  let count = 0;
  const bounded = (promise) => Promise.race([promise, delay(8000, false, { ref: false })]);
  async function select(body) {
    if (body.action === 'draft' && body.session === row.id) {
      draftRequested.resolve(true);
      await releaseDraft.promise;
    }
    if (body.action !== 'clearPreview' || body.session !== row.id) return;
    const i = ++count;
    return async (reply, deliver) => {
      assert(reply.ok && reply.result.session === row.id && reply.result.draftRevision === 1);
      if (i === 1) {
        received.resolve(true);
        await hold.promise;
      }
      await deliver(
        i === 2 ? { ...reply, result: { ...reply.result, session: crypto.randomUUID() } } : reply,
      );
      if (i === 1) delivered.resolve(true);
    };
  }
  function failed() {
    errors.push('preview route failed');
    received.resolve(false);
    delivered.resolve(false);
  }
  async function intercept(route) {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    assert.equal(new URL(req.url()).origin, web.origin);
    const inspect = await select(req.postDataJSON().body);
    if (!inspect) return route.fallback();
    const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 8000 });
    try {
      const reply = await response.json();
      await inspect(reply, (data) => route.fulfill(data === reply ? { response } : { json: data }));
    } finally {
      await response.dispose();
    }
  }
  if (moz) {
    previewProbe = async ({ packet, response }) => {
      const inspect = await select(packet.body);
      if (!inspect) return;
      const end = response.end.bind(response);
      response.end = (data) => {
        const send = async () => {
          const reply = JSON.parse(data);
          assert.equal(reply.request, packet.request);
          await inspect(reply, (value) => end(value === reply ? data : JSON.stringify(value)));
        };
        void send().catch(() => {
          failed();
          response.destroy();
        });
        return response;
      };
    };
  } else
    await page.route('**/*', (r) =>
      intercept(r).catch(async () => {
        failed();
        await r.abort().catch(() => {});
      }),
    );
  const keyboardOpen = async () => {
    await (await sessionAction(page, '清除')).focus();
    await page.keyboard.press('Enter');
    await dialog.waitFor();
  };
  const cancel = async () => {
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert(await trigger.evaluate((el) => el.contains(document.activeElement)));
  };
  try {
    stage = 'waiting for draft';
    await open(page, title);
    await page.setViewportSize({ width: 320, height: 480 });
    assert(await bounded(draftRequested.promise));
    assert(!(await sessionActionEnabled(page, '清除')));
    assert.equal(count, 0);
    releaseDraft.resolve();
    await enabled(page).waitFor();
    assert.equal(await input(page).inputValue(), saved);
    stage = 'delayed preview';
    await keyboardOpen();
    assert(await bounded(received.promise));
    assert(await confirm.isDisabled());
    await cancel();
    stage = 'wrong preview then late success';
    await keyboardOpen();
    await status.filter({ hasText: '无法确认当前版本' }).waitFor();
    assert(await confirm.isDisabled());
    hold.resolve();
    assert(await bounded(delivered.promise));
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    assert(await confirm.isDisabled());
    assert((await status.textContent()).includes('无法确认当前版本'));
    await cancel();
    stage = 'fresh preview keyboard';
    await keyboardOpen();
    await confirm.and(page.locator(':enabled')).waitFor();
    const revision = status.locator('[data-draft-revision]');
    if (kit && !(await revision.count())) assert((await status.textContent()).includes('已保存草稿修订 1'));
    else {
      assert((await status.textContent()).includes('已保存的草稿也会一起删除'));
      assert.equal(await revision.getAttribute('data-draft-revision'), '1');
    }
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await button(dialog, 'Close').focus();
    const steps = [];
    const { reach } = keyboardSteps(page, engine, steps, 2);
    await reach('cancel', button(dialog, '取消 / Cancel'));
    await reach('confirm', confirm);
    assert.deepEqual(
      steps.map((s) => s.tabs),
      [1, 1],
    );
    await cancel();
    stage = 'leave while reviewing';
    await keyboardOpen();
    await confirm.and(page.locator(':enabled')).waitFor();
    await page.evaluate(() => {
      location.hash = location.hash.replace('/c/', '/health/');
    });
    await page.locator('dialog').waitFor({ state: 'detached' });
    await page.evaluate(() => history.back());
    await trigger.waitFor();
    assert.equal(await page.locator('dialog').count(), 0);
    assert.equal(await input(page).inputValue(), saved);
    assert.equal((await read({ action: 'draft', session: row.id })).text, saved);
    assert.equal((await row.get()).state, 'open');
    assert.equal(requests.length, writes);
    assert.equal(count, 4);
    return {
      count,
      width: 320,
      blockedUntilDraft: true,
      delayedIgnored: true,
      mismatchBlocked: true,
      keyboard: true,
      steps,
      focusRestored: true,
      closedOnNavigation: true,
      draftPreserved: true,
      writes: requests.length - writes,
    };
  } finally {
    previewProbe = undefined;
    hold.resolve();
    releaseDraft.resolve();
    await page.context().close();
  }
}
try {
  mkdirSync(path);
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const p = await client.projects.open({ path });
  const project = p.id,
    trust = (await p.trust(true)).revision;
  await client.call('model.set', {
    project,
    key: 'model',
    provider: 'local',
    model: 'local',
    endpoint: 'http://127.0.0.1:' + model.address().port + '/v1',
    revision: 0,
    tokens: 50000,
    cost: 100000,
    rate: 1000000,
  });
  const call = (body, generation) => workbench({ project, trust, generation, body }, root);
  const { generation } = await call({ action: 'open' }, 0);
  const read = (body) => call(body, generation);
  web = await startWeb({
    root,
    assets,
    notice: (v) => {
      code = v;
    },
  });
  await web.register(path);
  if (moz) {
    // Firefox BiDi may omit POST bodies. Count only packets actually read by
    // this temporary gateway, matching save replies on the requesting page.
    const { watchWorkbench } = await import('../tests/web/bidi.ts');
    watcher = watchWorkbench(web.origin, (event) => {
      const { body, request } = event.packet;
      if ('key' in body) requests.push({ key: body.key, action: body.action });
      if (body.action === 'save') saveRequests.add(request);
      if (body.action === 'draft' || body.action === 'clearPreview') return previewProbe?.(event);
    });
  }
  browser = await { chromium, firefox, webkit }[engine].launch({
    headless: true,
    executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
    ...(moz && { channel: 'moz-firefox', args: ['--no-remote'] }),
  });
  stage = 'two independent pages';
  const a = await pageFor(project),
    b = await pageFor(project);
  if (!kit)
    await a
      .locator('.composer .seg')
      .getByRole('button', { name: /^(?:Chat|规划)$/ })
      .click();
  await submit(a, question, first);
  const [parent] = await p.conversations.list();
  const parentId = parent.id;
  const draft = () => read({ action: 'draft', session: parentId });
  const history = async (session) => (await client.call('conversations.get', { project, session })).history;
  await open(b, question);
  await enabled(b).waitFor();
  assert.deepEqual(await history(parentId), [{ input: question, answer: first }]);
  stage = 'long text';
  const before = requests.length;
  await input(a).focus();
  await a.keyboard.insertText(long);
  if (paste) {
    await input(a).press('Control+a');
    await input(a).press('Control+c');
    await input(a).fill('');
    await input(a).evaluate((el) =>
      el.addEventListener(
        'paste',
        (e) => {
          if (e.isTrusted) el.dataset['pasted'] = 'yes';
        },
        { once: true },
      ),
    );
    await input(a).press('Control+v');
    assert.equal(await input(a).getAttribute('data-pasted'), 'yes');
  }
  assert(await button(a, '保存草稿').isDisabled());
  assert(await button(a, '发送').isDisabled());
  await input(a).press('Enter');
  assert.equal(await input(a).inputValue(), long);
  assert.equal(requests.length, before);
  stage = 'concurrent saves';
  await input(a).fill(typed);
  const draftMode = a.locator('.composer .seg').getByRole('button', { name: /^(?:Chat|规划)$/ });
  await draftMode.click();
  await input(b).fill(saved);
  assert((await save(b)).ok);
  assert.equal((await save(a)).error, 'CONFLICT');
  await conflict(a).filter({ hasText: saved }).waitFor();
  assert.equal(await input(a).inputValue(), typed);
  stage = 'archive during conflict';
  await archiveAndResume(b, a);
  await conflict(a).filter({ hasText: saved }).waitFor();
  assert.equal(await input(a).inputValue(), typed);
  assert.equal(await draftMode.getAttribute('aria-pressed'), 'true');
  await button(a, '保留本地编辑').click();
  await enabled(a).waitFor();
  stage = 'independent branch';
  await (await sessionAction(a, '分支')).click();
  await a.locator('.branch-context > summary').waitFor();
  await enabled(a).waitFor();
  assert.equal(await input(a).inputValue(), '');
  const child = (await p.conversations.list()).find((c) => c.parent === parentId);
  assert.deepEqual(await history(child.id), await history(parentId));
  if (!kit && (await draftMode.getAttribute('aria-pressed')) !== 'true') await draftMode.click();
  await submit(a, follow, second);
  assert.deepEqual(await history(child.id), [
    { input: question, answer: first },
    { input: follow, answer: second },
  ]);
  assert.equal(messages.length, 2);
  if (!kit) assert.equal(JSON.parse(messages[1]).messages.at(-1).content, follow);
  assert(messages[1].includes(question) && messages[1].includes(follow) && messages[1].includes(first));
  for (const body of messages)
    for (const edit of [typed, saved, long.slice(0, 16)]) assert(!body.includes(edit));
  stage = 'return and save';
  await open(a, question);
  await enabled(a).waitFor();
  assert.equal(await input(a).inputValue(), typed);
  assert.equal(await draftMode.getAttribute('aria-pressed'), 'true');
  assert((await save(a)).ok);
  assert.equal((await draft()).text, typed);
  await input(b).fill('尚未提交的第二份本地内容');
  stage = 'second archive and resume';
  await archiveAndResume(a, b);
  await conflict(b).filter({ hasText: typed }).waitFor();
  assert.equal(await input(b).inputValue(), '尚未提交的第二份本地内容');
  await button(b, '使用已保存的草稿').click();
  await enabled(b).waitFor();
  assert.equal(await input(b).inputValue(), typed);
  assert.equal((await draft()).text, typed);
  const revision = (await draft()).revision;
  stage = 'clear parent';
  await clear(a);
  if (!kit) {
    const alert = b.locator('main .thread').getByRole('alert').filter({ hasText: '会话已清除或不可访问' });
    await alert.waitFor();
    await button(alert, '新建会话').click();
  }
  await b.waitForURL((url) => url.hash.endsWith('/c/new'));
  assert.equal(await input(b).inputValue(), '');
  assert.deepEqual(await history(parentId), []);
  await assert.rejects(draft(), /DENIED/);
  const copied = await history(child.id);
  assert.deepEqual(copied, [
    { input: question, answer: first },
    { input: follow, answer: second },
  ]);
  stage = 'clear separate copy';
  const english = await pageFor(project, true);
  await open(english, child.title);
  await english.locator('.branch-context > summary').click();
  await english.locator('.branch-context details > summary').filter({ hasText: question }).waitFor();
  await english.setViewportSize({ width: 320, height: 480 });
  await clear(english, true);
  assert.deepEqual(await history(child.id), []);
  assert((await p.conversations.list()).every((c) => c.state === 'cleared'));
  stage = 'receipts';
  const counts = {};
  assert.equal(new Set(requests.map((r) => r.key)).size, requests.length);
  for (const r of requests) {
    const { intent } = await read({ action: 'lookup', intent: r.key });
    assert.equal(intent.action, r.action);
    const id = r.action + '-' + intent.state;
    counts[id] = (counts[id] ?? 0) + 1;
  }
  const usage = await client.call('usage.get', { project });
  assert.equal(messages.length, 2);
  assert.deepEqual([usage.requests, usage.tokens, usage.unknown, usage.reserved], [2, 42, 0, 0]);
  assert.deepEqual(errors, []);
  assert.equal(counts['submit-accepted'], 2);
  assert.equal(counts['create-accepted'], 2);
  assert.equal(counts['change-accepted'], legacy ? 6 : 4);
  assert.equal(counts['clearSession-accepted'] ?? 0, legacy ? 0 : 2);
  assert.equal(counts['save-declined'], 1);
  assert.equal(counts['save-accepted'], 2);
  assert.equal(requests.length, 13);
  assert.equal(revision, 2);
  const concurrent = races ? await clearRaces(p, read) : undefined;
  const previews = races && !legacy ? await previewRaces(p, read) : undefined;
  if (moz) {
    assert.equal(saveRequests.size, 0);
    assert.equal(savesMatched, races ? 5 : 3);
  }
  assert.equal(messages.length, 2);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      source: label ?? 'workspace',
      platform,
      engine,
      browser: browser.version(),
      ...(moz && { channel: 'moz-firefox', observedAt: 'temporary gateway', savesMatched }),
      paste,
      observe,
      concurrent,
      previews,
      build: JSON.parse(readFileSync(join(assets, 'manifest.json'))).build,
      warnings,
      units: long.length,
      bytes: Buffer.byteLength(long),
      overLimitWrites: 0,
      counts,
      revision,
      archiveCycles: 2,
      branchAfterParentClear: copied.length,
      cleared: 2,
      requests: usage.requests,
      tokens: usage.tokens,
      unknown: usage.unknown,
      reserved: usage.reserved,
      externalModel: false,
    }),
  );
} catch (e) {
  console.error(
    'E03 stage',
    requests.map((r) => r.action).join(','),
    messages.length,
    stage,
    e.name,
    e.stack?.match(/web-chat-cycle.mjs:\d+/g),
  );
  process.exitCode = 1;
} finally {
  await browser?.close();
  watcher?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  model.closeAllConnections();
  model.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 4 });
}

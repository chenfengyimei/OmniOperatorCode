// E03. Disposable browser profiles, one loopback model, no real projects.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { verifyKit } from './product-integrity.mjs';

for (const k of [
  'OPENCODE_GO_API_KEY',
  'OMNICODE_HOME',
  'OMNI_GIT_PROFILE',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[k];
const args = process.argv.slice(2);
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
  follow = '只说一种颜色';
const first = '合成样本答复甲',
  second = '合成样本答复乙';
const typed = '仅在本地编辑',
  saved = '另页已保存的内容';
const long = '长句粘贴'.repeat(1500);
let browser,
  client,
  daemon,
  web,
  code,
  stage = 'setup';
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
const tool = (page, name) => button(page.locator('.tools'), name);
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
  const read = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.request().postDataJSON().body.action === 'save',
  );
  await enabled(page).click();
  return (await read).json();
}
async function archiveAndResume(owner, other) {
  await tool(owner, '归档').click();
  await tool(other, '恢复').waitFor();
  assert.equal(await input(other).count(), 0);
  await button(owner.locator('.rail'), '归档').click();
  await open(owner, question);
  await tool(owner, '恢复').click();
  await tool(owner, '归档').waitFor();
  await tool(other, '归档').waitFor();
  await button(owner.locator('.rail'), '最近').click();
}
const warnings = [];
async function clear(page, en = false) {
  const label = en ? 'Clear' : '清除';
  const dialog = page.getByRole('dialog');
  const trigger = tool(page, label);
  const count = requests.length;
  await trigger.click();
  await dialog.waitFor();
  const notice = await dialog.getByText(en ? /copies.*branches/i : /分支.*副本/).count();
  const width = await page.evaluate(() => innerWidth);
  const fits = await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth);
  assert(fits);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(requests.length, count);
  await trigger.click();
  await dialog.waitFor();
  if (!observe) assert.equal(notice, 1);
  warnings.push({ lang: en ? 'en' : 'zh', width, notice, fits });
  await button(dialog, label).click();
  await page.waitForURL((url) => url.hash.endsWith('/c/new'));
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
  browser = await { chromium, firefox, webkit }[engine].launch({
    headless: true,
    executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
  });
  stage = 'two independent pages';
  const a = await pageFor(project),
    b = await pageFor(project);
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
  await button(a, '规划').click();
  await input(b).fill(saved);
  assert((await save(b)).ok);
  assert.equal((await save(a)).error, 'CONFLICT');
  await conflict(a).filter({ hasText: saved }).waitFor();
  assert.equal(await input(a).inputValue(), typed);
  stage = 'archive during conflict';
  await archiveAndResume(b, a);
  await conflict(a).filter({ hasText: saved }).waitFor();
  assert.equal(await input(a).inputValue(), typed);
  assert.equal(await button(a, '规划').getAttribute('aria-pressed'), 'true');
  await button(a, '保留本地编辑').click();
  await enabled(a).waitFor();
  stage = 'independent branch';
  await tool(a, '分支').click();
  await a.locator('.branch-context > summary').waitFor();
  await enabled(a).waitFor();
  assert.equal(await input(a).inputValue(), '');
  const child = (await p.conversations.list()).find((c) => c.parent === parentId);
  assert.deepEqual(await history(child.id), await history(parentId));
  await submit(a, follow, second);
  assert.deepEqual(await history(child.id), [
    { input: question, answer: first },
    { input: follow, answer: second },
  ]);
  assert.equal(messages.length, 2);
  assert(messages[1].includes(question) && messages[1].includes(follow) && messages[1].includes(first));
  for (const body of messages)
    for (const edit of [typed, saved, long.slice(0, 16)]) assert(!body.includes(edit));
  stage = 'return and save';
  await open(a, question);
  await enabled(a).waitFor();
  assert.equal(await input(a).inputValue(), typed);
  assert.equal(await button(a, '规划').getAttribute('aria-pressed'), 'true');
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
  assert.equal(counts['change-accepted'], 6);
  assert.equal(counts['save-declined'], 1);
  assert.equal(counts['save-accepted'], 2);
  assert.equal(requests.length, 13);
  assert.equal(revision, 2);
  console.log(
    JSON.stringify({
      source: label ?? 'workspace',
      platform,
      engine,
      browser: browser.version(),
      paste,
      observe,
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
  await web?.close();
  client?.close();
  await daemon?.close();
  model.closeAllConnections();
  model.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 4 });
}

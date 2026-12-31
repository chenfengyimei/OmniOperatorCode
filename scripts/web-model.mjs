// Exercise the launcher, real gateway and project process in a disposable
// profile. All positive decisions are intercepted before the gateway.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { startDaemon } from '@omnioperator/product-daemon';
import { connect } from '@omnioperator/product-sdk';
import { projectModel } from '@omnioperator/product-sdk/model-v1';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium } from 'playwright-core';
import { limits, messageFocusContrast } from '../tests/web/contrast.ts';
import { launchDocument } from '../services/web/dist/desktop.js';

for (const name of [
  'OPENCODE_GO_API_KEY',
  'OMNICODE_HOME',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[name];
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omni-model-')));
const root = join(dir, 'profile'),
  path = join(dir, 'project'),
  file = join(root, 'launch.html');
const secret = 'test-only-' + randomUUID();
const received = [];
let discoveries = 0;
let responseMode = 'normal';
const model = createServer(async (req, res) => {
  if (req.url === '/v1/models') {
    discoveries++;
    assert.equal(req.method, 'GET');
    assert(!req.headers.authorization);
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        data: [
          { id: 'model-a' },
          { id: 'model-alt', reasoning_efforts: ['max', 'low', 'high'] },
          { id: 'model-alt' },
          { id: 'bad model' },
          ...Array.from({ length: 63 }, (_, n) => ({ id: 'batch-' + n })),
        ],
      }),
    );
    return;
  }
  assert.equal(req.url, '/v1/chat/completions');
  assert(!req.headers.authorization);
  let raw = '';
  req.setEncoding('utf8');
  for await (const chunk of req) raw += chunk;
  assert(!raw.includes(secret));
  const message = JSON.parse(raw);
  assert(!message.tools?.length);
  assert.match(message.messages[0].content, /Chat mode/);
  received.push(message);
  const behavior = responseMode;
  responseMode = 'normal';
  if (behavior === 'quota') {
    res
      .writeHead(429)
      .end(JSON.stringify({ error: { code: 'insufficient_quota', message: 'never show this body' } }));
    return;
  }
  if (behavior === 'partial' || behavior === 'stall') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const frame = { choices: [{ index: 0, delta: { content: '已完成第一步。' }, finish_reason: null }] };
    res.write('data: ' + JSON.stringify(frame) + '\n\n');
    if (behavior === 'partial') res.end();
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const data of [
    {
      choices: [
        {
          index: 0,
          delta: {
            content:
              behavior === 'options'
                ? '方案 A：先交付会员折扣，再做优惠券。\n方案 B：同时支持会员折扣和优惠券。\n你希望先做哪一种？'
                : behavior === 'chosen'
                  ? '先在结算时计算会员折扣，验证原价和折后价，暂时保留优惠券入口。'
                  : 'Local reply ' + message.model + ' ' + received.length,
          },
          finish_reason: null,
        },
      ],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ...(behavior === 'unmetered'
      ? []
      : [{ choices: [], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } }]),
  ])
    res.write('data: ' + JSON.stringify(data) + '\n\n');
  res.end('data: [DONE]\n\n');
});
let daemon, web, client, browser, page;
const shots = process.env.OMNI_WEB_SCREENSHOTS;
const capture = async (name) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, name + '.png') });
};
let stage = 'launch';
try {
  mkdirSync(path);
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  daemon = await startDaemon(root);
  web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web') });
  const project = await web.register(path, true);
  client = await connect({ root, start: false });
  const p = await client.projects.open({ path });
  const grant = web.prepareLaunch(project.id, () => rmSync(file, { force: true }));
  writeFileSync(file, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 820 }, locale: 'zh-CN' });
  page.setDefaultTimeout(8000);
  const errors = [],
    writes = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (r.method() !== 'POST' || !r.url().endsWith('/workbench/v1')) return;
    const { body } = r.postDataJSON();
    if ('key' in body) writes.push(body.action);
    if (body.action !== 'modelConfigure') assert(!r.postData().includes(secret));
  });
  const field = page.locator('.composer textarea');
  const top = page.locator('main > header.top');
  const actions = top.getByRole('button', { name: '会话操作' });
  const menu = page.getByRole('menu', { name: '会话操作' });
  const item = (name) => menu.getByRole('menuitem', { name, exact: true });
  const focused = (locator) => locator.evaluate((node) => node === document.activeElement);
  const checkChatHeader = async () => {
    await page.locator('main > header.top + .body.talk').waitFor();
    assert(
      await top.evaluate((el) => {
        const next = el.nextElementSibling.getBoundingClientRect();
        return (
          Math.abs(el.getBoundingClientRect().bottom - next.top) < 1 && el.scrollWidth <= el.clientWidth + 1
        );
      }),
    );
    assert.doesNotMatch(await top.textContent(), /任务\s*0/);
    assert.equal(await page.locator('.feed > .tools, .feed > code, .top .wb-phase').count(), 0);
  };
  const picker = page.locator('.model-picker-trigger');
  const effortButton = page.locator('.model-picker .effort-value');
  const send = page.locator('.composer .send:enabled');
  const mode = (name) => page.locator('main .composer .seg').getByRole('button', { name, exact: true });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const dialog = page.locator('dialog.settings-dialog');
  const visibleInSettings = (target) =>
    target.evaluate((node) => {
      const panel = node.closest('.settings-scroll').getBoundingClientRect();
      const rect = node.getBoundingClientRect();
      return rect.top >= panel.top - 1 && rect.bottom <= panel.bottom + 1;
    });
  const close = () => button('关闭设置').click();
  const saved = () => dialog.locator('.model-confirmation').waitFor();
  const open = async () => {
    await picker.click();
    await page.locator('.model-picker-settings').click();
    await dialog.waitFor();
  };
  const save = () => button('保存并设为全局默认').click();
  const local = async (name) => {
    await open();
    await button('添加连接').click();
    await dialog.getByLabel('搜索供应商').fill('ollama');
    await dialog.locator('[data-provider="local"]').click();
    await dialog.locator('input[aria-label="模型 ID"]').fill(name);
    await dialog.locator('input[aria-label="本机端口"]').fill(String(model.address().port));
    await dialog.locator('input[aria-label="连接名称"]').fill(name + ' connection');
    if (name === 'model-a') {
      assert.equal(discoveries, 0);
      await button('保存并获取模型').click();
      await dialog.getByLabel('搜索模型').waitFor();
      assert(await visibleInSettings(dialog.locator('.model-discovery')));
      assert.equal(discoveries, 1);
      assert.equal(await dialog.locator('.model-discovery-list button').count(), 65);
      assert.equal(await dialog.locator('.saved-models span').count(), 1);
      assert(await button('加入匹配项 · 64').isDisabled());
      await dialog.getByLabel('搜索模型').fill('batch-');
      await button('加入匹配项 · 63').click();
      assert.equal(await dialog.locator('.saved-models span').count(), 64);
      assert(await button('加入匹配项 · 0').isDisabled());
      await dialog.getByLabel('搜索模型').fill('alt');
      assert(await button('加入匹配项 · 1').isDisabled());
      await button('移除 batch-0').click();
      await dialog.locator('.model-discovery-list button').click();
      assert.equal(await dialog.locator('.saved-models span').count(), 64);
      await button('取消').click();
    } else {
      await save();
      await saved();
    }
    await close();
  };
  await page.goto(pathToFileURL(file).href, { waitUntil: 'commit' });
  await page.locator('.profile-trigger').click();
  assert.doesNotMatch(await page.locator('.profile-menu').textContent(), /无需登录|仅保存在本机/);
  await capture('profile-menu');
  await page.getByRole('menuitem', { name: '模型与供应商' }).click();
  await dialog.locator('input[type=password]').fill(secret);
  await close();
  await page.locator('main .composer textarea').waitFor();
  await checkChatHeader();
  assert.equal(await mode('Super').getAttribute('aria-pressed'), 'true');
  await mode('Chat').click();
  stage = 'composer focus';
  await field.click();
  await page.keyboard.type('Test message');
  const checkMessageFocus = async () => assert((await messageFocusContrast(field)) >= limits.messageFocus);
  await checkMessageFocus();
  await page.keyboard.press('Tab');
  assert(!(await focused(field)));
  await page.keyboard.press('Shift+Tab');
  await checkMessageFocus();
  await field.click();
  await checkMessageFocus();
  await capture('empty');
  stage = 'Go form';
  await picker.click();
  await dialog.locator('input[type=password]').waitFor();
  const search = dialog.getByLabel('搜索供应商');
  const provider = (id) => dialog.locator('[data-provider="' + id + '"]');
  assert.equal(await provider('go').getAttribute('aria-pressed'), 'true');
  const count = await dialog.locator('[data-provider]').count();
  assert(count >= 136);
  await dialog.locator('input[type=password]').fill(secret);
  await dialog.getByLabel('供应商分组').selectOption('discoverable');
  const withDiscovery = await dialog.locator('[data-provider]').count();
  assert(withDiscovery >= 95);
  assert.equal(await provider('alibaba-coding-plan-cn').count(), 0);
  assert.equal(await provider('deepseek').count(), 1);
  await dialog.getByLabel('供应商分组').selectOption('plan');
  await search.fill('qwentokenplan');
  assert.equal(await dialog.locator('[data-provider]').count(), 4);
  await provider('qwen-token-plan-individual-cn').click();
  assert.equal(await dialog.locator('input[type=password]').inputValue(), '');
  assert(await visibleInSettings(button('保存并获取模型')));
  await capture('qwen');
  await search.fill('千问 个人 中国');
  assert.equal(await dialog.locator('[data-provider]').count(), 1);
  assert.equal(await provider('qwen-token-plan-individual-cn').count(), 1);
  await dialog.getByLabel('供应商分组').selectOption('all');
  await search.fill('claude');
  await provider('anthropic').click();
  await search.fill('百炼');
  await provider('alibaba-coding-plan-cn').click();
  assert.equal(await button('保存并获取模型').count(), 0);
  await search.fill('aimlapi');
  await provider('aimlapi').click();
  assert.doesNotMatch(await dialog.getByLabel('连接名称').getAttribute('placeholder'), /[/\\]/);
  await search.fill('github models');
  await provider('github-models').click();
  assert.equal(await dialog.getByLabel('模型 ID', { exact: true }).inputValue(), '');
  await search.fill('cline-pass/kimi-k3');
  await provider('cline-pass').getByText('cline-pass/kimi-k3', { exact: true }).waitFor();
  await search.press('Enter');
  assert.equal(await dialog.getByLabel('模型 ID', { exact: true }).inputValue(), 'cline-pass/kimi-k3');
  await capture('model-result');
  await search.fill('deepseek');
  await search.press('Enter');
  assert.equal(await provider('deepseek').getAttribute('aria-pressed'), 'true');
  await dialog.getByLabel('模型 ID', { exact: true }).fill('custom/chat:preview');
  await button('加入列表').click();
  await button('移除 custom/chat:preview').click();
  await search.fill('');
  await provider('go').click();
  assert.equal(await dialog.getByLabel('模型 ID', { exact: true }).inputValue(), 'deepseek-v4.1-flash');
  assert.equal(await dialog.locator('input[type=password]').inputValue(), '');
  assert(await visibleInSettings(button('保存并设为全局默认')));
  await capture('go-form');
  const modelId = dialog.getByLabel('模型 ID', { exact: true });
  await modelId.fill('hy3');
  await button('加入列表').click();
  await modelId.fill('deepseek-v4.1-flash');
  await dialog.locator('select[aria-label="密钥保存方式"]').selectOption('temporary');
  await dialog.locator('input[type=password]').fill(secret);
  // Lose both the original response and the first read. Only another
  // lookup of that same key may complete the operation.
  const intercepted = [];
  const submitted = [];
  const plans = [];
  const sideAccepted = Promise.withResolvers();
  const releaseSide = Promise.withResolvers();
  const resumeRead = Promise.withResolvers();
  let firstSession;
  let original,
    missed = 0,
    lostDecision,
    lostSave,
    failDraftRead = 0,
    failPointRead;
  // Keep the interceptor alive across pagehide and the signed refresh handoff.
  await page.context().route('**/workbench/v1', async (route) => {
    const { body, request } = route.request().postDataJSON();
    if (body.action === 'submit') submitted.push(body);
    if (body.action === 'submit' && body.text === '只在侧栏提问') {
      const response = await route.fetch();
      assert(response.ok());
      sideAccepted.resolve();
      await releaseSide.promise;
      return route.fulfill({ response });
    }
    if (body.action === 'submit' && ['你好', '继续规划'].includes(body.text)) {
      firstSession ??= body.session;
      plans.push([body.session, body.mode, body.binding.model]);
    }
    if (firstSession && body.session === firstSession && ['thread', 'modelConnections'].includes(body.action))
      await resumeRead.promise;
    if (body.action === 'decide' && body.decision !== 'reject') {
      intercepted.push(body);
      return route.fulfill({ status: 409, json: { request, ok: false, accepted: 'no', error: 'DENIED' } });
    }
    if (body.action === 'decide' && !lostDecision) {
      lostDecision = body.key;
      assert((await route.fetch()).ok());
      return route.abort();
    }
    if (body.action === 'draft' && failDraftRead) {
      failDraftRead--;
      return route.abort();
    }
    if (body.action === 'turnPoint' && failPointRead) {
      failPointRead = false;
      return route.abort();
    }
    if (body.action === 'save' && body.text === 'Lost auto-save' && !lostSave) {
      lostSave = body.key;
      assert((await route.fetch()).ok());
      return route.abort();
    }
    if (body.action === 'modelConfigure' && !original) {
      original = body.key;
      const reply = await route.fetch();
      assert(reply.ok());
      assert(!(await reply.text()).includes(secret));
      return route.abort();
    }
    if (original && body.action === 'lookup' && missed < 3) {
      assert.equal(body.intent, original);
      missed++;
      return route.abort();
    }
    return route.continue();
  });
  await save();
  await button('核查原请求').waitFor();
  assert.equal(missed, 3);
  assert.equal(writes.filter((action) => action === 'modelConfigure').length, 1);
  // The host can replace the form with the saved connection on this same tick.
  assert(await dialog.locator('input[type=password]').evaluateAll((fields) => fields.every((f) => !f.value)));
  await button('核查原请求').click();
  await saved();
  await close();
  await send.waitFor();
  assert.equal(await field.inputValue(), 'Test message');
  assert.match(await picker.textContent(), /deepseek-v4\.1-flash/);
  assert(
    !(await page.evaluate((key) => JSON.stringify([localStorage, sessionStorage]).includes(key), secret)),
  );
  const windowButton = page.locator('.context-meter .window-trigger');
  const panel = page.locator('.window-panel');
  const slider = panel.getByLabel('调整上下文长度');
  const length = () => panel.locator('output').textContent();
  const modelMenu = page.locator('.model-picker-menu');
  const modelSearch = modelMenu.getByRole('searchbox', { name: '搜索模型' });
  const currentModel = modelMenu.locator('[data-model][aria-checked=true]');
  stage = 'smaller model and follow default';
  await picker.click();
  await capture('model-light');
  await modelMenu.locator('[data-model="hy3"]').click();
  await windowButton.click();
  for (const [n, label] of ['64k', '128k', '192k', '256k'].entries()) {
    await slider.press(n ? 'ArrowRight' : 'Home');
    assert.equal(await length(), label + ' 上下文');
  }
  await page.keyboard.press('Escape');
  await picker.click();
  await modelMenu.locator('.model-follow').click();
  assert.equal(await picker.textContent(), 'deepseek-v4.1-flash');
  await windowButton.click();
  assert.equal(await length(), '1M 上下文');
  await slider.click({ position: { x: 90, y: 10 } });
  assert.equal(await length(), '600k 上下文');
  await capture('window-light');
  await page.keyboard.press('Escape');
  await button('Theme').click();
  await field.click();
  await capture('go');
  stage = 'reasoning and custom window';
  assert.equal(await effortButton.textContent(), '默认');
  await effortButton.click();
  const effort = page.locator('.effort-picker');
  const effortKeys = () =>
    effort.locator('[data-effort]').evaluateAll((nodes) => nodes.map((node) => node.dataset.effort));
  assert.deepEqual(await effortKeys(), ['default', 'low', 'high', 'max']);
  assert.equal(await effort.locator('[data-effort=default]').getAttribute('aria-checked'), 'true');
  await capture('effort');
  await effort.locator('[data-effort=low]').press('ArrowRight');
  assert(await focused(effort.locator('[data-effort=high]')));
  await page.keyboard.press('Enter');
  const custom = dialog.getByLabel('自定义 Token 数');
  const openChatSettings = async () => {
    await open();
    await dialog.locator('[data-section="chat"]').click();
    await custom.waitFor();
  };
  await windowButton.click();
  assert.equal(await panel.locator('.window-presets, input:not([type=range]), .window-limit ~ *').count(), 0);
  assert.doesNotMatch(await panel.textContent(), /应用|恢复模型默认|自定义 Token 数/);
  assert.deepEqual(await slider.evaluate((s) => [s.min, s.max, s.step]), ['0', '3', '1']);
  for (const [n, label] of ['300k', '600k', '800k', '1M'].entries()) {
    await slider.press(n ? 'ArrowRight' : 'Home');
    assert.equal(await length(), label + ' 上下文');
    assert.equal(await slider.inputValue(), String(n));
  }
  const track = await slider.boundingBox();
  const center = track.y + track.height / 2;
  await page.mouse.move(track.x + track.width - 12, center);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width / 3, center, { steps: 12 });
  assert.equal(await length(), '600k 上下文');
  await page.mouse.up();
  await capture('window-600k');
  await slider.press('Enter');
  assert.equal(submitted.length, 0);
  await page.keyboard.press('Escape');
  await windowButton.click();
  assert.equal(await length(), '600k 上下文');
  await slider.click({ position: { x: 2, y: 10 } });
  assert.equal(await length(), '300k 上下文');
  assert.equal(await slider.evaluate((s) => s.style.backgroundSize), '0% 100%');
  await capture('window-300k');
  await page.keyboard.press('Escape');
  await openChatSettings();
  assert.equal(await custom.inputValue(), '0');
  await dialog.getByText(/0 跟随会话滑条（300k）/).waitFor();
  await capture('window-default');
  await custom.fill('1000001');
  assert.equal(await custom.getAttribute('aria-invalid'), 'true');
  await custom.press('Enter');
  assert(await focused(custom));
  await custom.fill('55.5k');
  await custom.press('Enter');
  assert.equal(await custom.inputValue(), '55500');
  await capture('custom-window');
  await close();
  await windowButton.click();
  assert.equal(await length(), '55,500 上下文');
  assert.equal(await slider.inputValue(), '0');
  await slider.click({ position: { x: 2, y: 10 } });
  assert.equal(await length(), '300k 上下文');
  await page.keyboard.press('Escape');
  await openChatSettings();
  assert.equal(await custom.inputValue(), '0');
  await custom.fill('55500');
  await close();
  await windowButton.click();
  assert.equal(await length(), '55,500 上下文');
  await page.keyboard.press('Escape');
  assert.equal(submitted.length, 0);
  stage = 'external approval';
  await send.click();
  let ticket;
  for (let n = 0; n < 100 && !ticket; n++) {
    [ticket] = await p.approvals();
    if (!ticket) await delay(80);
  }
  assert(ticket);
  assert.equal(ticket.scope.model, 'deepseek-v4.1-flash');
  assert(!JSON.stringify(ticket).includes(secret));
  assert.equal(ticket.scope.prompt, 'Test message');
  assert.equal(submitted[0].binding.contextWindow, 55500);
  assert.equal(submitted[0].binding.contextPreset, 1);
  assert.equal(submitted[0].binding.reasoning, 'high');
  await effortButton.filter({ hasText: '高' }).waitFor();
  await windowButton.click();
  assert.equal(await length(), '55,500 上下文');
  await page.keyboard.press('Escape');
  await top.getByText('等待审批', { exact: true }).waitFor();
  await checkChatHeader();
  const approval = page.locator('.turn-approval');
  const permission = page.locator('.permission-trigger');
  const meter = page.locator('.context-meter');
  const composer = page.locator('.composer');
  const draftReady = page.locator('.composer[data-draft-ready=true]');
  const selectPermission = async (mode) => {
    await permission.click();
    assert.doesNotMatch(await page.locator('.permission-menu').textContent(), /仅对本窗口后续发送的消息生效/);
    await page.locator('.permission-menu button[data-mode="' + mode + '"]').click();
    if (mode !== 'ask') await button('确认启用').click();
    await page.locator('.permission-trigger:enabled[data-mode="' + mode + '"]').waitFor();
  };
  await approval.waitFor();
  await draftReady.waitFor();
  assert.equal(
    await page.locator('.composer .save-draft,.composeWrap .outbound,.composeWrap .caption').count(),
    0,
  );
  assert.equal(await permission.getAttribute('data-mode'), 'ask');
  assert((await approval.textContent()).includes('https://opencode.ai'));
  assert.equal(await button('取消运行').count(), 0);
  await capture('approval');
  await page.setViewportSize({ width: 320, height: 568 });
  assert(await approval.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await capture('approval-320');
  await page.setViewportSize({ width: 1280, height: 820 });
  await approval.locator('summary').click();
  await approval.locator('pre').filter({ hasText: 'Test message' }).waitFor();
  await capture('approval-details');
  await approval.locator('summary').click();
  await approval.getByRole('button', { name: '仅批准本次' }).click();
  await button('Dismiss').click();
  assert.equal(intercepted.length, 1);
  assert.equal(intercepted[0].approval, ticket.id);
  assert.equal(intercepted[0].digest, ticket.digest);
  await selectPermission('assist');
  await permission.click();
  await capture('permissions-external');
  await page.keyboard.press('Escape');
  assert.equal((await p.approvals()).length, 1);
  const lookup = (target) =>
    page.waitForResponse((r) => {
      if (!r.url().endsWith('/workbench/v1')) return false;
      const { body } = r.request().postDataJSON();
      return body.action === 'lookup' && body.intent === target();
    });
  const checkedDecision = lookup(() => lostDecision);
  await approval.getByRole('button', { name: '拒绝' }).click();
  await checkedDecision;
  await page.locator('.turn .status[data-state=cancelled]').waitFor();
  assert.equal(await button('核查原决定').count(), 0);
  assert.equal(writes.filter((a) => a === 'decide').length, 2);
  assert.equal(intercepted.length, 1);
  assert.equal((await p.approvals()).length, 0);
  stage = 'approve only a subsequent message';
  const checkAuto = async (text, mode) => {
    const before = intercepted.length;
    const dispatched = page.waitForResponse(
      (r) => r.url().endsWith('/workbench/v1') && r.request().postDataJSON().body.decision === 'approve',
    );
    await field.fill(text);
    await send.click();
    assert.equal((await dispatched).status(), 409);
    // The deliberate denial produces a persistent message until dismissed.
    await button('Dismiss').click();
    const [item] = await p.approvals();
    assert(item.scope.prompt.endsWith(text));
    const attempt = intercepted[before];
    assert.equal(attempt.approval, item.id);
    assert(attempt.automatic > 0);
    assert.equal(attempt.digest, item.digest);
    assert.equal(attempt.revision, item.revision);
    await approval.getByRole('button', { name: '拒绝' }).click();
    await approval.waitFor({ state: 'hidden' });
    await page.locator('.turn[data-turn="' + item.run + '"] .status[data-state=cancelled]').waitFor();
    assert.equal(intercepted.length, before + 1);
    assert.equal(await permission.getAttribute('data-mode'), mode);
  };
  await openChatSettings();
  assert.equal(await custom.inputValue(), '55500');
  await custom.fill('0');
  await close();
  await checkAuto('Only this new question', 'assist');
  assert.equal(submitted.at(-1).binding.contextWindow, 300000);
  assert.equal(submitted.at(-1).binding.reasoning, 'high');
  assert(!('contextPreset' in submitted.at(-1).binding));
  stage = 'draft auto-save';
  await field.focus();
  await field.dispatchEvent('compositionstart');
  await field.fill('Draft auto-save');
  await delay(1050);
  assert(!writes.includes('save'));
  const savedDraft = page.waitForResponse(
    (r) => r.url().endsWith('/workbench/v1') && r.request().postDataJSON().body.action === 'save' && r.ok(),
  );
  await field.dispatchEvent('compositionend');
  await savedDraft;
  await draftReady.waitFor();
  await page.reload();
  await draftReady.waitFor();
  assert.equal(await field.inputValue(), 'Draft auto-save');
  await page.locator('.permission-trigger:enabled[data-mode=assist]').waitFor();
  await openChatSettings();
  assert.equal(await custom.inputValue(), '0');
  await close();
  await windowButton.click();
  assert.equal(await length(), '300k 上下文');
  await page.keyboard.press('Escape');
  const checkedDraft = lookup(() => lostSave);
  await field.fill('Lost auto-save');
  await checkedDraft;
  await draftReady.waitFor();
  await delay(1050);
  assert.equal(writes.filter((a) => a === 'save').length, 2);
  assert.equal(await button('核查原保存').count(), 0);
  assert.equal(await field.inputValue(), 'Lost auto-save');
  await field.fill('');
  await field.press('Control+s');
  await draftReady.waitFor();
  await selectPermission('full');
  await selectPermission('ask');
  await selectPermission('assist');
  stage = 'local A';
  await local('model-a');
  assert.equal(await permission.getAttribute('data-mode'), 'ask');
  await open();
  const card = dialog.locator('.provider-card').filter({ hasText: 'model-a connection' });
  await capture('connections');
  await card.getByRole('button', { name: '获取上游模型' }).click();
  await dialog.getByLabel('搜索模型').fill('model');
  assert.equal(await dialog.locator('.saved-models span').count(), 1);
  await button('加入匹配项 · 1').click();
  assert.equal(await dialog.locator('.saved-models span').count(), 2);
  await dialog.getByLabel('搜索模型').fill('alt');
  assert.equal(
    await dialog
      .locator('.model-discovery-list button')
      .filter({ hasText: 'model-alt' })
      .getAttribute('aria-pressed'),
    'true',
  );
  await capture('discovery');
  await save();
  await saved();
  await close();
  await windowButton.click();
  assert.equal(await length(), '32,768 上下文');
  assert.equal(await effortButton.textContent(), '默认');
  await slider.press('Home');
  await slider.press('ArrowRight');
  assert.equal(await length(), '16,384 上下文');
  await page.keyboard.press('Escape');
  await field.fill('Keep this context');
  await send.click();
  await page.getByText('Local reply model-a 1', { exact: true }).first().waitFor();
  assert.equal(submitted.at(-1).binding.contextWindow, 16384);
  assert(!('contextPreset' in submitted.at(-1).binding));
  assert(!('reasoning' in submitted.at(-1).binding));
  assert(!('reasoning_effort' in received[0]));
  await effortButton.click();
  assert.deepEqual(await effortKeys(), ['default', 'off', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(await effort.locator('button').allTextContents(), [
    '默认',
    '关闭',
    '低',
    '中',
    '高',
    '超高',
    '最高',
  ]);
  await page.keyboard.press('Escape');
  assert(await focused(effortButton));
  stage = 'local B';
  await local('model-b');
  await effortButton.click();
  await effort.locator('[data-effort=medium]').click();
  await field.fill('Continue this chat');
  await send.click();
  await page.getByText('Local reply model-b 2', { exact: true }).first().waitFor();
  assert(JSON.stringify(received[1]).includes('Keep this context'));
  assert.equal(received[1].reasoning_effort, 'medium');
  stage = 'session switch';
  await picker.click();
  assert(await focused(modelSearch));
  assert.equal(await currentModel.getAttribute('data-model'), 'model-b');
  assert.equal(await modelMenu.locator('.model-account').count(), 3);
  assert.equal(await modelMenu.locator('[data-effort], .model-follow').count(), 0);
  assert.doesNotMatch(await modelMenu.textContent(), /从下一条消息开始使用/);
  await capture('model-groups');
  await modelSearch.fill('no-match');
  await modelSearch.press('Enter');
  assert.equal(await modelMenu.locator('[data-model]').count(), 0);
  assert(await focused(modelSearch));
  await modelSearch.fill('Model_A CONNECTION');
  assert.deepEqual(await modelMenu.locator('[data-model]').allTextContents(), ['model-a', 'model-alt']);
  await modelSearch.press('ArrowDown');
  assert(await focused(modelMenu.locator('[data-model="model-a"]')));
  await page.keyboard.press('ArrowDown');
  assert(await focused(modelMenu.locator('[data-model="model-alt"]')));
  await page.keyboard.press('Escape');
  assert(await focused(picker));
  await picker.click();
  assert.equal(await modelSearch.inputValue(), '');
  await modelSearch.fill('LOCAL Model.ALT');
  assert.deepEqual(await modelMenu.locator('[data-model]').allTextContents(), ['model-alt']);
  await capture('model-filtered');
  await modelSearch.press('Enter');
  assert(await focused(picker));
  await picker.filter({ hasText: 'model-alt' }).waitFor();
  assert.equal(await field.inputValue(), '');
  assert.equal(await effortButton.textContent(), '默认');
  await windowButton.click();
  await slider.press('Home');
  await slider.press('ArrowRight');
  assert.equal(await length(), '16,384 上下文');
  await page.keyboard.press('Escape');
  await openChatSettings();
  assert.equal(await custom.inputValue(), '0');
  await custom.fill('25991');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await effortButton.click();
  assert.deepEqual(await effortKeys(), ['default', 'low', 'high', 'max']);
  await effort.locator('[data-effort=max]').click();
  await field.fill('Use A again');
  await send.click();
  await page.getByText('Local reply model-alt 3', { exact: true }).first().waitFor();
  assert.deepEqual(
    received.map((r) => r.model),
    ['model-a', 'model-b', 'model-alt'],
  );
  assert.equal(received[2].reasoning_effort, 'max');
  assert.equal(submitted.at(-1).binding.contextWindow, 25991);
  assert.equal(submitted.at(-1).binding.contextPreset, 2);
  assert(!('contextPreset' in received[2]));
  assert.equal((await projectModel(client, p, root)).model, 'model-b');
  stage = 'reload';
  await page.reload();
  await picker.filter({ hasText: 'model-alt' }).waitFor();
  await windowButton.click();
  assert.equal(await length(), '25,991 上下文');
  assert.equal(await effortButton.textContent(), '最高');
  assert.match(await panel.textContent(), /实际输入 20/);
  await panel.locator('.window-last summary').click();
  assert(await panel.getByText(/预留输出/).isVisible());
  await page.keyboard.press('Escape');
  await openChatSettings();
  assert.equal(await custom.inputValue(), '25991');
  await custom.fill('0');
  await custom.press('Enter');
  assert.equal(await custom.inputValue(), '0');
  await close();
  await windowButton.click();
  assert.equal(await length(), '16,384 上下文');
  assert.equal(await effortButton.textContent(), '最高');
  await page.keyboard.press('Escape');
  await open();
  await button('添加连接').click();
  await dialog.getByLabel('供应商分组').selectOption('connected');
  await search.fill('model-alt');
  assert.equal(await dialog.locator('[data-provider]').count(), 1);
  assert.equal(await provider('local').count(), 1);
  await close();
  await page.getByText('Local reply model-b 2', { exact: true }).first().waitFor();
  await top.getByText('已回复', { exact: true }).waitFor();
  assert.equal(await top.locator('.wb-state').count(), 1);
  stage = 'completed reply tools';
  const reply = page.locator('.turn').filter({ hasText: 'Local reply model-b 2' });
  assert.equal(await reply.locator('header,.timeline').count(), 0);
  // Never touch the system clipboard in a browser test.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.copiedAnswer = text;
        },
      },
    });
  });
  await reply.getByRole('button', { name: '复制回答' }).click();
  assert.equal(await page.evaluate(() => window.copiedAnswer), 'Local reply model-b 2');
  await reply.getByRole('button', { name: '执行时间线' }).click();
  await reply.locator('.timeline p').first().waitFor();
  await reply.getByRole('button', { name: '执行时间线' }).click();
  stage = 'session menu keyboard and clear preview';
  await draftReady.waitFor();
  await actions.press('ArrowDown');
  assert(await focused(item('分支')));
  await page.keyboard.press('ArrowDown');
  assert(await focused(item('归档')));
  await page.keyboard.press('End');
  assert(await focused(item('清除')));
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert(await focused(actions));
  await actions.click();
  await item('清除').click();
  const preview = page.getByRole('dialog', { name: '清除会话内容？' });
  await preview.locator('[data-session-revision]').filter({ hasText: /草稿/ }).waitFor();
  await preview.getByRole('button', { name: '取消 / Cancel' }).click();
  assert(await focused(actions));
  assert(!writes.includes('clearSession'));
  for (const width of [1280, 960, 640, 320]) {
    stage = 'layout ' + width;
    await page.setViewportSize({ width, height: width === 320 ? 568 : 810 });
    await field.click();
    await field.fill('你好');
    await checkChatHeader();
    await checkMessageFocus();
    await capture('chat-' + width);
    await actions.click();
    await menu.waitFor();
    assert(
      await menu.evaluate((el) => {
        const { left, top, right, bottom } = el.getBoundingClientRect();
        return (
          left >= 0 &&
          right <= innerWidth &&
          bottom <= innerHeight &&
          el.contains(document.elementFromPoint(left + 12, top + 12))
        );
      }),
    );
    await capture('session-menu-' + width);
    await field.click();
    await menu.waitFor({ state: 'hidden' });
    await meter.hover();
    const tooltip = page.getByRole('tooltip');
    await tooltip.waitFor();
    assert.match(await tooltip.textContent(), /3 轮/);
    assert(
      await tooltip.evaluate(
        (e) =>
          e.getBoundingClientRect().left >= 0 &&
          e.getBoundingClientRect().right <= innerWidth &&
          e.getBoundingClientRect().bottom <= innerHeight,
      ),
    );
    assert.equal(await meter.locator('button,a').count(), 1);
    await capture('meter-' + width);
    await windowButton.click();
    assert(
      await panel.evaluate(
        (e) =>
          e.scrollWidth <= e.clientWidth + 1 &&
          e.getBoundingClientRect().left >= 0 &&
          e.getBoundingClientRect().right <= innerWidth &&
          e.getBoundingClientRect().top >= 0,
      ),
    );
    await capture('window-' + width);
    await page.keyboard.press('Escape');
    await field.hover();
    await tooltip.waitFor({ state: 'hidden' });
    assert.equal(await composer.locator('.permission-trigger').count(), 1);
    assert(
      await page
        .locator('.composer')
        .evaluate(
          (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1,
        ),
    );
    assert(await effortButton.evaluate((el) => el.clientWidth >= el.scrollWidth && el.offsetWidth > 0));
    for (const [trigger, kind] of [
      [picker, 'models'],
      [effortButton, 'efforts'],
      [permission, 'permission'],
      [page.locator('.composer .context-trigger'), 'context'],
    ]) {
      await trigger.click();
      const menu = trigger === picker ? modelMenu : page.locator('.composer [role=menu]');
      await menu.waitFor();
      if (trigger === picker) {
        assert(await focused(modelSearch));
        assert.equal(await currentModel.getAttribute('data-model'), 'model-alt');
        assert.equal(await modelMenu.locator('.model-follow').count(), 1);
      }
      assert(
        await menu.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return (
            r.left >= 0 &&
            r.top >= 0 &&
            r.right <= innerWidth &&
            r.bottom <= innerHeight &&
            el.contains(document.elementFromPoint(r.left + 15, r.top + 15))
          );
        }),
      );
      await capture(kind + '-' + width);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Escape');
      assert(await trigger.evaluate((el) => el === document.activeElement));
    }
    await open();
    await button('添加连接').click();
    await capture('settings-' + width);
    assert(await dialog.locator('.settings-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await close();
  }
  await page.setViewportSize({ width: 1280, height: 820 });
  await open();
  await dialog.locator('.provider-shortcuts').waitFor();
  const shortcuts = await dialog.locator('.provider-shortcuts').textContent();
  assert(shortcuts.includes('供应商目录 · ' + count));
  assert(shortcuts.includes(withDiscovery + ' 个入口可请求上游列表'));
  await dialog.getByRole('button', { name: 'DeepSeek 官方', exact: true }).click();
  await dialog.locator('.connection-title h3').filter({ hasText: 'DeepSeek' }).waitFor();
  await button('取消').click();
  await button('查看全部').click();
  assert.equal(await dialog.locator('[data-provider]').count(), count);
  await close();
  await page.locator('.rail .new').click();
  await picker.filter({ hasText: 'model-b' }).waitFor();
  await checkChatHeader();
  assert.equal(await top.locator('.wb-state').count(), 0);
  assert.equal(await field.inputValue(), '');
  stage = 'new plan, delayed first read';
  await picker.click();
  await page.locator('.model-picker-menu [data-model="model-alt"]').click();
  await effortButton.click();
  await effort.locator('[data-effort=high]').click();
  await selectPermission('assist');
  await mode('Chat').click();
  await field.fill('你好');
  const probe = await field.evaluateHandle((original) => {
    const snapshots = new Set();
    function record() {
      const get = (selector) => document.querySelector('.composer ' + selector);
      snapshots.add(
        JSON.stringify({
          same: original === get('textarea'),
          visible: original.getBoundingClientRect().height > 0,
          focus: original === document.activeElement,
          mode: get('.seg [aria-pressed=true]')?.textContent,
          model: get('.model-picker-trigger')?.textContent,
          reasoning: get('.effort-value')?.textContent,
          permission: get('.permission-trigger')?.dataset.mode,
          overlay: !!document.querySelector('.curtain'),
        }),
      );
    }
    record();
    const observer = new MutationObserver(record);
    observer.observe(document.querySelector('main'), { childList: true, subtree: true, attributes: true });
    return () => {
      observer.disconnect();
      return Array.from(snapshots, (row) => JSON.parse(row));
    };
  });
  await field.press('Enter');
  await page.waitForURL((url) => !url.hash.endsWith('/c/new'));
  await capture('plan-before-thread');
  const during = { composer: await field.isVisible(), question: await page.locator('.question').isVisible() };
  resumeRead.resolve();
  await draftReady.waitFor();
  await page.getByText('Local reply model-alt 4', { exact: true }).first().waitFor();
  await capture('plan-after-thread');
  const states = await probe.evaluate((finish) => finish());
  await probe.dispose();
  assert.deepEqual(states, [
    {
      same: true,
      visible: true,
      focus: true,
      mode: 'Chat',
      model: 'model-alt',
      reasoning: '高',
      permission: 'assist',
      overlay: false,
    },
  ]);
  assert.deepEqual(during, { composer: true, question: true });
  assert.equal(await field.inputValue(), '');
  stage = 'follow-up plan, autosave and switch';
  await field.fill('继续规划');
  await field.press('Control+s');
  await draftReady.waitFor();
  await send.click();
  await page.getByText('Local reply model-alt 5', { exact: true }).first().waitFor();
  await draftReady.waitFor();
  assert.deepEqual(plans, [
    [firstSession, 'ask', 'model-alt'],
    [firstSession, 'ask', 'model-alt'],
  ]);
  assert.equal(await mode('Chat').getAttribute('aria-pressed'), 'true');
  assert.equal(await permission.getAttribute('data-mode'), 'assist');
  await page.locator('.rail .new').click();
  await page.locator('.welcome').waitFor();
  assert.equal(await mode('Super').getAttribute('aria-pressed'), 'true');
  assert.equal(await permission.getAttribute('data-mode'), 'ask');
  await page.locator('.sessions').getByText('你好', { exact: true }).click();
  await draftReady.waitFor();
  await picker.filter({ hasText: 'model-alt' }).waitFor();
  assert.equal(await mode('Chat').getAttribute('aria-pressed'), 'true');
  await page.locator('.permission-trigger:enabled[data-mode=assist]').waitFor();
  const role = page.locator('main > header .chat-owner');
  await role.filter({ hasText: '聊天' }).waitFor();
  await mode('Work').click();
  await role.filter({ hasText: '工作会话' }).waitFor();
  assert.equal(await mode('Super').count(), 0);
  assert.equal(await mode('Work').getAttribute('aria-pressed'), 'true');
  await field.fill('草稿');
  await field.press('Control+s');
  await draftReady.waitFor();
  await page.locator('.rail .new').click();
  await page.locator('.welcome').waitFor();
  await page.locator('.sessions').getByText('你好', { exact: true }).click();
  await draftReady.waitFor();
  assert.equal(await field.inputValue(), '草稿');
  assert.equal(await mode('Super').count(), 0);
  assert.equal(await mode('Work').getAttribute('aria-pressed'), 'true');
  await page.locator('.rail .new').click();
  await picker.filter({ hasText: 'model-b' }).waitFor();
  stage = 'permission on first message';
  await mode('Chat').click();
  await picker.click();
  await page.locator('.model-picker-menu [data-model="deepseek-v4.1-flash"]').click();
  await selectPermission('full');
  await checkAuto('First message in a new chat', 'full');
  assert.equal(intercepted.length, 3);
  assert.equal((await p.approvals()).length, 0);
  await page.reload();
  await page.locator('.permission-trigger:enabled[data-mode=full]').waitFor();
  await checkAuto('Fresh message after restoring full access', 'full');
  assert.equal(intercepted.length, 4);
  stage = 'branch, return, archive and restore from the title menu';
  await draftReady.waitFor();
  await actions.click();
  await item('分支').click();
  const branch = 'First message in a new chat · 分支';
  await top.getByText(branch, { exact: true }).waitFor();
  await page.locator('.permission-trigger:enabled[data-mode=ask]').waitFor();
  await actions.click();
  await item('返回父会话').click();
  await top.getByText('First message in a new chat', { exact: true }).waitFor();
  await page.locator('.sessions').getByText(branch, { exact: true }).click();
  await draftReady.waitFor();
  await actions.click();
  await item('归档').click();
  await top.getByText('新对话', { exact: true }).waitFor();
  await page.locator('.rail .label button').click();
  await page.locator('.sessions').getByText(branch, { exact: true }).click();
  await actions.click();
  await item('恢复').click();
  await draftReady.waitFor();
  await page.locator('.sessions').getByText(branch, { exact: true }).waitFor();
  assert.equal(writes.filter((action) => action === 'change').length, 2);
  assert.deepEqual(errors, []);
  assert.equal(writes.filter((action) => action === 'modelConfigure').length, 4);
  assert.equal(writes.filter((action) => action === 'submit').length, 9);
  assert.equal(discoveries, 2);
  stage = 'interrupted plan and stale usage';
  await page.locator('.rail .new').click();
  await page.locator('.welcome').waitFor();
  await mode('Chat').click();
  const question = '中断后继续原来的规划';
  responseMode = 'partial';
  await field.fill(question);
  await send.click();
  const resume = page.locator('.resume-turn');
  const continueBtn = resume.getByRole('button', { name: '从断点继续' });
  await continueBtn.waitFor();
  await capture('interrupted-plan');
  const originalSession = page.url().split('/').at(-1);
  assert.equal(received.length, 6);
  await field.fill('不要覆盖我的草稿');
  assert(await continueBtn.isDisabled());
  await field.fill('');
  await field.press('Control+s');
  await draftReady.waitFor();
  // Force the interrupted turn out of the initial four-message window.
  for (let n = 0; n < 5; n++) {
    if (n === 4) responseMode = 'unmetered';
    await field.fill('后续问题 ' + n);
    await send.click();
    await page
      .getByText('Local reply model-b ' + (n + 7), { exact: true })
      .first()
      .waitFor();
    await draftReady.waitFor();
  }
  await page.locator('.rail .new').click();
  await page.locator('.welcome').waitFor();
  responseMode = 'quota';
  await mode('Chat').click();
  await field.fill('配额不足的提问');
  await send.click();
  await resume.getByText(/供应商额度不足/).waitFor();
  await resume.getByText(/没有可续写的片段/).waitFor();
  // The rail only signals actionable decisions. Match the visible failure
  // to the host record for this exact turn instead of a second status badge.
  const quotaRow = page.locator('.sessions [title="配额不足的提问"][aria-current=page]');
  await quotaRow.waitFor();
  const quotaTurn = page.locator('main .turn').filter({ has: resume });
  await quotaTurn
    .locator('.status[data-state=failed]')
    .filter({ hasText: /^已中断$/ })
    .waitFor();
  const quotaRun = await p.run(await quotaTurn.getAttribute('data-turn')).status();
  assert.equal(quotaRun.session, await quotaRow.getAttribute('data-session'));
  assert.equal(quotaRun.state, 'failed');
  assert.equal(quotaRun.reason, 'MODEL_QUOTA');
  // A failed turn remains visible in the rail until the user retries or
  // resolves it. The rail suppresses only completed/idle states.
  await quotaRow.locator('.session-signal[data-state=failed]').waitFor();
  assert(!(await page.locator('body').textContent()).includes('never show this body'));
  stage = 'activity and run details return to the interrupted message';
  // Direct chat navigation docks the activity and inbox tabs. Exercise
  // the separate project views and their deep links from the workbench.
  const workbench = page.locator('.rail .links').getByRole('button', { name: '工作台', exact: true });
  await workbench.click();
  await page.locator('.wb-tabs button').filter({ hasText: '活动流' }).click();
  const event = page
    .locator('.wb-event')
    .filter({ hasText: '配额不足的提问' })
    .filter({ hasText: '回复中断' });
  await event.getByText('回到会话继续').waitFor();
  assert.equal(await event.getByText('核查原操作').count(), 0);
  await event.getByText('回复中断').click();
  const detail = page.locator('dialog .wb-detail');
  await detail.getByText(/没有派工或调用工具/).waitFor();
  assert.equal(await detail.getByText('任务进度').count(), 0);
  await detail.getByText('回到会话继续').click();
  await resume.getByText(/供应商额度不足/).waitFor();
  assert.equal(received.length, 12);
  const inbox = page.locator('.wb-metrics button').filter({ hasText: '待我处理' });
  await workbench.click();
  await inbox.click();
  const interruptions = page.locator('.wb-interruptions');
  await interruptions.getByRole('heading', { name: '通知 · 3', exact: true }).waitFor();
  assert.equal(await page.locator('.rail .links .badge').count(), 0);
  assert.equal(await interruptions.getByText('回到会话继续').count(), 2);
  assert.equal(await interruptions.getByText(/用量未确认/).count(), 1);
  assert.equal(await page.getByText('暂无待审批操作').count(), 0);
  await capture('interrupted-inbox');
  const oldPlan = interruptions
    .locator('button.wb-row')
    .filter({ hasText: question })
    .filter({ hasText: '回到会话继续' });
  await oldPlan.click();
  await continueBtn.waitFor();
  assert(page.url().includes('/c/' + originalSession + '/closed/'));
  const checkpoint = page.url();
  const toggleInspector = top.getByRole('button', { name: 'Inspector' });
  await toggleInspector.click();
  await page.locator('#inspector .inspector-start').waitFor();
  assert.equal(page.url(), checkpoint.replace('/closed/', '/tabs/'));
  await page.reload();
  await page.locator('#inspector .inspector-start').waitFor();
  await continueBtn.waitFor();
  await toggleInspector.click();
  assert.equal(page.url(), checkpoint);
  await page.reload();
  await continueBtn.waitFor();
  await draftReady.waitFor();
  assert(
    await continueBtn.evaluate((b) => {
      const rect = b.getBoundingClientRect();
      return rect.top > 0 && rect.bottom < window.innerHeight;
    }),
  );
  await top.getByText('回复中断', { exact: true }).waitFor();
  await capture('checkpoint-after-reload');
  await continueBtn.click();
  await resume.getByText(/消息已在输入框中/).waitFor();
  const draft = await field.inputValue();
  assert(draft.includes(question) && draft.includes('已完成第一步。'));
  assert.equal(await mode('Chat').getAttribute('aria-pressed'), 'true');
  assert.equal(received.length, 12);
  await resume.getByRole('button', { name: '切换模型' }).click();
  await page.locator('.model-picker-menu [data-model="model-alt"]').click();
  assert.equal(await field.inputValue(), draft);
  await send.click();
  await page.getByText('Local reply model-alt 13', { exact: true }).first().waitFor();
  await top.getByText('已回复', { exact: true }).waitFor();
  assert(JSON.stringify(received.at(-1)).includes('已完成第一步。'));
  assert.equal(received.length, 13);
  await workbench.click();
  await inbox.click();
  await interruptions.locator('button.wb-row').filter({ hasText: '配额不足的提问' }).click();
  await draftReady.waitFor();
  await resume.getByRole('button', { name: '恢复到输入框' }).click();
  await resume.getByText(/消息已在输入框中/).waitFor();
  assert.equal(await field.inputValue(), '配额不足的提问');
  assert.equal(await mode('Chat').getAttribute('aria-pressed'), 'true');
  assert.equal(received.length, 13);
  await page.setViewportSize({ width: 320, height: 720 });
  assert(await resume.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await capture('quota-320');
  stage = 'recover a lost draft read without discarding local input';
  await page.setViewportSize({ width: 1280, height: 820 });
  await field.fill('');
  await field.press('Control+s');
  await draftReady.waitFor();
  failDraftRead = 3;
  await page.reload();
  await button('重新读取草稿').waitFor();
  await field.fill('保留我的编辑');
  assert.equal(await send.count(), 0);
  await button('重新读取草稿').click();
  const keep = button('保留本地编辑');
  await page.locator('.composer[data-draft-ready=true]').or(keep).waitFor();
  if (await keep.isVisible()) await keep.click();
  await draftReady.waitFor();
  assert.equal(await field.inputValue(), '保留我的编辑');
  assert.equal(received.length, 13);
  stage = 'recover an archived interrupted turn in place';
  await field.press('Control+s');
  await draftReady.waitFor();
  await actions.click();
  await item('归档').click();
  await page.locator('.welcome').waitFor();
  await workbench.click();
  await inbox.click();
  const archivedRow = interruptions.locator('button.wb-row').filter({ hasText: '配额不足的提问' });
  await archivedRow.getByText('查看归档').waitFor();
  await archivedRow.click();
  await resume.getByRole('button', { name: '恢复会话' }).waitFor();
  assert.equal(await field.count(), 0);
  await capture('archived-interruption');
  await resume.getByRole('button', { name: '恢复会话' }).click();
  await draftReady.waitFor();
  assert.equal(await field.inputValue(), '保留我的编辑');
  assert(await resume.getByRole('button', { name: '恢复到输入框' }).isDisabled());
  assert.equal(received.length, 13);
  assert.equal(writes.filter((action) => action === 'change').length, 4);
  stage = 'another chat finishes while the original stream stalls, then cancel and recover';
  await page.locator('.rail .new').click();
  await page.locator('.welcome').waitFor();
  responseMode = 'stall';
  await mode('Chat').click();
  await field.fill('长时间没有响应的请求');
  await send.click();
  await page.locator('.turn .text').getByText('已完成第一步。', { exact: true }).waitFor();
  const stalled = page.locator('.sessions [title="长时间没有响应的请求"]');
  await stalled.waitFor();
  const pendingTurn = page.locator('main .turn').filter({ hasText: '长时间没有响应的请求' });
  await pendingTurn.locator('.status[data-state=running]').waitFor();
  const stalledRun = p.run(await pendingTurn.getAttribute('data-turn'));
  const assertStillRunning = async () => {
    const status = await stalledRun.status();
    assert.equal(status.session, await stalled.getAttribute('data-session'));
    assert.equal(status.state, 'running');
    await stalled.locator('.session-signal[data-state=running]').waitFor();
    assert.equal(await stalled.locator('.session-signal[data-state=approval]').count(), 0);
  };
  await assertStillRunning();
  await page.locator('.rail .new').click();
  await page.locator('.welcome').waitFor();
  await mode('Chat').click();
  await field.fill('独立会话照常回复');
  await send.click();
  await page.getByText('Local reply model-b 15', { exact: true }).first().waitFor();
  assert(!JSON.stringify(received.at(-1)).includes('长时间没有响应的请求'));
  await assertStillRunning();
  await stalled.click();
  await pendingTurn.locator('.status[data-state=running]').waitFor();
  await draftReady.waitFor();
  failPointRead = true;
  await page.locator('.turn').getByRole('button', { name: '取消运行' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '取消运行', exact: true }).click();
  await resume.getByRole('button', { name: '重新核对中断记录' }).click();
  await continueBtn.click();
  assert((await field.inputValue()).includes('长时间没有响应的请求'));
  assert((await field.inputValue()).includes('已完成第一步。'));
  assert.equal(received.length, 15);
  assert.equal(await page.locator('.rail .links .badge').count(), 0);
  stage = 'independent side chat and return to the original draft';
  {
    await page.setViewportSize({ width: 1440, height: 850 });
    const original = await field.elementHandle();
    const text = await field.inputValue();
    const originalUrl = page.url();
    await top.getByRole('button', { name: 'Inspector' }).click();
    const side = page.locator('#inspector');
    const pinned = page.url();
    const pane = side.locator('.inspector-page:visible');
    const cardChat = side.locator('.inspector-quick-card').filter({ hasText: '会话' });
    await cardChat.click();
    await pane.locator('.composer .seg').getByRole('button', { name: 'Chat', exact: true }).click();
    await pane.locator('.composer textarea').fill('只在侧栏提问');
    await pane.locator('.model-picker-trigger').click();
    await pane.locator('.model-picker-settings').click();
    await dialog.locator('[data-section="chat"]').click();
    assert.equal(await custom.inputValue(), '0');
    await custom.fill('22345');
    await close();
    await pane.locator('.window-trigger').click();
    assert.equal(await pane.locator('.window-panel output').textContent(), '22,345 上下文');
    await page.keyboard.press('Escape');
    await page.locator('main .window-trigger').click();
    assert.equal(await page.locator('main .window-panel output').textContent(), '32,768 上下文');
    await page.keyboard.press('Escape');
    await pane.locator('.effort-value').click();
    await pane.locator('[data-effort=low]').click();
    assert.equal(await page.locator('main .effort-value').textContent(), '默认');
    await Promise.all([sideAccepted.promise, pane.locator('.composer .send:enabled').click()]);
    await side.getByRole('button', { name: '新标签页', exact: true }).click();
    releaseSide.resolve();
    // The late receipt must promote only the hidden chat, without stealing this tab.
    const promoted = side
      .locator('.inspector-tab')
      .filter({ hasText: '只在侧栏提问' })
      .getByRole('button')
      .first();
    await promoted.waitFor();
    await side.getByLabel('搜索工作台').waitFor();
    await promoted.click();
    await pane.getByText('Local reply model-b 16', { exact: true }).first().waitFor();
    assert.equal(received.length, 16);
    assert.equal(submitted.at(-1).binding.contextWindow, 22345);
    assert.equal(submitted.at(-1).binding.contextPreset, 4);
    assert.equal(received.at(-1).reasoning_effort, 'low');
    assert(!JSON.stringify(received.at(-1)).includes('长时间没有响应的请求'));
    await capture('inspector-reply');
    assert.equal(page.url(), pinned);
    assert.equal(await original.evaluate((el) => el.isConnected && el.value), text);
    await side.getByRole('button', { name: '侧栏会话操作', exact: true }).click();
    await side.getByRole('menuitem', { name: '分支', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await side.getByRole('button', { name: '标签页 2', exact: true }).click();
    await side.locator('.inspector-recommendation').filter({ hasText: '独立会话照常回复' }).first().click();
    await pane.getByText('Local reply model-b 15', { exact: true }).first().waitFor();
    await pane.locator('.composer textarea').fill('侧栏历史会话的草稿');
    await side
      .locator('.inspector-tab')
      .filter({ hasText: '只在侧栏提问' })
      .getByRole('button')
      .first()
      .click();
    await pane.getByText('Local reply model-b 16', { exact: true }).first().waitFor();
    assert.equal(await pane.locator('.composer textarea').inputValue(), '');
    await side
      .locator('.inspector-tab')
      .filter({ hasText: '独立会话照常回复' })
      .getByRole('button')
      .first()
      .click();
    assert.equal(await pane.locator('.composer textarea').inputValue(), '侧栏历史会话的草稿');
    assert.equal(page.url(), pinned);
    await top.getByRole('button', { name: 'Inspector' }).click();
    assert.equal(page.url(), originalUrl);
    assert.equal(await original.evaluate((el) => el.isConnected && el.value), text);
    assert.equal(received.length, 16);
  }
  stage = 'choose and revise a plan before an explicit build';
  await page.locator('.rail .new').click();
  await page.locator('.welcome').waitFor();
  await mode('Chat').click();
  const primary = page.locator('main .composer');
  const planInput = primary.locator('textarea');
  responseMode = 'options';
  const goal = '设计会员折扣，保证结算金额可核对';
  await planInput.fill(goal);
  await primary.locator('.send:enabled').click();
  const choose = page.locator('main .plan-choices button').filter({ hasText: '先交付会员折扣' });
  await choose.and(page.locator(':enabled')).waitFor();
  assert.equal(
    await page
      .locator('main .turn')
      .getByText(/先交付会员折扣/)
      .count(),
    1,
  );
  await capture('choices-from-model');
  const here = page.url();
  await choose.click();
  const selectionText = await planInput.inputValue();
  assert.match(selectionText, /我选择方案 A.*会员折扣/);
  assert.equal(received.length, 17);
  assert.equal(await mode('Chat').getAttribute('aria-pressed'), 'true');
  responseMode = 'chosen';
  await primary.locator('.send:enabled').click();
  await button('交给 Work 实施').waitFor();
  assert.equal(await choose.count(), 0);
  assert.equal(received.length, 18);
  assert(JSON.stringify(received.at(-1).messages).includes(selectionText));
  await button('调整计划').click();
  assert.match(await planInput.inputValue(), /验证原价和折后价[\s\S]+我的补充要求是/);
  await planInput.fill('');
  await button('交给 Work 实施').click();
  assert.match(await planInput.inputValue(), /验证原价和折后价[\s\S]+请按这份计划/);
  assert((await planInput.inputValue()).startsWith(goal));
  await capture('build-draft');
  assert.equal(await mode('Super').count(), 0);
  assert.equal(await mode('Work').getAttribute('aria-pressed'), 'true');
  assert.equal(page.url(), here);
  assert.equal(received.length, 18);
  assert.deepEqual(errors, []);
  await browser.close();
  await web.close();
  client.close();
  await daemon.close();
  browser = web = client = daemon = undefined;
  assert(!readFileSync(join(root, 'projects', project.id, 'product.sqlite')).includes(secret));
  console.log(
    'Super by default, explicit Chat, saved permissions, independent side chat, interrupted Chat, quota, usage, checkpoint reload, switch and explicit continuation, directory, provider and model search, upstream list, 64-model cap, inline approval, lost decision, intercepted assist and full, draft, context, loopback replies, stable composer, choose and revise a plan, build draft with original goal, plan and follow-up, session model + history reloaded, copy, timeline, session menu, clear preview, branch, archive, restore, keyboard and pointer, 320/640/960/1280',
    { count, withDiscovery },
  );
} catch (e) {
  console.error('Failed stage', stage);
  if (page && !page.isClosed()) await capture('failed');
  throw e;
} finally {
  await browser?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  model.closeAllConnections();
  model.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

// A throwaway profile and project. No message submissions or external model calls.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startDaemon } from '@omnioperator/product-daemon';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium } from 'playwright-core';
import { launchDocument } from '../services/web/dist/desktop.js';
import { fixtureEngine } from './web-main-fixture.mjs';

for (const name of [
  'OPENCODE_GO_API_KEY',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNICODE_HOME',
])
  delete process.env[name];
const base = realpathSync(mkdtempSync(join(tmpdir(), 'web-sidebar-')));
const root = join(base, 'profile'),
  path = join(base, 'offline-demo'),
  guest = join(base, 'guest');
const screenshot = process.env.OMNI_WEB_SCREENSHOTS;
const capture = async (name) => {
  if (!screenshot || !page) return;
  mkdirSync(screenshot, { recursive: true });
  await page.screenshot({ path: join(screenshot, name + '.png') });
};
let daemon, web, browser, page;
let requests = 0;
const server = createServer((_, res) => {
  requests++;
  res.writeHead(403).end();
});
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  for (const dir of [path, guest]) mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(path, 'index.html'), '<html><body>Test</body></html>');
  daemon = await startDaemon(root);
  fixtureEngine(root, guest);
  web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web') });
  const { id: project, trust } = await web.register(path, true);
  const { generation } = await workbench({ project, trust, generation: 0, body: { action: 'open' } }, root);
  const call = (body) => workbench({ project, trust, generation, body }, root);
  await call({
    action: 'modelConfigure',
    provider: 'local',
    model: 'offline',
    name: 'Offline',
    port: server.address().port,
    revision: 0,
    key: crypto.randomUUID(),
  });
  const create = (title) => call({ action: 'create', title, key: crypto.randomUUID() });
  const first = await create('检查导航栏的交互');
  const second = await create('完善页面布局');
  const start = join(root, 'launch.html');
  const grant = web.prepareLaunch(project, () => rmSync(start, { force: true }));
  writeFileSync(start, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1360, height: 880 }, locale: 'zh-CN' });
  const errors = [],
    actions = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (r.url().endsWith('/workbench/v1')) actions.push(r.postDataJSON().body.action);
  });
  page.setDefaultTimeout(8000);
  const button = (name, parent = page) => parent.getByRole('button', { name, exact: true });
  await page.goto(pathToFileURL(start).href, { waitUntil: 'commit' });
  await page.locator('.rail .new').click();
  const input = page.locator('main .composer textarea');
  const modes = page.locator('main .composer .seg');
  await button('Super', modes).click();
  await input.fill('保留未发送的草稿');
  await page.locator('main .composer .send:enabled').waitFor();
  await capture('before');
  // Manual grants can read the existing declaration but have no access
  // to direct-workbench setup, model selection or automatic approvals.
  let code;
  const paired = await startWeb({
    root,
    assets: resolve('interfaces/cli/dist/web'),
    notice: (value) => {
      code = value;
    },
  });
  try {
    await paired.register(path);
    for (const access of ['work', 'chat', 'read']) {
      const tab = await browser.newPage({ locale: 'zh-CN' });
      tab.setDefaultTimeout(6000);
      const sent = [];
      tab.on('pageerror', (e) => errors.push(e.message));
      tab.on('request', (r) => {
        if (r.url().endsWith('/workbench/v1')) sent.push(r.postDataJSON().body.action);
      });
      await tab.goto(paired.origin);
      const digits = tab.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
      await digits.waitFor();
      assert.equal(await digits.textContent(), code);
      paired.allow(code, access);
      await tab.locator('.rail .new').click();
      const main = tab.locator('main');
      if (access === 'read') {
        await main.getByText('当前页面未授予会话操作权限').waitFor();
        assert.equal(await main.locator('.build-preflight, .composer').count(), 0);
      } else {
        const field = main.locator('.composer textarea');
        await field.fill('未发送的手动配对草稿');
        await main.locator('.composer .send:enabled').waitFor();
        assert(sent.includes('readiness'));
        assert(await main.locator('.permission-trigger').isDisabled());
        assert(await main.locator('.model-picker-trigger').isDisabled());
        await button('Work', main.locator('.composer .seg')).click();
        assert(await main.locator('.composer .send').isEnabled());
        await button('Chat', main.locator('.composer .seg')).click();
        const fail = (route) =>
          route.request().postDataJSON().body.action === 'readiness' ? route.abort() : route.continue();
        await tab.route('**/workbench/v1', fail);
        await button('Super', main.locator('.composer .seg')).click();
        await main.getByText(/暂时无法连接项目/).waitFor();
        assert(await main.locator('.composer .send').isDisabled());
        await tab.unroute('**/workbench/v1', fail);
        await button('重新核对', main.locator('.build-preflight')).click();
        await main.locator('.composer .send:enabled').waitFor();
        assert.equal(await field.inputValue(), '未发送的手动配对草稿');
        await tab.locator('.rail [data-session="' + first.id + '"]').click();
        await main.locator('.composer[data-draft-ready="true"]').waitFor();
        await field.fill('已有会话的草稿');
        await main.locator('.composer .send:enabled').waitFor();
      }
      for (const action of [
        'buildDefaults',
        'buildOptions',
        'prepareBuild',
        'modelConnections',
        'turnPreview',
        'setSessionPermission',
        'submit',
        'create',
        'save',
      ])
        assert(!sent.includes(action), access + ': ' + action);
      await tab.close();
    }
    console.log('Manual work, chat and read grants passed. Checked readiness, retry and draft retention.');
  } finally {
    await paired.close();
  }
  // The direct page must not silently take the manual path while it is
  // still reconciling the two projections of the same project configuration.
  const changingScope = await browser.newPage({ locale: 'zh-CN' });
  changingScope.setDefaultTimeout(7000);
  const next = web.prepareLaunch(project, () => rmSync(start, { force: true }));
  writeFileSync(start, launchDocument(web.origin, next.token), { flag: 'wx', mode: 0o600 });
  let mismatches = 0;
  const changeStamp = async (route) => {
    if (route.request().postDataJSON().body.action !== 'buildOptions') return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    json.result.stamp = '0'.repeat(64);
    mismatches++;
    await route.fulfill({ response, json });
  };
  await changingScope.route('**/workbench/v1', changeStamp);
  await changingScope.goto(pathToFileURL(start).href, { waitUntil: 'commit' });
  await changingScope.locator('.rail .new').click();
  const otherInput = changingScope.locator('main .composer textarea');
  await otherInput.fill('配置变动时保留输入');
  const warning = changingScope.locator('main .build-preflight');
  await warning.filter({ hasText: '项目准备未完成' }).waitFor();
  assert.equal(mismatches, 3);
  assert(await changingScope.locator('main .composer .send').isDisabled());
  await changingScope.unroute('**/workbench/v1', changeStamp);
  await button('重新核对', warning).click();
  await changingScope.locator('main .composer .send:enabled').waitFor();
  assert.equal(await otherInput.inputValue(), '配置变动时保留输入');
  await changingScope.close();
  console.log('Inconsistent setup reads stopped after three checks. Manual refresh restored the draft.');
  async function toggle() {
    const draft = await input.inputValue();
    const startAt = actions.length;
    await page.evaluate(() => {
      const textarea = document.querySelector('main .composer textarea');
      const metrics = { heights: new Set(), x: new Set(), start: new Set(), alerts: 0 };
      const sample = () => {
        metrics.heights.add(document.querySelector('main .feed').getBoundingClientRect().height);
        metrics.x.add(document.querySelector('main .composer .seg button').getBoundingClientRect().right);
        metrics.start.add(document.querySelector('main .welcome h1')?.getBoundingClientRect().top);
      };
      const observer = new MutationObserver((entries) => {
        for (const entry of entries)
          for (const child of entry.addedNodes)
            if (child.classList?.contains('build-preflight')) metrics.alerts++;
        sample();
      });
      sample();
      observer.observe(document.querySelector('main'), { childList: true, subtree: true, attributes: true });
      window.endProbe = () => {
        observer.disconnect();
        return {
          feed: [...metrics.heights],
          welcome: [...metrics.start],
          buttons: [...metrics.x],
          alerts: metrics.alerts,
          same: textarea === document.querySelector('main .composer textarea'),
        };
      };
    });
    for (let i = 0; i < 8; i++) await button(i % 2 ? 'Super' : 'Work', modes).click();
    await page.locator('main .composer .send:enabled').waitFor();
    const metrics = await page.evaluate(() => window.endProbe());
    const reads = actions.slice(startAt).filter((a) => a === 'readiness').length;
    console.log({ metrics, reads });
    assert.equal(await input.inputValue(), draft);
    assert.equal(reads, 0);
    assert.equal(metrics.alerts, 0);
    assert(metrics.same);
    assert.equal(metrics.feed.length, 1);
    assert.equal(metrics.buttons.length, 1);
    assert.equal(metrics.welcome.length, 1);
  }
  await toggle();
  await page.setViewportSize({ width: 360, height: 740 });
  await toggle();
  await page.setViewportSize({ width: 1360, height: 880 });
  await button('Chat', modes).click();
  const recheck = page.waitForResponse(
    (r) => r.url().endsWith('/workbench/v1') && r.request().postDataJSON().body.action === 'readiness',
  );
  await button('Work', modes).click();
  await recheck;
  await page.locator('main .composer .send:enabled').waitFor();
  const rail = page.locator('.rail');
  const row = (id) => rail.locator('.session-row:has([data-session="' + id + '"])');
  const trigger = (id) => row(id).locator('.rail-more');
  const select = (id) => row(id).locator('.nav').click();
  const action = (name) => rail.getByRole('menuitem', { name, exact: true });
  const firstShown = () => rail.locator('.sessions [data-session]').first().getAttribute('data-session');
  assert.equal(await rail.locator('.sessions .rail-more').count(), 2);
  assert.equal(await firstShown(), second.id);
  await rail.locator('.project-row .rail-more').click();
  await action('打开或切换项目').click();
  await page.locator('dialog .project-manager').waitFor();
  await page.keyboard.press('Escape');
  await select(second.id);
  await page.locator('main .composer[data-draft-ready="true"]').waitFor();
  const original = page.url();
  const saved = page.waitForResponse(
    (r) => r.url().endsWith('/workbench/v1') && r.request().postDataJSON().body.action === 'save',
  );
  await input.fill('当前对话草稿');
  await saved;
  await button('Super', modes).click();
  await page.locator('main .composer .send:enabled').waitFor();
  await toggle();
  await trigger(first.id).focus();
  await page.keyboard.press('ArrowDown');
  await action('置顶会话').waitFor();
  await capture('menu');
  await page.keyboard.press('End');
  assert(await action('归档会话').evaluate((el) => el === document.activeElement));
  await page.keyboard.press('Escape');
  assert(await trigger(first.id).evaluate((el) => el === document.activeElement));
  await trigger(first.id).click();
  await action('置顶会话').click();
  await rail.locator('.session-row[data-pinned]').waitFor();
  assert.equal(await firstShown(), first.id);
  await trigger(first.id).click();
  await action('重命名').click();
  const dialog = rail.locator('dialog');
  const field = dialog.getByLabel('会话名称');
  assert.equal(await field.inputValue(), '检查导航栏的交互');
  await field.fill('   ');
  assert(await button('保存', dialog).isDisabled());
  const renamed = '修复会话切换时的闪动';
  await field.fill(renamed);
  await capture('rename');
  await field.press('Enter');
  await row(first.id).getByText(renamed, { exact: true }).waitFor();
  assert.equal(page.url(), original);
  assert.equal(await input.inputValue(), '当前对话草稿');
  // Keep the user's clipboard intact.
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.copied = text;
        },
      },
    }),
  );
  await trigger(first.id).click();
  await action('复制 Session ID').click();
  await rail.locator('.session-copied').waitFor();
  assert.equal(await page.evaluate(() => window.copied), first.id);
  await trigger(first.id).click();
  await action('归档会话').click();
  await row(first.id).waitFor({ state: 'detached' });
  assert.equal(page.url(), original);
  await button('归档', rail).click();
  await trigger(first.id).click();
  await action('恢复会话').click();
  await row(first.id).waitFor({ state: 'detached' });
  await button('最近', rail).click();
  await row(first.id).waitFor();
  assert.equal(await input.inputValue(), '当前对话草稿');
  await page.reload();
  await row(first.id).getByText(renamed, { exact: true }).waitFor();
  assert.equal(await firstShown(), first.id);
  await page.locator('main .composer[data-draft-ready="true"]').waitFor();
  assert.equal(await input.inputValue(), '当前对话草稿');
  // Lose the return packet only after the host commits. A lookup must resolve
  // the exact original intent without a second pin or branch.
  const lost = new Set(['pinSession', 'create']);
  const beforeLoss = actions.length;
  await page.route('**/workbench/v1', async (route) => {
    const kind = route.request().postDataJSON().body.action;
    if (!lost.delete(kind)) return route.continue();
    const result = await route.fetch({ maxRetries: 0 });
    assert((await result.json()).ok);
    await route.abort();
  });
  await trigger(first.id).click();
  await action('取消置顶').click();
  await button('核查原请求', page.getByTestId('command-receipt')).waitFor();
  await trigger(first.id).click();
  assert(await action('重命名').isDisabled());
  await page.keyboard.press('Escape');
  await button('核查原请求', page.getByTestId('command-receipt')).click();
  await button('关闭回执').click();
  await rail.locator('.session-row[data-pinned]').waitFor({ state: 'detached' });
  assert.equal(await firstShown(), second.id);
  await trigger(first.id).click();
  await action('分叉会话').click();
  await row(first.id).locator('.rail-more[data-review]').waitFor();
  await trigger(first.id).click();
  await action('核查原分支').click();
  const child = rail.locator('.nav.active');
  await child.getByText(renamed + ' · 分支', { exact: true }).waitFor();
  const afterLoss = actions.slice(beforeLoss);
  for (const a of ['pinSession', 'create']) assert.equal(afterLoss.filter((x) => x === a).length, 1);
  assert.equal(afterLoss.filter((x) => x === 'lookup').length, 2);
  await page.unroute('**/workbench/v1');
  const other = await child.getAttribute('data-session');
  const thread = await call({ action: 'thread', session: other, after: 0, watermark: 0 });
  assert.equal(thread.current.parent, first.id);
  await page.locator('main .composer[data-draft-ready="true"]').waitFor();
  assert.equal(await input.inputValue(), '');
  await capture('branch');
  await rail.locator('.project-new').click();
  await page.waitForURL('**/c/new');
  await page.waitForFunction(
    () => document.activeElement === document.querySelector('main .composer textarea'),
  );
  assert.equal(await input.inputValue(), '');
  assert.equal(await rail.locator('.session-row').count(), 3);
  await select(first.id);
  await page.locator('main .top>b').filter({ hasText: renamed }).waitFor();
  await trigger(first.id).click();
  await action('重命名').click();
  await field.fill('当前会话的新标题');
  await button('保存', dialog).click();
  await page.locator('main .top>b').filter({ hasText: '当前会话的新标题' }).waitFor();
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await trigger(first.id).click();
  await action('复制 Session ID').click();
  assert.equal(await dialog.getByLabel('Session ID').inputValue(), first.id);
  await page.keyboard.press('Escape');
  await button('Theme').click();
  await page.waitForSelector('html[data-theme=dark]');
  await page.setViewportSize({ width: 320, height: 610 });
  await button('Menu').click();
  await trigger(first.id).click();
  const menu = rail.locator('[role=menu]');
  await menu.waitFor();
  const bounds = await menu.boundingBox();
  assert(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 320 && bounds.y + bounds.height <= 610);
  await capture('narrow');
  await page.keyboard.press('Escape');
  await rail.locator('.project-new').click();
  await page.waitForURL('**/c/new');
  assert(await rail.isHidden());
  assert(!actions.includes('submit'));
  assert.equal(requests, 0);
  assert.deepEqual(errors, []);
  console.log(
    'Sidebar passed. Desktop, narrow, saved draft, pin and rename, copy fallback, archive and restore, branch parent, lost replies, new conversation. No model calls.',
  );
} catch (e) {
  await capture('error');
  throw e;
} finally {
  await browser?.close();
  await web?.close();
  await daemon?.close();
  server.close();
  rmSync(base, { recursive: true, force: true });
}

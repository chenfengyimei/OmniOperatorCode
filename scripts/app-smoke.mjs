// Visible Electron and a real Chromium tab. Only the loopback model is scripted.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { startDaemon } from '@omnioperator/product-daemon';
import { connect } from '@omnioperator/product-sdk';
import { chromium } from 'playwright-core';
import { limits, messageFocusContrast } from '../tests/web/contrast.ts';
import { closeDesktop, desktopEnvironment, launchDesktop } from './app-fixture.mjs';

// Exercise Windows-style short names even on a Mac. Electron loadFile and
// pathToFileURL encode the tilde in RUNNER~1 differently.
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omni-app-USER~1 中文 %23 #-')));
const root = join(dir, 'state'),
  project = join(dir, '桌面演示');
const question = '只讨论，桌面工作台如何连接已有的 Web 会话？';
const answer = '桌面端与浏览器共用本机网关。';
const followUp = '只讨论，刚才提到的两个入口如何接续聊天？';
const continued = '从同一项目的会话列表打开刚才的会话，就能接着聊。';
let sawPriorTurn = false;
let requests = 0,
  main = false;
const provider = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const packet = JSON.parse(body);
  main ||= packet.messages[0].content.includes('Main in Super mode');
  const following = body.includes(followUp);
  if (following) sawPriorTurn = body.includes(question) && body.includes(answer);
  requests++;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const row of [
    {
      choices: [
        {
          index: 0,
          delta: { content: '## 连接方式\n\n' + (following ? continued : answer) },
          finish_reason: null,
        },
      ],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 } },
  ])
    res.write('data: ' + JSON.stringify(row) + '\n\n');
  res.end('data: [DONE]\n\n');
});
let daemon, client, app, browser, reader, page;
const errors = [];
try {
  mkdirSync(project);
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const p = await client.projects.open({ path: project });
  await p.trust(true);
  await client.call('model.set', {
    project: p.id,
    provider: 'local',
    endpoint: 'http://127.0.0.1:' + provider.address().port + '/v1',
    model: 'local',
    cost: 100000,
    rate: 1000000,
    tokens: 50000,
    key: 'config',
    revision: 0,
  });
  const args = process.argv.slice(2);
  const packaged = !!args[0];
  if (packaged) {
    // Seed only the temporary profile. The installed app must supply Node and start its own daemon.
    await daemon.close();
    daemon = undefined;
  }
  const env = desktopEnvironment(root, packaged);
  app = await launchDesktop(root, args[0]);
  page = await app.firstWindow({ timeout: 12000 });
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(12000);
  const composer = page.locator('main .composer');
  const editor = composer.locator(':scope > textarea');
  await editor.and(page.locator(':focus')).waitFor();
  assert((await messageFocusContrast(editor)) >= limits.messageFocus);
  if (packaged) {
    assert.notEqual((await client.call('daemon.status', {})).pid, process.pid);
    assert.equal(
      (await client.call('daemon.doctor', {})).find((r) => r.component === 'node').detail,
      '24.16.0',
    );
  }
  const updates = await app.evaluate(async ({ Menu, dialog }) => {
    const items = Menu.getApplicationMenu().items.flatMap((group) => group.submenu?.items ?? []);
    const get = (label) => items.find((row) => row.label === label);
    const original = dialog.showMessageBox;
    let description;
    try {
      dialog.showMessageBox = async ({ detail }) => {
        description = detail;
        return { response: 0 };
      };
      get('检查更新…').click();
      return {
        description,
        rollback: get('回退到上一版本…').enabled,
        install: get('安装已下载的更新…').enabled,
      };
    } finally {
      dialog.showMessageBox = original;
    }
  });
  assert.equal(updates.rollback, false);
  assert.equal(updates.install, false);
  assert.match(updates.description, /未配置受信更新源/);
  const meta = JSON.parse(readFileSync(join(root, 'web.json'), 'utf8'));
  const host = await page.evaluate(async () => {
    const result = await window.omniHost.invoke({
      protocol: 'app-host.v1',
      version: '1.0.0',
      id: 'test',
      capability: 'clipboard',
      action: 'readText',
      args: {},
      cancellable: false,
    });
    return {
      capabilities: await window.omniHost.capabilities(),
      denied: !result.ok,
      node: typeof window.require,
      process: typeof window.process,
    };
  });
  assert.equal(host.node, 'undefined');
  assert.equal(host.process, 'undefined');
  assert.equal(host.denied, true);
  assert.equal(host.capabilities.appBuild, meta.build);
  assert.equal(new URL(page.url()).origin, meta.origin);
  assert.equal(
    await composer.getByRole('button', { name: 'Super', exact: true }).getAttribute('aria-pressed'),
    'true',
  );
  await editor.fill(question);
  await editor.press('Enter');
  const reply = page.locator('main .turn').getByText(answer, { exact: true });
  const approval = page.locator('main .turn').getByRole('button', { name: /^允许/ }).first();
  await reply.or(approval).first().waitFor();
  if (await approval.isVisible()) await approval.click();
  await reply.waitFor();
  assert.equal(requests, 1);
  assert(main);
  await page.locator('main .turn').getByRole('heading', { name: '连接方式' }).waitFor();
  await page.screenshot({ path: resolve('dist/app-smoke.png') });
  await app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()
      .items.flatMap((group) => group.submenu?.items ?? [])
      .find((row) => row.label === '打开项目…');
    item.click();
  });
  await page.locator('dialog .project-manager').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'detached' });

  reader = fork(resolve('services/web/dist/app-entry.js'), [project], {
    env,
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const [grant] = await once(reader, 'message', { signal: AbortSignal.timeout(10000) });
  assert.equal(grant.type, 'ready');
  assert.equal(grant.owned, false);
  assert.equal(grant.origin, meta.origin);
  browser = await chromium.launch({ headless: true });
  const web = await browser.newPage({ viewport: page.viewportSize() || { width: 1440, height: 920 } });
  await web.goto(pathToFileURL(grant.file).href);
  await web.locator('main .composer textarea').waitFor();
  assert.equal(await web.evaluate(() => typeof window.omniHost), 'undefined');
  assert.equal(await web.locator('meta[name=workbench]').getAttribute('content'), meta.build);
  if (!(await web.getByText(answer, { exact: true }).isVisible()))
    await web.locator('.rail .session-trigger, .rail .session').first().click();
  await web.getByText(answer, { exact: true }).waitFor({ timeout: 5500 });
  await page.reload();
  await page.getByText(answer, { exact: true }).waitFor();
  assert.equal(requests, 1);
  const other = web.locator('main .composer textarea');
  await other.fill(followUp);
  await other.press('Enter');
  const next = web.getByText(continued, { exact: true });
  const confirm = web.locator('main .turn').getByRole('button', { name: /^允许/ }).first();
  await next.or(confirm).first().waitFor({ timeout: 12000 });
  if (await confirm.isVisible()) await confirm.click();
  await next.waitFor({ timeout: 12000 });
  assert(sawPriorTurn, 'Web follow-up did not contain the original desktop exchange');
  assert.equal(requests, 2);
  await page.reload();
  await page.getByText(continued, { exact: true }).waitFor();
  await browser.close();
  browser = undefined;
  reader.disconnect();
  const offline = app.waitForEvent('window', { timeout: 12000 });
  writeFileSync(join(root, 'web-stop-' + meta.instance), 'stop', { mode: 0o600, flag: 'wx' });
  page = await offline;
  await page.getByText('离线只读', { exact: true }).waitFor({ timeout: 6500 });
  await page.getByText(answer, { exact: true }).waitFor({ timeout: 4500 });
  assert.equal(await page.locator('textarea,.composer').count(), 0);
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  await page.getByText(continued, { exact: true }).waitFor();
  await page.screenshot({ path: resolve('dist/app-offline.png') });
  const online = app.waitForEvent('window', { timeout: 12000 });
  await page.getByRole('button', { name: '重新连接' }).click();
  page = await online;
  await page.locator('main .composer textarea').waitFor({ timeout: 12000 });
  if (!(await page.getByText(answer, { exact: true }).isVisible()))
    await page.locator('.rail .session-trigger, .rail .session').first().click();
  await page.getByText(answer, { exact: true }).waitFor({ timeout: 6000 });
  await page.getByText(continued, { exact: true }).waitFor();
  assert.equal(requests, 2);
  const running = await client.call('daemon.status', {});
  await closeDesktop(app);
  app = undefined;
  for (let i = 0; i < 60 && existsSync(join(root, 'web.json')); i++) await delay(100);
  assert(!existsSync(join(root, 'web.json')));
  // Start Web independently. Reopening the desktop must borrow the new gateway,
  // restore the same two turns and leave that gateway alive after quitting.
  reader = fork(resolve('services/web/dist/app-entry.js'), [project], {
    env,
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const [owner] = await once(reader, 'message', { signal: AbortSignal.timeout(12000) });
  assert.equal(owner.type, 'ready');
  assert.equal(owner.owned, true);
  browser = await chromium.launch({ headless: true });
  const tab = await browser.newPage();
  await tab.goto(pathToFileURL(owner.file).href);
  await tab.locator('main .composer textarea').waitFor();
  app = await launchDesktop(root, args[0]);
  page = await app.firstWindow({ timeout: 14000 });
  await page.locator('main .composer textarea').waitFor({ timeout: 12000 });
  assert.equal(new URL(page.url()).origin, owner.origin);
  if (!(await page.getByText(continued, { exact: true }).isVisible()))
    await page.locator('.rail .sessions [data-session], .rail .sessions .worker-row .nav').first().click();
  await page.getByText(continued, { exact: true }).waitFor({ timeout: 6000 });
  await page.getByText(answer, { exact: true }).waitFor({ timeout: 6000 });
  await page.screenshot({ path: resolve('dist/app-restored.png') });
  await closeDesktop(app);
  app = undefined;
  await tab.reload();
  await tab.locator('main .composer textarea').waitFor({ timeout: 12000 });
  assert.equal(JSON.parse(readFileSync(join(root, 'web.json'), 'utf8')).instance, owner.instance);
  await tab.close();
  const stopped = once(reader, 'exit', { signal: AbortSignal.timeout(8000) });
  reader.disconnect();
  await stopped;

  // Keep another build open in Chromium. The desktop must retain its own
  // build, share the project history and leave the browser's writer alone.
  reader = fork(resolve('scripts/app-browser-fixture.mjs'), [project], {
    env,
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const [alternate] = await once(reader, 'message', { signal: AbortSignal.timeout(12000) });
  assert.equal(alternate.owned, true);
  assert.notEqual(alternate.build, meta.build);
  const entry = join(root, 'web.json');
  const original = readFileSync(entry, 'utf8');
  const otherTab = await browser.newPage();
  await otherTab.goto(pathToFileURL(alternate.file).href);
  await otherTab.locator('main .composer textarea').waitFor({ timeout: 12000 });
  assert.equal(await otherTab.locator('meta[name=workbench]').getAttribute('content'), alternate.build);
  app = await launchDesktop(root, args[0]);
  page = await app.firstWindow({ timeout: 14000 });
  page.setDefaultTimeout(12000);
  await page.locator('main .composer textarea').waitFor();
  const origin = new URL(page.url()).origin;
  assert.notEqual(origin, alternate.origin);
  assert.equal(await page.locator('meta[name=workbench]').getAttribute('content'), meta.build);
  assert.equal(await page.evaluate(async () => (await window.omniHost.capabilities()).appBuild), meta.build);
  if (!(await page.getByText(continued, { exact: true }).isVisible()))
    await page.locator('.rail .sessions [data-session], .rail .sessions .worker-row .nav').first().click();
  await page.getByText(continued, { exact: true }).waitFor();
  await page.reload();
  await page.getByText(answer, { exact: true }).waitFor();
  assert.equal(readFileSync(entry, 'utf8'), original);
  await closeDesktop(app);
  app = undefined;
  await assert.rejects(fetch(origin + '/info', { signal: AbortSignal.timeout(1500) }), { name: 'TypeError' });
  assert.equal(readFileSync(entry, 'utf8'), original);
  await otherTab.reload();
  await otherTab.locator('main .composer textarea').waitFor({ timeout: 12000 });
  assert.equal(new URL(otherTab.url()).origin, alternate.origin);
  assert.equal((await client.call('daemon.status', {})).id, running.id);
  assert.equal(requests, 2);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      packaged,
      build: meta.build,
      platform: process.platform,
      app: host.capabilities.hostBuild,
      main,
      requests,
      webFollowUp: sawPriorTurn,
      restart: true,
      borrowedGateway: true,
      differentBuild: true,
      markdown: true,
      web: true,
      offline: true,
      reconnect: true,
      reload: true,
      provider: 'local',
    }),
  );
} catch (error) {
  if (page && !page.isClosed())
    console.error(
      'Temporary window',
      new URL(page.url()).protocol,
      (
        await page
          .locator('body')
          .textContent({ timeout: 1000 })
          .catch(() => '')
      ).slice(-750),
      errors,
    );
  throw error;
} finally {
  await browser?.close();
  if (reader?.connected) reader.disconnect();
  await closeDesktop(app);
  for (let i = 0; i < 60 && existsSync(join(root, 'web.json')); i++) await delay(100);
  if (!daemon && client) {
    await client.call('daemon.stop', {}).catch(() => {});
    for (let i = 0; i < 50 && (await client.call('daemon.status', {}).catch(() => null)); i++)
      await delay(100);
    await delay(300);
  }
  client?.close();
  await daemon?.close();
  provider.closeAllConnections();
  provider.close();
  rmSync(dir, { recursive: true, force: true });
}

// Visible Electron and a real Chromium tab. Only the loopback model is scripted.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import {
  writeFileSync,
  existsSync,
  mkdtempSync,
  realpathSync,
  mkdirSync,
  rmSync,
  readFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron, chromium } from 'playwright-core';
import { startDaemon } from '@omnioperator/product-daemon';
import { connect } from '@omnioperator/product-sdk';

const appDir = resolve('interfaces/app');
const require = createRequire(join(appDir, 'package.json'));
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omni-app-')));
const root = join(dir, 'state'),
  project = join(dir, '桌面演示');
const env = {
  ...process.env,
  OMNICODE_HOME: root,
  OMNICODE_DEVELOPMENT_NODE: process.execPath,
  CI: '1',
  OMNICODE_AUTO_BUILD: '0',
};
for (const name of [
  'ELECTRON_RUN_AS_NODE',
  'NODE_OPTIONS',
  'NODE_PATH',
  'OPENCODE_GO_API_KEY',
  'DEEPSEEK_API_KEY',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete env[name];
const question = '只讨论，桌面工作台如何连接已有的 Web 会话？';
const answer = '桌面端与浏览器共用本机网关。';
let requests = 0,
  main = false;
const provider = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const packet = JSON.parse(body);
  main ||= packet.messages[0].content.includes('Main in Super mode');
  requests++;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const row of [
    { choices: [{ index: 0, delta: { content: '## 连接方式\n\n' + answer }, finish_reason: null }] },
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
    delete env.OMNICODE_DEVELOPMENT_NODE;
    env.PATH = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32') : '/usr/bin:/bin';
  }
  app = await _electron.launch({
    executablePath: packaged ? resolve(args[0]) : require('electron'),
    args: packaged ? [] : [appDir],
    env,
    timeout: 17000,
  });
  page = await app.firstWindow({ timeout: 12000 });
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(12000);
  const composer = page.locator('main .composer');
  const editor = composer.locator('textarea');
  await editor.waitFor();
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
  await page.screenshot({ path: resolve('dist/app-offline.png') });
  const online = app.waitForEvent('window', { timeout: 12000 });
  await page.getByRole('button', { name: '重新连接' }).click();
  page = await online;
  await page.locator('main .composer textarea').waitFor({ timeout: 12000 });
  if (!(await page.getByText(answer, { exact: true }).isVisible()))
    await page.locator('.rail .session-trigger, .rail .session').first().click();
  await page.getByText(answer, { exact: true }).waitFor({ timeout: 6000 });
  assert.equal(requests, 1);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      packaged,
      build: meta.build,
      platform: process.platform,
      app: host.capabilities.hostBuild,
      main,
      requests,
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
  if (app) {
    const child = app.process();
    const watchdog = setTimeout(() => child.kill('SIGKILL'), 7000);
    try {
      await app.close();
    } finally {
      clearTimeout(watchdog);
    }
  }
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

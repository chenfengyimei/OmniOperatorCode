import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { startDaemon } from '@omnioperator/product-daemon';
import { startWeb } from '@omnioperator/web-gateway';
import { launchDocument } from '../services/web/dist/desktop.js';
import { local, open, syntheticEngine } from '../tests/web/settings-fixture.ts';
for (const key of [
  'OPENCODE_GO_API_KEY',
  'OMNICODE_HOME',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNI_GIT_PROFILE',
])
  delete process.env[key];
// Only synthetic registration metadata is installed. The first Work turn waits
// for approval throughout the test. Never start a guest or contact a provider.
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'queue-ui-')));
const root = join(dir, 'profile'),
  path = join(dir, 'Queue'),
  guest = join(dir, 'guest');
const limit = 1023;
const ids = [];
const msg = (i) => `任务 ${i} ${'🌳'.repeat(600)} 结尾`;
let browser,
  host,
  web,
  stage = 'setup';
try {
  mkdirSync(path);
  mkdirSync(guest, { mode: 0o700 });
  writeFileSync(join(path, 'main.js'), 'export default 42;');
  host = await startDaemon(root);
  web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web') });
  const project = await web.register(path, true);
  syntheticEngine(root, guest);
  const call = await open(root, project.id, project.trust);
  await call(local());
  await call({ action: 'scan', key: randomUUID() });
  await call({
    action: 'prepareBuild',
    key: randomUUID(),
    stamp: (await call({ action: 'buildDefaults' })).stamp,
  });
  const { id: session } = await call({ action: 'create', title: '大队列', key: randomUUID() });
  const submit = (text) =>
    call({
      action: 'submit',
      session,
      mode: 'work',
      family: 'direct',
      revision: 1,
      key: randomUUID(),
      text,
      binding: { revision: 1 },
      saveToProject: 0,
    });
  const active = await submit('修改 main.js，导出 43');
  for (let i = 0; i < limit; i++) ids.push((await submit(msg(i))).id);
  const read = () => call({ action: 'thread', session, watermark: 0, after: 0 });
  const head = await read();
  console.log('Queued', head.queue.length, 'rows; frame', Buffer.byteLength(JSON.stringify(head)), 'bytes');
  assert.equal(head.activeWork, active.id);
  const executablePath = process.env.OMNI_WEB_EXECUTABLE;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: 'zh-CN' });
  page.setDefaultTimeout(15000);
  const issues = [];
  let sent = 0;
  page.on('pageerror', (e) => issues.push(e.message));
  page.on('request', (req) => {
    if (req.url().endsWith('/workbench/v1')) {
      const b = req.postDataJSON().body;
      if (b.action === 'submit') sent++;
      if (['decide', 'confirm'].includes(b.action)) issues.push(b.action);
    }
  });
  const file = join(root, 'launch.html');
  const grant = web.prepareLaunch(project.id, () => rmSync(file, { force: true }));
  writeFileSync(file, launchDocument(web.origin, grant.token), { mode: 0o600 });
  stage = 'open session';
  await page.goto(pathToFileURL(file).href, { waitUntil: 'commit' });
  await page.locator('.rail [data-session="' + session + '"]').click();
  const rows = page.locator('.queued-message');
  stage = 'list';
  await rows.last().waitFor({ state: 'attached' });
  assert.equal(await rows.count(), limit);
  const row = (id) => page.locator('[data-message="' + id + '"]');
  const inspect = row(ids[0]).getByRole('button', { name: '查看排队消息' });
  stage = 'inspect full message';
  await inspect.click();
  await page.locator('.queue-detail').waitFor();
  assert.equal(await page.locator('.queue-detail').textContent(), msg(0));
  await page.keyboard.press('Escape');
  stage = 'move';
  const moved = page.locator(`.queued-message:first-child[data-message="${ids[1]}"]`);
  await row(ids[1]).locator('.queue-grip').press('ArrowUp');
  await moved.waitFor({ state: 'attached' });
  stage = 'refresh';
  await page.reload();
  await moved.waitFor({ state: 'attached' });
  stage = 'full queue';
  const field = page.locator('main .composer textarea');
  const draft = '继续修改 main.js';
  await field.fill(draft);
  await page.locator('main .composer .send:enabled').click();
  await page.getByText(/项目队列已满，消息已保留/).waitFor();
  assert.equal(sent, 1);
  assert.equal(await field.inputValue(), draft);
  assert.equal(await rows.count(), limit);
  stage = 'remove';
  await row(ids[1]).getByRole('button', { name: '移出队列' }).click();
  await row(ids[1]).waitFor({ state: 'detached' });
  assert.equal(await rows.count(), limit - 1);
  assert.equal((await read()).queue[0].id, ids[0]);
  stage = 'resend';
  await page.locator('main .composer .send:enabled').click();
  await page.waitForFunction((count) => document.querySelectorAll('.queued-message').length === count, limit);
  assert.equal((await read()).queue.at(-1).text, draft);
  assert.equal(sent, 2);
  assert.deepEqual(issues, []);
  assert.equal((await call({ action: 'modelScope' })).usage.requests, 0);
  console.log(
    'PASS Chromium',
    browser.version(),
    limit,
    'queue, full Unicode details, reorder, reload, preserved draft, remove, resend',
  );
} catch (e) {
  console.error(stage, e);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await web?.close();
  await host?.close();
  rmSync(dir, { force: true, recursive: true, maxRetries: 5 });
}

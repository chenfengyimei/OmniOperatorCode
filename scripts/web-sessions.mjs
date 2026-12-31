// Real WB requests, an isolated product journal and disposable Chromium or Electron profiles.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startDaemon } from '@omnioperator/product-daemon';
import { connect } from '@omnioperator/product-sdk';
import { digest, openJournal } from '@omnioperator/product-store';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium } from 'playwright-core';
import { launchDocument } from '../services/web/dist/desktop.js';
import { closeDesktop, launchDesktop } from './app-fixture.mjs';

for (const key of [
  'OMNICODE_HOME',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
  'OPENCODE_GO_API_KEY',
])
  delete process.env[key];
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omni-app-sessions-')));
const root = join(dir, 'profile'),
  path = join(dir, 'Studio'),
  file = join(dir, 'launch.html');
const errors = [],
  writes = [];
let daemon, client, web, browser, page, desktop;
const app = process.argv[2] === '--desktop';

const packets = [];
const provider = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  packets.push(JSON.parse(body));
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const row of [
    { choices: [{ index: 0, delta: { content: '## 进度汇总\n\n已接续两个会话。' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 } },
  ])
    res.write('data: ' + JSON.stringify(row) + '\n\n');
  res.end('data: [DONE]\n\n');
});
async function capture(name) {
  if (!process.env.OMNI_WEB_SCREENSHOTS || !page) return;
  mkdirSync(process.env.OMNI_WEB_SCREENSHOTS, { recursive: true });
  await page.screenshot({ path: join(process.env.OMNI_WEB_SCREENSHOTS, 'sessions-' + name + '.png') });
}
try {
  mkdirSync(path);
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const first = await client.projects.open({ path });
  await first.trust(true);
  const p = await client.projects.open({ path });
  await client.call('model.set', {
    project: p.id,
    provider: 'local',
    endpoint: 'http://127.0.0.1:' + provider.address().port + '/v1',
    model: 'local',
    tokens: 60000,
    rate: 1000000,
    cost: 100000,
    key: 'config',
    revision: 0,
  });
  const a = (await p.conversations.create({ title: '开发数据看板' })).id;
  const b = (await p.conversations.create({ title: '完善筛选交互' })).id;
  const project = p.id,
    trust = p.info.revision;
  client.close();
  await daemon.close();
  const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
  const members = ['frontend', 'backend'].map((module) => ({
    module,
    workerId: randomUUID(),
    files: [module + '/index.ts'],
  }));
  const run = randomUUID();
  try {
    db.atomic(() => {
      for (const session of [a, b]) db.put('session-family', session, { trust, family: 'super' });
      for (let i = 0; i < 12; i++) {
        const id = i === 0 ? run : randomUUID(),
          session = i % 2 ? b : a;
        const base = { project, session, key: randomUUID(), mode: i === 0 ? 'build' : 'ask' };
        db.put('run', id, {
          ...base,
          id,
          state: 'completed',
          created: db.now() - 60000 + 1000 * i,
          revision: 3,
          answer: '**进展** ' + i,
        });
        db.put('binding', id, { trust, model: 0 });
        db.put('input', id, { ...base, text: '检查任务 ' + i });
      }
      const roster = { project, trust, session: a, run, members };
      db.put('worker-roster', run, { roster, seal: digest(roster) });
      const payload = {
        project,
        run,
        developer: {
          assignment: { objective: '检查数据看板', criteria: '核对两项指标', at: db.now() },
          report: { summary: '已核对两项指标', at: db.now() },
        },
        reviewer: null,
        calls: [],
      };
      db.put('worker-thread', run, { payload, seal: digest(payload) });
    });
    db.checkpoint();
  } finally {
    db.close();
  }
  daemon = undefined;
  if (app) {
    desktop = await launchDesktop(root, process.argv[3]);
    page = await desktop.firstWindow({ timeout: 16000 });
    await page.setViewportSize({ width: 1380, height: 900 });
    await page.locator('main .composer').waitFor({ timeout: 15000 });
    client = await connect({ root, start: false });
    assert.notEqual((await client.call('daemon.status', {})).pid, process.pid);
  } else {
    daemon = await startDaemon(root);
    web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web') });
    const scope = await web.register(path);
    const grant = web.prepareLaunch(scope.id, () => rmSync(file, { force: true }));
    writeFileSync(file, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
    browser = await chromium.launch({
      headless: true,
      ...(process.env.OMNI_WEB_EXECUTABLE && { executablePath: process.env.OMNI_WEB_EXECUTABLE }),
    });
    page = await browser.newPage({
      viewport: { width: 1380, height: 900 },
      hasTouch: true,
      locale: 'zh-CN',
      serviceWorkers: 'block',
    });
  }
  page.setDefaultTimeout(7500);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', async (r) => {
    if (!r.url().endsWith('/workbench/v1')) return;
    const { body } = r.request().postDataJSON();
    if ('key' in body) writes.push(body.action);
    if (
      !r.ok() &&
      ['organizeSessions', 'mergeSessions', 'sessionDirectory', 'mergedHistory'].includes(body.action)
    )
      errors.push([body.action, r.status()]);
  });
  const rail = page.locator('.rail .sessions');
  const button = (name, area = page) => area.getByRole('button', { name, exact: true });
  const entry = (id) => rail.locator('[data-session="' + id + '"]');
  const group = (name) => rail.getByRole('region', { name, exact: true });
  const row = (name) => rail.locator('.worker-row').filter({ hasText: name });
  const checkHierarchy = async (title) => {
    const parent = rail.locator('[data-session]').getByText(title, { exact: true });
    const folder = await page.locator('.rail .project .cube').boundingBox();
    const label = await parent.boundingBox();
    const children = group(title + ' · Worker');
    const guide = await children.boundingBox();
    assert(folder && label && guide);
    assert(Math.abs(folder.x - label.x) <= 1, 'Top-level titles must align with the folder icon');
    assert(guide.x > label.x && guide.y >= label.y + label.height);
    for (const child of await children.locator('button.nav').all()) {
      const branch = await child.locator('svg').first().boundingBox();
      const name = await child.locator('span').first().boundingBox();
      assert(branch && name);
      assert(branch.x > guide.x && branch.x + branch.width < name.x);
      assert(name.x - label.x >= 28, 'Worker names must be indented from the parent title');
    }
  };
  const menu = async (el, text) => {
    await el.click();
    await page.getByRole('menuitem', { name: text, exact: true }).click();
  };
  const drag = async (from, to, lower = false) => {
    await from.hover();
    await page.mouse.down();
    try {
      await rail.locator('[data-drop="moving"]').waitFor();
      const end = await to.boundingBox();
      assert(end);
      await page.mouse.move(end.x + 48, end.y + (lower ? 0.8 : 0.24) * end.height, { steps: 14 });
      await rail.locator('[data-drop]:not([data-drop="moving"])').waitFor();
    } finally {
      await page.mouse.up();
    }
  };
  if (!app) await page.goto(pathToFileURL(file).href, { waitUntil: 'commit' });
  await row('frontend').waitFor();
  const links = page.locator('.rail .links');
  assert.equal(await links.getByRole('button').count(), 2);
  await button('工作台', links).waitFor();
  await button('外部委托事件', links).waitFor();
  await button('收起 Worker · 开发数据看板').click();
  await row('backend').waitFor({ state: 'detached' });
  await page.reload();
  await button('展开 Worker · 开发数据看板').click();
  await row('backend').waitFor();
  await capture('tree');
  await checkHierarchy('开发数据看板');
  await drag(entry(a), entry(b));
  await rail.locator('[data-session]').first().and(entry(a)).waitFor();
  if (!app) {
    const touch = await page.context().newCDPSession(page);
    const from = await entry(b).boundingBox();
    const to = await entry(a).boundingBox();
    assert(from && to);
    const finger = (type, y) =>
      touch.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: y === undefined ? [] : [{ x: from.x + 48, y }],
      });
    await finger('touchStart', from.y + from.height / 2);
    await rail.locator('[data-drop="moving"]').waitFor();
    await finger('touchMove', from.y - 10);
    await finger('touchMove', to.y + to.height / 4);
    await finger('touchEnd');
    await touch.detach();
    await rail.locator('[data-session]').first().and(entry(b)).waitFor();
    await entry(a).press('Alt+ArrowUp');
    await rail.locator('[data-session]').first().and(entry(a)).waitFor();
  }
  await drag(row('backend').locator('button.nav'), row('frontend'));
  await group('开发数据看板 · Worker')
    .locator('.worker-row')
    .first()
    .filter({ hasText: 'backend' })
    .waitFor();
  await drag(row('frontend').locator('button.nav'), entry(b));
  await group('完善筛选交互 · Worker').getByText('frontend').waitFor();
  await page.reload();
  await group('完善筛选交互 · Worker').getByText('frontend').waitFor();
  await row('frontend').locator('button.nav').click();
  await page.locator('#inspector .worker-chat .composer textarea').waitFor();
  await page.locator('#inspector .worker-identity button[title="' + members[0].workerId + '"]').waitFor();
  await capture('moved');
  const more = row('frontend').locator('.rail-more');
  await menu(more, '设为短期 Worker');
  await row('frontend').locator('button.nav[title$="短期"]').waitFor();
  await menu(more, '回收 Worker');
  await button('已回收 Worker · 1').click();
  await menu(more, '恢复 Worker');
  await group('完善筛选交互 · Worker').getByText('frontend').waitFor();
  await menu(button('更多操作 · 完善筛选交互'), '归档会话');
  await group('未分组').getByText('frontend').waitFor();
  await button('归档', page.locator('.rail .label')).click();
  await menu(button('更多操作 · 完善筛选交互'), '恢复会话');
  await button('最近', page.locator('.rail .label')).click();
  await group('完善筛选交互 · Worker').getByText('frontend').waitFor();
  await menu(button('更多操作 · 开发数据看板'), '合并 Super 会话');
  await page.getByLabel('新 Super 会话名称').fill('数据看板与筛选');
  await button('合并为新会话').click();
  const history = page.locator('main .merged-history');
  await history.getByText('检查任务 11', { exact: true }).waitFor();
  assert.equal(await history.locator('strong').count(), 8);
  await button('更早的合并消息 ↑', history).click();
  await history.getByText('检查任务 0', { exact: true }).waitFor();
  await button('较新的合并消息 ↓', history).click();
  await history.getByText('检查任务 11', { exact: true }).waitFor();
  await page.reload();
  await history.getByText('检查任务 11', { exact: true }).waitFor();
  assert.equal(await group('数据看板与筛选 · Worker').locator('.worker-row').count(), 2);
  await checkHierarchy('数据看板与筛选');
  await page.locator('main .composer textarea').fill('只讨论，刚才两边分别进展如何？');
  await capture('merged');
  assert(!writes.includes('submit'));
  await button('发送', page.locator('main .composer')).click();
  const answer = page.locator('main').getByText('已接续两个会话。', { exact: true });
  await answer.waitFor();
  await page.reload();
  await answer.waitFor();
  await history.getByText('检查任务 11', { exact: true }).waitFor();
  assert.equal(packets.length, 1);
  assert.match(packets[0].messages[0].content, /Main in Super mode/);
  for (const i of [10, 11]) assert(JSON.stringify(packets[0]).includes('检查任务 ' + i));
  assert.equal(writes.filter((a) => a === 'submit').length, 1);
  await capture('continued');
  assert.equal(writes.filter((action) => action === 'mergeSessions').length, 1);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      browser: app ? 'Electron' : browser.version(),
      packaged: app && !!process.argv[3],
      checks: [
        'parent and Worker indentation',
        'collapse',
        'reload',
        'reorder',
        ...(!app ? ['touch hold', 'Alt+ArrowUp'] : []),
        'group',
        'source',
        'lifetime',
        'recycle',
        'archive',
        'restore',
        'merge',
        'pagination',
        'draft',
        'Super reply after merge and reload',
      ],
      externalModel: false,
    }),
  );
} catch (e) {
  console.error({ errors, writes });
  await capture('error');
  throw e;
} finally {
  provider.closeAllConnections();
  provider.close();
  await browser?.close();
  await web?.close();
  await closeDesktop(desktop);
  if (app && !daemon && client) await client.call('daemon.stop', {}).catch(() => {});
  client?.close();
  await daemon?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

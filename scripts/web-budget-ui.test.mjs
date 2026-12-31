// Isolated, empty project without a build environment. The model reports
// synthetic usage, while the composer, gateway, journal and reload are real.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { startDaemon } from '@omnioperator/product-daemon';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium } from 'playwright-core';
import { launchDocument } from '../services/web/dist/desktop.js';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'web-budget-')));
const path = join(base, 'project'),
  root = join(base, 'state');
const errors = [],
  received = [];

const model = createServer(async (req, res) => {
  let raw = '';
  req.setEncoding('utf8');
  for await (const c of req) raw += c;
  const message = JSON.parse(raw);
  assert(!req.headers.authorization);
  assert(req.url === '/v1/chat/completions');
  const current = received.length + 1;
  assert.match(message.messages[0].content, /Main in Super mode/);
  assert(message.messages.at(-1).content.includes('第 ' + current + ' 轮'));
  received.push(current);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const row of [
    {
      choices: [{ index: 0, delta: { content: '已完成第 ' + current + ' 轮讨论。' }, finish_reason: 'stop' }],
    },
    { choices: [], usage: { prompt_tokens: 24980, completion_tokens: 20, total_tokens: 25000 } },
  ])
    res.write('data: ' + JSON.stringify(row) + '\n\n');
  res.end('data: [DONE]\n\n');
});
let daemon, web, browser, page;
const capture = async (name) => {
  if (process.env.OMNI_WEB_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.OMNI_WEB_SCREENSHOTS, name + '.png') });
};
try {
  mkdirSync(path);
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  daemon = await startDaemon(root);
  web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web') });
  const { id: project, trust } = await web.register(path, true);
  const { generation } = await workbench({ project, trust, generation: 0, body: { action: 'open' } }, root);
  const call = (body) => workbench({ project, trust, generation, body }, root);
  await call({
    action: 'modelConfigure',
    provider: 'local',
    model: 'offline',
    name: 'Offline',
    port: model.address().port,
    revision: 0,
    key: randomUUID(),
  });
  const start = join(root, 'launch.html');
  const grant = web.prepareLaunch(project, () => rmSync(start, { force: true }));
  writeFileSync(start, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
  browser = await chromium.launch();
  page = await browser.newPage({
    viewport: { width: 1280, height: 830 },
    locale: 'zh-CN',
    colorScheme: 'light',
  });
  page.on('pageerror', (e) => errors.push(e));
  page.setDefaultTimeout(12000);

  let session;
  const submits = [];
  const builds = [];
  page.on('request', (r) => {
    if (!r.url().endsWith('/workbench/v1')) return;
    const b = r.postDataJSON().body;
    if (b.action === 'turnPreview' || b.action === 'configureBuild') builds.push(b.action);
    if (b.action === 'submit') submits.push({ family: b.family, session: b.session, mode: b.mode });
  });
  await page.goto(pathToFileURL(start).href, { waitUntil: 'commit' });
  const check = async (i) => {
    const data = await call({ action: 'modelScope' });
    assert.equal(data.model.tokens, 0);
    assert.equal(data.model.cost, 0);
    assert.equal(data.usage.tokens, 25000 * i);
    assert.equal(data.usage.requests, i);
    assert.equal(data.usage.reserved, 0);
    assert.equal(data.usage.unknown, 0);
    assert.equal(received.length, i);
    assert.equal(data.usage.cost, 25000 * i);
  };
  await check(0);
  const environment = await call({ action: 'readiness' });
  assert.equal(environment.state, 'absent');
  const completed = (i) =>
    page
      .locator('main .chat [data-turn]')
      .filter({ has: page.getByText('已完成第 ' + i + ' 轮讨论。', { exact: true }) })
      .locator('.response-actions')
      .waitFor();
  for (let i = 1; i <= 42; i++) {
    await page.locator('main .composer textarea').fill('请问第 ' + i + ' 轮可以继续讨论订单图表方案吗？');
    await page.locator('main .composer .send').click();
    // The text can arrive as an SSE delta before the charge is settled.
    await completed(i);
    if (!session) session = submits[0].session;
    assert(
      session && submits.every((s) => s.family === 'super' && s.mode === 'ask' && s.session === session),
    );
    assert.equal(submits.length, i);
    if ([1, 39, 40, 41, 42].includes(i)) await check(i);
    if (i === 40) {
      await page.reload();
      await completed(40);
      await check(40);
    }
  }
  await capture('budget-42');
  await page.locator('.profile-trigger').click();
  await page.getByRole('menuitem', { name: '预算中心' }).click();
  assert.equal(await page.getByLabel('Token 上限', { exact: true }).inputValue(), '0');
  assert.equal(await page.getByLabel('费用上限（美元）', { exact: true }).inputValue(), '0');
  assert.deepEqual(await page.locator('.budget-balances b').allTextContents(), ['不限', '不限']);
  assert.equal(await page.locator('.budget-balances progress').count(), 0);
  assert.match(await page.locator('.budget-balances').textContent(), /\$1\.05/);
  await capture('budget-million');
  await page.locator('.settings-nav').getByRole('button', { name: '用量与费用' }).click();
  await page
    .getByText(/1,050,000/)
    .first()
    .waitFor();
  await capture('usage-million');
  const dialog = page.locator('.settings-dialog');
  const usage = await dialog.locator('.settings-section').textContent();
  await page.setViewportSize({ width: 320, height: 720 });
  const overflowing = await dialog
    .locator('.settings-scroll, .metric, .settings-card')
    .evaluateAll((items) =>
      items.filter((item) => item.scrollWidth > item.clientWidth + 1).map((item) => item.className),
    );
  await capture('usage-compact');
  await page.setViewportSize({ width: 1280, height: 830 });
  await page.locator('.settings-nav').getByRole('button', { name: '当前项目' }).click();
  const scope = dialog.locator('.model-scope:not(.environment)');
  await scope.scrollIntoViewIfNeeded();
  await capture('project-budget-million');
  const summary = await scope.textContent();
  assert.match(summary, /\$1\.05/);
  assert.match(summary, /费用上限 不限/);
  assert.match(summary, /\$1 \/ 百万 Token/);
  assert.doesNotMatch(summary, /配置单位/);
  assert.equal(await scope.locator('progress').count(), 0);
  assert.match(usage, /1,050,000 · 不限/);
  assert.match(usage, /\$1\.05 · 不限/);
  for (const title of ['已结算 Token', '已预留 Token', '未确认 Token']) {
    assert(usage.includes(title) && summary.includes(title));
  }
  assert.deepEqual(overflowing, []);
  const budget = () => dialog.locator('.settings-nav').getByRole('button', { name: '预算中心' }).click();
  const save = async () => {
    await dialog.getByRole('button', { name: '保存预算', exact: true }).click();
    await dialog.getByText('已保存项目预算').waitFor();
  };
  await budget();
  await dialog.locator('input[name=tokens]').fill('1050001');
  await dialog.locator('input[name=cost]').fill('1.050001');
  await save();
  assert.deepEqual(await dialog.locator('.budget-balances b').allTextContents(), ['1', '$0.000001']);
  await dialog.getByRole('button', { name: '查看用量' }).click();
  assert.deepEqual(await dialog.locator('.usage-total b').allTextContents(), [
    '1,050,000 / 1,050,001',
    '$1.05 / $1.050001',
  ]);
  assert.deepEqual(
    await dialog.locator('.usage-total progress').evaluateAll((bars) => bars.map((b) => [b.value, b.max])),
    [
      [1050000, 1050001],
      [1050000, 1050001],
    ],
  );
  await capture('usage-limited');
  await budget();
  await dialog.getByRole('button', { name: '两项设为不限' }).click();
  await save();
  await check(42);
  await dialog.getByRole('button', { name: 'English' }).click();
  await dialog.getByRole('button', { name: 'View usage' }).click();
  assert.deepEqual(await dialog.locator('.usage-total b').allTextContents(), [
    '1,050,000 · unlimited',
    '$1.05 · unlimited',
  ]);
  assert.equal(await dialog.locator('.usage-total progress').count(), 0);
  await dialog.getByRole('button', { name: 'Current project' }).click();
  assert.match(
    await scope.textContent(),
    /Estimated cost \$1\.05 · Cost limit Unlimited · Rate \$1 per million tokens/,
  );
  assert.equal((await call({ action: 'readiness' })).state, environment.state);
  assert.deepEqual(builds, []);
  assert.deepEqual(errors, []);
  console.log(
    'Same Super session. 42 composer sends, 42 loopback replies, reload after 1M, no lost or duplicate requests.',
  );
} catch (error) {
  if (page) {
    console.log((await page.locator('body').textContent()).slice(-460), received.length, errors);
    await capture('budget-debug');
  }
  throw error;
} finally {
  await browser?.close();
  await web?.close();
  await daemon?.close();
  model.close();
  model.closeAllConnections();
  rmSync(base, { recursive: true, force: true });
}

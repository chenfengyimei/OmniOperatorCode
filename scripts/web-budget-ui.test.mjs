// Isolated, empty project without a build environment. The model reports
// synthetic usage, while the composer, gateway, journal and reload are real.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startDaemon } from '@omnioperator/product-daemon';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { openJournal } from '@omnioperator/product-store';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium } from 'playwright-core';
import { launchDocument } from '../services/web/dist/desktop.js';

const packaged = process.argv[2] === '--packaged';
const upgrade = process.argv[4] === '--upgrade';
if (packaged) assert(process.argv[3]);
const base = realpathSync(mkdtempSync(join(tmpdir(), packaged ? 'omni-app-budget-' : 'web-budget-')));
const path = join(base, packaged ? 'workspace' : 'project'),
  root = join(base, 'state');
const errors = [],
  received = [];

// The next message checks the actual run history of the same Super after
// crossing the old cap. Keep the tool requests separate from user sends.
const historyQuestion = '请问本会话前 42 轮讨论都完成了吗？只查历史状态。';
const historyAnswer = '已经核对，本会话前 42 轮讨论全部完成。';
const observed = new Set();
let session,
  readUsage,
  historyCalls = 0;
function historyReply(request) {
  historyCalls++;
  assert(historyCalls <= 45);
  assert(request.tools?.some((t) => t.function.name === 'get_super_records'));
  const invoke = (name, args) => ({
    tool_calls: [
      {
        index: 0,
        id: 'history-' + historyCalls,
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  });
  const last = request.messages.at(-1);
  if (historyCalls === 1) {
    assert.equal(last.role, 'user');
    return invoke('list_super_sessions', {});
  }
  assert.equal(last.role, 'tool');
  const page = JSON.parse(last.content);
  assert(!page.omitted && page.records?.length);
  if (historyCalls === 2) {
    assert.equal(page.records[0].session, session);
    assert.equal(page.total, 1);
    assert.equal(page.next, null);
  } else {
    assert.equal(page.total, 42);
    for (const row of page.records) {
      assert.equal(row.session, session);
      assert(!row.text && !row.answer);
      assert.equal(row.state, 'completed');
      assert.equal(row.mode, 'ask');
      assert(!observed.has(row.run) && row.run);
      observed.add(row.run);
    }
    if (page.next === null) {
      assert.equal(observed.size, 42);
      return { content: historyAnswer };
    }
    assert.equal(page.next, observed.size);
  }
  return invoke('get_super_records', { session, offset: observed.size });
}

const model = createServer(async (req, res) => {
  let raw = '';
  req.setEncoding('utf8');
  for await (const c of req) raw += c;
  const message = JSON.parse(raw);
  assert(!req.headers.authorization);
  assert(req.url === '/v1/chat/completions');
  // The history question occupies one user turn, regardless of page count.
  const current = received.length + (historyCalls ? 2 : 1);
  assert.match(message.messages[0].content, /Main in Super mode/);
  if (message.messages.findLast((m) => m.role === 'user')?.content.includes(historyQuestion)) {
    let delta;
    try {
      delta = historyReply(message);
    } catch (error) {
      errors.push(error);
      delta = { content: 'history fixture failed' };
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const frame of [
      { choices: [{ index: 0, delta, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] },
      { choices: [], usage: { prompt_tokens: 64, completion_tokens: 32, total_tokens: 96 } },
    ])
      res.write('data: ' + JSON.stringify(frame) + '\n\n');
    res.end('data: [DONE]\n\n');
    return;
  }
  assert(message.messages.at(-1).content.includes('第 ' + current + ' 轮'));
  received.push(current);
  const narrow = current > 43;
  if (narrow) {
    try {
      const usage = await readUsage();
      assert.equal(usage.reserved, 8192);
      assert.equal(usage.unknown, 0);
      assert.equal(message.max_tokens, 2048);
    } catch (error) {
      errors.push(error);
    }
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const row of [
    {
      choices: [{ index: 0, delta: { content: '已完成第 ' + current + ' 轮讨论。' }, finish_reason: 'stop' }],
    },
    {
      choices: [],
      usage: narrow
        ? { prompt_tokens: 64, completion_tokens: 32, total_tokens: 96 }
        : { prompt_tokens: 24980, completion_tokens: 20, total_tokens: 25000 },
    },
  ])
    res.write('data: ' + JSON.stringify(row) + '\n\n');
  res.end('data: [DONE]\n\n');
});
let daemon, web, browser, page, desktop;
const capture = async (name) => {
  if (process.env.OMNI_WEB_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.OMNI_WEB_SCREENSHOTS, name + '.png') });
};
try {
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  let project, trust;
  async function launch() {
    const { openModuleDesktop } = await import('./app-module-fixture.mjs');
    desktop = await openModuleDesktop(root, process.argv[3], path);
    ({ page, project, trust } = desktop);
    await page.setViewportSize({ width: 1280, height: 830 });
  }
  if (packaged) {
    mkdirSync(root, { mode: 0o700 });
    await launch();
  } else {
    mkdirSync(path);
    daemon = await startDaemon(root);
    web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web') });
    ({ id: project, trust } = await web.register(path, true));
  }
  const open = () => workbench({ project, trust, generation: 0, body: { action: 'open' } }, root);
  let { generation } = await open();
  const call = (body) => workbench({ project, trust, generation, body }, root);
  readUsage = async () => (await call({ action: 'modelScope' })).usage;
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
  if (packaged && upgrade) {
    // Reproduce only the old automatic projection, never a user budget write.
    await desktop.close();
    desktop = page = undefined;
    const original = project;
    const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
    try {
      const saved = db.need('settings', 'model');
      assert.equal(saved.tokens, 0);
      assert.equal(saved.cost, 0);
      db.atomic(() => db.put('settings', 'model', { ...saved, tokens: 1000000, cost: 1000000 }));
    } finally {
      db.close();
    }
    await launch();
    assert.equal(project, original);
    ({ generation } = await open());
  }
  if (!packaged) {
    const grant = web.prepareLaunch(project, () => rmSync(start, { force: true }));
    writeFileSync(start, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
    browser = await chromium.launch();
    page = await browser.newPage({
      viewport: { width: 1280, height: 830 },
      locale: 'zh-CN',
      colorScheme: 'light',
    });
  }
  page.on('pageerror', (e) => errors.push(e));
  page.setDefaultTimeout(12000);

  const submits = [];
  const builds = [];
  page.on('request', (r) => {
    if (!r.url().endsWith('/workbench/v1')) return;
    const b = r.postDataJSON().body;
    if (b.action === 'turnPreview' || b.action === 'configureBuild') builds.push(b.action);
    if (b.action === 'submit') submits.push({ family: b.family, session: b.session, mode: b.mode });
  });
  if (packaged) await page.reload();
  else await page.goto(pathToFileURL(start).href, { waitUntil: 'commit' });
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
    const question =
      i === 1
        ? '请讨论第 1 轮订单图表方案。'
        : i === 41
          ? '我们聊聊第 41 轮订单图表的配色策略。'
          : `请问第 ${i} 轮可以继续讨论订单图表方案吗？`;
    await page.locator('main .composer textarea').fill(question);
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
  const price = () => dialog.getByLabel('估算单价（美元 / 百万 Token）', { exact: true });
  assert.equal(await price().inputValue(), '1');
  await price().fill('2.5');
  await save();
  await check(42);
  assert.equal((await call({ action: 'modelScope' })).model.rate, 2500000);
  assert.deepEqual(await dialog.locator('.budget-balances b').allTextContents(), ['不限', '不限']);
  await price().fill('1');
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
  await dialog.getByRole('button', { name: '中文', exact: true }).click();
  await dialog.locator('[data-section="chat"]').click();
  const custom = dialog.getByLabel('自定义 Token 数');
  await custom.fill('8192');
  await custom.press('Enter');
  await dialog.getByRole('button', { name: '关闭设置' }).click();
  const posted = page.waitForRequest(
    (req) => req.url().endsWith('/workbench/v1') && req.postDataJSON()?.body?.action === 'submit',
  );
  await page.locator('main .composer textarea').fill(historyQuestion);
  await page.locator('main .composer .send').click();
  assert.equal((await posted).postDataJSON().body.binding.contextWindow, 8192);
  await page
    .locator('main .chat [data-turn]')
    .filter({ has: page.getByText(historyAnswer, { exact: true }) })
    .locator('.response-actions')
    .waitFor();
  assert.equal(submits.length, 43);
  assert.deepEqual(submits.at(-1), { family: 'super', session, mode: 'ask' });
  assert.equal(observed.size, 42);
  assert(historyCalls < 9, '42 short rows should need fewer calls than fixed six-row pages');
  const final = await call({ action: 'modelScope' });
  assert.equal(final.model.tokens, 0);
  assert.equal(final.model.cost, 0);
  assert.equal(final.usage.requests, 42 + historyCalls);
  assert.equal(final.usage.tokens, 1050000 + 96 * historyCalls);
  assert.equal(final.usage.cost, final.usage.tokens);
  assert.equal(final.usage.reserved, 0);
  assert.equal(final.usage.unknown, 0);
  await capture('budget-history');
  await page.reload();
  await page.getByText(historyAnswer, { exact: true }).first().waitFor();
  assert.deepEqual((await call({ action: 'modelScope' })).usage, final.usage);
  // Leave room for exactly one request. The previous fixed minimum denied
  // both of these messages before the first byte reached the local model.
  for (const [i, cap] of ['tokens', 'cost', 'none'].entries()) {
    const total = final.usage.tokens + 96 * i;
    await page.locator('.profile-trigger').click();
    await page.getByRole('menuitem', { name: '预算中心' }).click();
    await dialog.locator('input[name=tokens]').fill(cap === 'tokens' ? String(total + 8192) : '0');
    await dialog.locator('input[name=cost]').fill(cap === 'cost' ? ((total + 8192) / 1e6).toFixed(6) : '0');
    await save();
    await dialog.getByRole('button', { name: '关闭设置' }).click();
    const turn = 44 + i;
    await page.locator('main .composer textarea').fill('请问第 ' + turn + ' 轮可以继续讨论订单图表方案吗？');
    await page.locator('main .composer .send').click();
    await completed(turn);
    assert.equal(submits.length, turn);
    assert.deepEqual(submits.at(-1), { family: 'super', session, mode: 'ask' });
    assert.deepEqual(await readUsage(), {
      ...final.usage,
      requests: final.usage.requests + i + 1,
      tokens: total + 96,
      cost: total + 96,
    });
  }
  const restored = await call({ action: 'modelScope' });
  assert.equal(restored.model.tokens, 0);
  assert.equal(restored.model.cost, 0);
  await capture('budget-restored');
  assert.equal((await call({ action: 'readiness' })).state, environment.state);
  assert.deepEqual(builds, []);
  // Check routing without executing or approving an edit.
  const mixed = '先讨论架构再修改订单接口';
  const preview = page.waitForRequest((req) => {
    if (!req.url().endsWith('/workbench/v1')) return false;
    const body = req.postDataJSON()?.body;
    return body?.action === 'turnPreview' && body.text === mixed;
  });
  await page.locator('main .composer textarea').fill(mixed);
  assert.equal((await preview).postDataJSON().body.mode, 'build');
  assert.equal(submits.length, 46);
  assert.deepEqual(errors, []);
  console.log(
    packaged ? (upgrade ? 'Packaged upgrade.' : 'Packaged first run.') : 'Chromium.',
    'Same Super session. 42 composer sends, 42 loopback replies, reload after 1M, no lost or duplicate requests.',
    '43rd message read all 42 states in',
    historyCalls,
    'loopback requests at 8192. Total:',
    final.usage.tokens,
    'Turns 44–46 with exactly 8192 left in tokens, cost, then restored unlimited:',
    restored.usage.tokens,
  );
} catch (error) {
  if (page) {
    console.log((await page.locator('body').textContent()).slice(-460), received.length, errors);
    await capture('budget-debug');
  }
  throw error;
} finally {
  await browser?.close();
  await desktop?.close();
  await web?.close();
  await daemon?.close();
  model.close();
  model.closeAllConnections();
  rmSync(base, { recursive: true, force: true });
}

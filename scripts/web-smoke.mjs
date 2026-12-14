import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';

const kit = process.argv[2] ? realpathSync(process.argv[2]) : null;
const path = kit ? join(kit, 'lib', 'node_modules', '@omnioperator') : resolve('interfaces');
const pkg = async (n) =>
  import(kit ? pathToFileURL(join(path, n, 'dist', 'index.js')).href : '@omnioperator/' + n);
const assets = join(path, kit ? 'omnicode' : 'cli', 'dist', 'web');
delete process.env.OPENCODE_GO_API_KEY;
const { startDaemon } = await pkg('product-daemon'),
  { startWeb } = await pkg('web-gateway'),
  { connect } = await pkg('product-sdk');
const base = realpathSync(mkdtempSync(join(tmpdir(), 'omni-browser-')));
const root = join(base, 'state'),
  source = join(base, '示例工程');
mkdirSync(source);
writeFileSync(join(source, 'math.ts'), 'export function add(a:number,b:number){return a+b}\n');
let calls = 0;
const server = createServer((req, res) => {
  req.resume();
  assert.equal(req.url, '/v1/chat/completions');
  assert(!req.headers.authorization);
  calls++;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of [
    { choices: [{ index: 0, delta: { content: '已核对合成示例，' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: '两数相加。' }, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 30, completion_tokens: 12, total_tokens: 42 } },
  ])
    res.write('data: ' + JSON.stringify(event) + '\n\n');
  res.end('data: [DONE]\n\n');
});
const runtime = { chromium, firefox, webkit }[process.env.OMNI_WEB_BROWSER ?? 'chromium'];
assert(runtime, 'Choose chromium, firefox or webkit');
const executablePath = process.env.OMNI_WEB_EXECUTABLE;
const screenshots = process.env.OMNI_WEB_SCREENSHOTS;
if (screenshots) mkdirSync(screenshots, { recursive: true });
let browser, web, client, daemon, page;
const begin = performance.now();
const checks = [],
  errors = [];
try {
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const p = await client.projects.open({ path: source });
  await p.trust(true);
  await client.call('model.set', {
    project: p.id,
    key: 'model',
    provider: 'local',
    model: 'local',
    endpoint: 'http://127.0.0.1:' + server.address().port + '/v1',
    revision: 0,
    tokens: 50000,
    cost: 100000,
    rate: 1000000,
  });
  let code = '';
  web = await startWeb({
    root,
    assets,
    notice: (v) => {
      code = v;
    },
  });
  await web.register(source);
  assert(!executablePath || existsSync(executablePath), 'Browser unavailable');
  browser = await runtime.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    timeout: 16000,
  });
  const ctx = await browser.newContext({
    viewport: { width: 1360, height: 840 },
    locale: 'zh-CN',
    colorScheme: 'light',
    serviceWorkers: 'block',
  });
  await ctx.route('**/*', (r) =>
    new URL(r.request().url()).origin === web.origin ? r.continue() : r.abort(),
  );
  page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 120)));
  const shot = async (name) => {
    if (screenshots) await page.screenshot({ path: join(screenshots, name + '.png') });
  };
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click();
  const ready = async (mode) => {
    await page.goto(web.origin);
    await page
      .getByTestId('pairing')
      .filter({ hasText: /^\d{6}$/ })
      .waitFor();
    assert(code && code === (await page.getByTestId('pairing').textContent()));
    if (!checks.length) await shot('pair');
    web.allow(code, mode);
    await page.locator('.rail').waitFor();
  };
  await ready('work');
  checks.push('pair');
  await page.locator('.composer').waitFor();
  const readyMs = performance.now() - begin;
  await shot('start');
  await click('项目源码');
  await click('扫描');
  await page.getByText('math.ts', { exact: true }).click();
  await page.getByRole('button', { name: 'L1', exact: true }).click();
  assert.match(await page.locator('.chip').textContent(), /math.ts/);
  checks.push('index+quote');
  await click('规划');
  await page.locator('textarea').first().fill('请解释这个函数应如何测试');
  await click('发送');
  await page.getByText('已核对合成示例，两数相加。', { exact: true }).waitFor();
  assert.equal(calls, 1);
  const sessions = await p.conversations.list();
  assert.equal(sessions.length, 1);
  assert.match(
    (await client.call('conversations.get', { project: p.id, session: sessions[0].id })).history[0].input,
    /math.ts/,
  );
  await page.locator('.timeline').first().waitFor();
  checks.push('plan+SSE+IPC');
  await click('Inspector');
  await click('任务');
  await shot('thread');
  await click('Close');
  await click('OWA 工作台');
  await page.getByText('OWA 执行视图').waitFor();
  await click('ARCS 协作');
  await click('查询');
  await page.locator('.arcs .split article .record').waitFor();
  await click('登记主体');
  await page.locator('input[name=id]').fill('foundation');
  await click('核对变更');
  await click('确认变更');
  await page.getByRole('dialog').getByRole('button', { name: '确认变更', exact: true }).click();
  await page.locator('.arcs aside').getByText('foundation', { exact: true }).waitFor();
  await click('关系图');
  await page.locator('input[name=subject]').fill('foundation');
  await click('查询');
  await page.locator('.chain').getByText('foundation', { exact: true }).waitFor();
  checks.push('OWA+ARCS');
  await click('Chat');
  await click('Theme');
  for (const width of [1280, 960, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 744 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (width === 390) await shot('mobile');
  }
  await page.setViewportSize({ width: 1360, height: 840 });
  checks.push('layout');
  assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie]), [
    0,
    0,
    '',
  ]);
  await ready('read');
  await page.getByText('当前页面未授予会话操作权限').waitFor();
  assert.equal(await page.locator('textarea').count(), 0);
  web.revoke();
  await page.getByText('连接已锁定').waitFor();
  checks.push('read-only+revoke');
  assert.equal(calls, 1);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      checks,
      platform: process.platform + '-' + process.arch,
      browser: browser.version(),
      readyMs: Math.round(readyMs),
      calls,
      packaged: !!kit,
      live: false,
    }),
  );
} catch (e) {
  if (page && screenshots) await page.screenshot({ path: join(screenshots, 'failure.png') }).catch(() => {});
  console.error(
    'Browser checks before failure',
    checks,
    errors.map((e) => e.split(':')[0]),
  );
  throw e;
} finally {
  await browser?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  server.closeAllConnections();
  server.close();
  rmSync(base, { recursive: true, force: true });
}

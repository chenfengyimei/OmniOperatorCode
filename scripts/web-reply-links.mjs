// One Super turn on the shipped page, with a temporary project, synthetic
// execution receipts and a loopback model and website. No external requests.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { fixtureEngine, syntheticExecutor } from './web-main-fixture.mjs';

const file = 'index.html';
const original = '<html><body><h1>山间印社</h1></body></html>';
const content = `<!doctype html><html lang="zh"><head><meta charset="UTF-8"><title>山间印社</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f7f4eb;color:#14352e;font:14px/1.6 system-ui,sans-serif}
header,footer{display:flex;justify-content:space-between;align-items:center;margin:0 6%;padding:24px 0}
header{border-bottom:1px solid #b6beb5}header strong{letter-spacing:3px}nav{font-size:12px}
main{padding:7% 6%}h1{font:600 clamp(34px,5vw,70px)/1.3 Georgia,serif;margin:12px 0 16px;letter-spacing:-.03em}
p{margin:0 0 32px;color:#435b50}small{font-size:11px;letter-spacing:.19em}
section{background:#d4e6dc;height:clamp(210px,35vw,340px);position:relative;overflow:hidden}
i{position:absolute;top:12%;left:62%;width:100px;height:100px;border-radius:50%;background:#f8996e}
div{position:absolute;inset:0;background:#73988b;clip-path:polygon(0 70%,28% 22%,55% 65%,82% 29%,100% 46%,100% 100%,0 100%)}
div+div{background:#164c43;clip-path:polygon(0 80%,34% 56%,65% 87%,100% 43%,100% 100%,0 100%)}
footer{border-top:1px solid #b6beb5}
</style></head><body><header><strong>山间印社</strong><nav>作品　　关于　　联系</nav></header>
<main><small>FIELD NOTES　/　01</small><h1>在山里，慢慢读。</h1><p>用纸张与油墨，记录山野的四季。</p>
<section><i></i><div></div><div></div></section></main><footer>春日手记<small>VOL. 01</small></footer></body></html>`;
const note = '调整了首页的导航、标题和山景封面。';
const prompt = (url) =>
  '修改 index.html，给山间印社设计一个简洁的首页。附上预览图和作品链接 ' +
  url +
  ' 和 ' +
  new URL('/cover.png', url).href;

if (process.send && process.env.OMNI_REPLY_TEST) {
  assert.equal(process.cwd(), process.argv[2]);
  assert.match(process.cwd(), /web-reply-[^/\\]+[/\\]profile$/);
  const edit = { text: prompt(process.env.OMNI_REPLY_TEST), file, original, content, note };
  syntheticExecutor({ ...edit, edits: [edit], attempt: () => '' });
} else {
  for (const key of [
    'OPENCODE_GO_API_KEY',
    'OMNICODE_HOME',
    'OMNI_CONTAINER_FIXTURE',
    'OMNI_GIT_PROFILE',
    'OMNI_PRODUCT_ACCOUNT',
  ])
    delete process.env[key];
  const { startDaemon } = await import('@omnioperator/product-daemon');
  const { workbench } = await import('@omnioperator/product-sdk/workbench-v1');
  const { startWeb } = await import('@omnioperator/web-gateway');
  const { launchDocument } = await import('../services/web/dist/desktop.js');
  const { chromium } = await import('playwright-core');
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'web-reply-')));
  const root = join(base, 'profile'),
    path = join(base, '山间印社'),
    guest = join(base, 'guest');
  const shots = process.env.OMNI_WEB_SCREENSHOTS;
  let browser,
    daemon,
    web,
    page,
    site,
    url,
    calls = 0;
  const errors = [],
    visits = [],
    operations = [];
  const connections = Promise.withResolvers();
  const capture = async (name) => {
    if (!shots || !page) return;
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, name + '.png') });
  };
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      assert(!req.headers.referer);
      if (req.url === '/journal' || req.url === '/cover.png') {
        visits.push(req.url);
        const picture = req.url === '/cover.png';
        res.writeHead(200, { 'Content-Type': picture ? 'image/png' : 'text/html; charset=utf-8' });
        return res.end(picture ? readFileSync(join(path, 'desktop.png')) : content);
      }
      res.writeHead(404);
      return res.end();
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    assert.equal(req.url, '/v1/chat/completions');
    assert(!req.headers.authorization && raw.includes(note) && raw.includes(url));
    assert.match(JSON.parse(raw).messages[0].content, /reporting a verified isolated candidate/);
    assert.equal(++calls, 1);
    const summary = [
      '## 山间印社首页已更新',
      '以**纸白和松绿**为主色，把刊物封面放在首屏，读者打开首页就能看到最新一期作品。',
      '### 页面改动',
      '- **顶部导航**　保留作品、关于和联系三个入口。\n- **封面布局**　大标题下方加入山景插画，窄屏下按页面宽度缩放。',
      '### 预览与链接',
      '- [打开作品页](' +
        url +
        ')\n- ![桌面截图](desktop.png)　![手机截图](./mobile.jpg)　[封面图](cover.webp)\n- ![在线图片](' +
        site +
        '/cover.png)',
    ].join('\n\n');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const frame of [
      { choices: [{ index: 0, delta: { content: summary }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 32, completion_tokens: 96, total_tokens: 128 } },
    ])
      res.write('data: ' + JSON.stringify(frame) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    site = 'http://127.0.0.1:' + server.address().port;
    url = site + '/journal';
    for (const dir of [guest, path]) mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(path, file), original);
    browser = await chromium.launch();
    const render = await browser.newPage({ viewport: { width: 1100, height: 860 } });
    await render.setContent(content);
    await render.screenshot({ path: join(path, 'desktop.png') });
    const cover = await render.locator('section').screenshot();
    const encoded = await render.evaluate(async (value) => {
      const canvas = document.createElement('canvas');
      const image = await createImageBitmap(
        new Blob([Uint8Array.from(atob(value), (c) => c.charCodeAt(0))], { type: 'image/png' }),
      );
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext('2d').drawImage(image, 0, 0);
      return canvas.toDataURL('image/webp').split(',')[1];
    }, cover.toString('base64'));
    writeFileSync(join(path, 'cover.webp'), Buffer.from(encoded, 'base64'));
    await render.setViewportSize({ width: 390, height: 740 });
    await render.screenshot({ path: join(path, 'mobile.jpg'), type: 'jpeg' });
    await render.close();
    const fork = cp.fork;
    mock.method(cp, 'fork', (entry, args, options) => {
      assert.equal(options.cwd, root);
      assert.equal(JSON.parse(args[1]).path, path);
      return fork(entry, args, {
        ...options,
        execArgv: ['--experimental-test-module-mocks', '--import', import.meta.url],
        env: { ...options.env, OMNI_REPLY_TEST: url },
      });
    });
    syncBuiltinESMExports();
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
    const start = join(root, 'launch.html');
    const grant = web.prepareLaunch(project, () => rmSync(start, { force: true }));
    writeFileSync(start, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
    page = await browser.newPage({ viewport: { width: 1360, height: 948 }, locale: 'zh-CN' });
    page.setDefaultTimeout(9000);
    page.on('pageerror', (e) => errors.push(e.message));
    const loading = page.waitForRequest(
      (r) => r.url().endsWith('/workbench/v1') && r.postDataJSON().body.action === 'modelConnections',
    );
    await page.context().route('http**://**/*', async (route) => {
      const r = route.request();
      if (![site, web.origin].includes(new URL(r.url()).origin)) {
        errors.push('external request');
        return route.abort();
      }
      if (r.url().endsWith('/workbench/v1')) {
        const action = r.postDataJSON().body.action;
        operations.push(action);
        if (action === 'modelConnections') await connections.promise;
      }
      return route.continue();
    });
    await page.goto(pathToFileURL(start).href, { waitUntil: 'commit' });
    const editor = page.locator('main .composer textarea');
    await editor.waitFor();
    const theme = page.getByRole('button', { name: 'Theme' });
    if ((await page.locator('html').getAttribute('data-theme')) !== 'dark') await theme.click();
    // A user can press Enter as soon as the default model name is visible,
    // before the matching connection directory and preview have returned.
    await loading;
    const send = page.locator('main .composer .send');
    await editor.fill('修改 index.html，等我补充');
    await send.click();
    assert.equal(await send.getAttribute('aria-busy'), 'true');
    await editor.fill(prompt(url));
    await page.locator('main .composer .send[aria-busy="false"]').waitFor();
    await editor.press('Enter');
    await editor.press('Enter');
    assert.equal(await send.getAttribute('aria-busy'), 'true');
    assert(!operations.includes('create') && !operations.includes('submit'));
    connections.resolve();
    await page.getByRole('button', { name: '允许并保存', exact: true }).click();
    const turn = page.locator('main .turn');
    await turn.locator('.reply-page').waitFor();
    await turn.getByRole('heading', { name: '山间印社首页已更新' }).waitFor();
    assert.equal(await turn.locator('.text h3').count(), 1);
    assert.equal(await turn.locator('.text h4').count(), 2);
    assert.equal(readFileSync(join(path, file), 'utf8'), content);
    assert.equal(await turn.locator('img,iframe,canvas').count(), 0);
    assert(!operations.includes('replyFile'));
    assert.deepEqual(visits, []);
    await page.mouse.move(10, 10);
    await capture('reply-dark');
    const link = (text) => turn.locator('.reply-link').filter({ hasText: text });
    for (const [name, format, width] of [
      ['桌面截图', 'desktop.png', 1100],
      ['手机截图', 'mobile.jpg', 390],
      ['封面图', 'cover.webp', 968],
    ]) {
      await link(name).click();
      const dialog = page.getByRole('dialog', { name: format });
      const canvas = dialog.locator('canvas');
      await canvas.waitFor();
      assert.equal(await canvas.evaluate((el) => el.width), width);
      assert.equal(await canvas.evaluate((el) => el.getContext('2d').getImageData(0, 0, 1, 1).data[3]), 255);
      if (width === 1100) await capture('reply-image');
      await canvas.click();
      assert.equal(await dialog.locator('.reply-image').getAttribute('aria-pressed'), 'true');
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
    }
    assert.deepEqual(visits, []);
    for (const [label, target] of [
      ['打开作品页', '/journal'],
      ['在线图片', '/cover.png'],
    ]) {
      const [popup] = await Promise.all([page.context().waitForEvent('page'), link(label).click()]);
      await popup.waitForURL(site + target);
      assert.equal(await popup.evaluate(() => window.opener), null);
      await popup.locator(target === '/journal' ? 'h1' : 'img').waitFor();
      await popup.close();
    }
    assert.deepEqual(visits, ['/journal', '/cover.png']);
    await turn.locator('.reply-page').click();
    await page
      .frameLocator('iframe[title="静态网页预览"]')
      .getByRole('heading', { name: '在山里，慢慢读。' })
      .waitFor();
    await capture('reply-preview');
    await page.locator('#inspector').getByTitle('收起侧栏', { exact: true }).click();
    await theme.click();
    await page.locator('html[data-theme=light]').waitFor();
    await capture('reply-light');
    await page.setViewportSize({ width: 390, height: 920 });
    assert(await turn.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await capture('reply-narrow');
    await page.reload();
    await link('桌面截图').waitFor();
    assert.equal(await turn.locator('a.reply-link').count(), 2);
    assert.equal(operations.filter((a) => a === 'create').length, 1);
    assert.equal(operations.filter((a) => a === 'submit').length, 1);
    assert.equal(calls, 1);
    assert.deepEqual(errors, []);
    console.log({ build: web.build, calls, visits, images: 3 });
  } catch (e) {
    await capture('reply-error');
    console.error(
      await page
        ?.locator('main')
        .textContent()
        .catch(() => ''),
      errors,
      operations.slice(-15),
    );
    throw e;
  } finally {
    connections.resolve();
    await browser?.close();
    await web?.close();
    await daemon?.close();
    server.close();
    mock.restoreAll();
    syncBuiltinESMExports();
    rmSync(base, { recursive: true, force: true });
  }
}

import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { trialBuild } from './web-trial-build.mjs';

const args = process.argv.slice(2);
const faults = args.includes('--faults');
const moz = args.includes('--moz-firefox');
const patterns = args.includes('--patterns');
const release = args.find((arg) => !['--faults', '--moz-firefox', '--patterns'].includes(arg));
const kit = release ? realpathSync(release) : null;
const path = kit ? join(kit, 'lib', 'node_modules', '@omnioperator') : resolve('interfaces');
const pkg = async (n) =>
  import(kit ? pathToFileURL(join(path, n, 'dist', 'index.js')).href : '@omnioperator/' + n);
const assets = join(path, kit ? 'omnicode' : 'cli', 'dist', 'web');
const { manifest, archived } = trialBuild(assets, kit);
delete process.env.OPENCODE_GO_API_KEY;
const { startDaemon } = await pkg('product-daemon'),
  { startWeb } = await pkg('web-gateway'),
  { connect } = await pkg('product-sdk');
const base = realpathSync(mkdtempSync(join(tmpdir(), 'omni-browser-')));
const root = join(base, 'state'),
  source = join(base, '示例工程');
mkdirSync(source);
writeFileSync(join(source, 'math.ts'), 'export function add(a:number,b:number){return a+b}\n');
if (faults) {
  mkdirSync(join(source, 'src', 'math'), { recursive: true });
  writeFileSync(join(source, 'src', 'math', 'sum.ts'), 'export const sum = 2 + 3;\n');
  writeFileSync(
    join(source, 'long.ts'),
    Array.from({ length: 225 }, (_, n) => 'export const mark' + (n + 1) + ' = 7;').join('\r\n'),
  );
  writeFileSync(join(source, 'bad.bin'), Buffer.from([0xff, 0x00, 0xfd]));
}
let calls = 0;
const held = Promise.withResolvers();
const server = createServer(async (req, res) => {
  assert.equal(req.url, '/v1/chat/completions');
  assert(!req.headers.authorization);
  let message = '';
  for await (const chunk of req) message += chunk;
  const body = JSON.parse(message);
  assert(!body.tools?.length);
  if (!archived) assert.match(body.messages[0].content, /Chat mode/);
  const n = ++calls;
  if (faults && n === 3) await held.promise;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of [
    {
      choices: [
        {
          index: 0,
          delta: {
            content:
              faults && n === 2
                ? '## 校验结果\n- **内容**与 `inline`\n- 安全呈现\n\n```ts\nconst n = 1;\n```\nMARKDOWN-PROBE ![icon](https://synthetic.invalid/space) <img src=https://synthetic.invalid/space> 仅批准本次 '
                : '已核对合成示例，',
          },
          finish_reason: null,
        },
      ],
    },
    { choices: [{ index: 0, delta: { content: '两数相加。' }, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 30, completion_tokens: 12, total_tokens: 42 } },
  ])
    res.write('data: ' + JSON.stringify(event) + '\n\n');
  res.end('data: [DONE]\n\n');
});
const runtime = { chromium, firefox, webkit }[process.env.OMNI_WEB_BROWSER ?? 'chromium'];
assert(runtime, 'Choose chromium, firefox or webkit');
const executablePath = process.env.OMNI_WEB_EXECUTABLE;
if (moz) assert(runtime === firefox && executablePath, 'Select the verified Firefox executable');
const screenshots = process.env.OMNI_WEB_SCREENSHOTS;
if (screenshots) mkdirSync(screenshots, { recursive: true });
let browser, web, client, daemon, page, bidi;
const begin = performance.now();
const checks = [],
  errors = [];
let receipts;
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
  if (moz && faults) bidi = (await import('./web-bidi-faults.mjs')).bidiFaults(web.origin);
  const responseFor = (action) => (r) =>
    r.request().method() === 'POST' &&
    r.url() === web.origin + '/workbench/v1' &&
    (bidi ? bidi.matches(r, action) : r.request().postDataJSON()?.body?.action === action);
  assert(!executablePath || existsSync(executablePath), 'Browser unavailable');
  browser = await runtime.launch({
    ...(moz && { channel: 'moz-firefox', args: ['--no-remote'] }),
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
    if (!archived) {
      await page.locator('.wb-tabs').waitFor();
      assert.match(page.url(), /\/board\/new$/);
      assert.equal(await page.locator('.rail .links .nav').count(), 1);
      if (mode !== 'work') await click('新建会话');
    }
  };
  await ready('work');
  checks.push('pair');
  if (!archived) await page.locator('.wb-hero').waitFor();
  else await page.locator('.composer').waitFor();
  const readyMs = performance.now() - begin;
  await shot('start');
  if (!archived && !moz) {
    const original = page.url();
    const endpoint = web.origin + '/workbench/v1';
    const failOverview = (route) => {
      const { request, body } = route.request().postDataJSON();
      if (body.action !== 'overview') return route.fallback();
      return route.fulfill({ status: 400, json: { ok: false, request, error: 'INVALID' } });
    };
    await page.route(endpoint, failOverview);
    await click('Refresh');
    await page.getByText(/工作台未同步/).waitFor();
    assert.equal(page.url(), original);
    assert.equal(await page.locator('.rail .links .nav').count(), 1);
    assert.equal(await page.getByRole('button', { name: /兼容界面|Classic view/i }).count(), 0);
    await page.unroute(endpoint, failOverview);
    await click('刷新数据');
    await page.locator('.wb-hero').waitFor();
    assert.equal(page.url(), original);
    checks.push('overview-retry-in-place');
    const conflicts = [];
    const staleOverview = (route) => {
      const { request, body } = route.request().postDataJSON();
      if (body.action !== 'overview' || body.scope || body.session) return route.fallback();
      conflicts.push(body.watermark);
      return route.fulfill({
        status: 409,
        json: { ok: false, request, error: 'CONFLICT', accepted: 'no' },
      });
    };
    await page.route(endpoint, staleOverview);
    await click('Refresh');
    await page.getByText(/工作台未同步/).waitFor();
    assert.deepEqual(conflicts, [conflicts[0], conflicts[0]]);
    await page.unroute(endpoint, staleOverview);
    await click('刷新数据');
    await page.locator('.wb-hero').waitFor();
    assert.equal(page.url(), original);
    checks.push('overview-persistent-conflict-ends-after-one-retry');
    const unsupported = await ctx.newPage();
    try {
      unsupported.setDefaultTimeout(5000);
      await unsupported.route(web.origin + '/info', async (route) => {
        const response = await route.fetch();
        const meta = await response.json();
        await route.fulfill({ response, json: { ...meta, versions: ['1.7.0'] } });
      });
      await unsupported.goto(web.origin);
      await unsupported.getByText(/版本已变更/).waitFor();
      assert.equal(await unsupported.locator('.shell, [data-testid=pairing]').count(), 0);
      checks.push('unsupported-host-stops-before-pairing');
    } finally {
      await unsupported.close();
    }
  }
  if (archived) await click('项目源码');
  else await page.getByRole('button', { name: /^浏览项目源码/ }).click();
  await click('扫描');
  if (faults) {
    for (const dir of ['src', 'math']) await page.getByText(dir, { exact: true }).click();
    await page.getByTitle('src/math/sum.ts', { exact: true }).click();
    await page
      .locator('.code')
      .getByText(/export const sum/)
      .waitFor();
    checks.push('file-tree');
    await page.getByTitle('bad.bin', { exact: true }).click();
    await page.getByText(/编码异常/).waitFor();
    await page.getByTitle('long.ts', { exact: true }).click();
    await page.locator('.code #line-1').waitFor();
    const first = page.url();
    assert(!first.includes('long.ts') && /\/at\/[a-f0-9-]+$/.test(first));
    await page.getByLabel('起始行').fill('193');
    await page.getByLabel('结束行').fill('225');
    assert(await page.getByRole('button', { name: '引用选段', exact: true }).isDisabled());
    await page.getByLabel('结束行').fill('224');
    await click('引用选段');
    await page.locator('.chip').filter({ hasText: 'L193–224' }).click();
    await page.goBack();
    await page.locator('.code #line-1').waitFor();
    assert.equal(page.url(), first);
    await page.getByLabel('起始行').fill('215');
    await click('跳转');
    await page.locator('.code #line-215.highlight').waitFor();
    assert(!page.url().includes('long.ts') && !page.url().includes('mark215') && page.url() !== first);
    await page.goBack();
    await page.locator('.code #line-1').waitFor();
    await page.goForward();
    await page.locator('.code #line-215.highlight').waitFor();
    await click('重新扫描');
    await page.getByText(/源码定位已失效/).waitFor();
    assert.equal(await page.locator('.code').count(), 0);
    assert.equal(calls, 0);
    checks.push('binary-refused+32-lines+opaque-location+back-forward+rescan');
  }
  await page.getByText('math.ts', { exact: true }).click();
  await page.getByRole('button', { name: 'L1', exact: true }).click();
  assert.match(await page.locator('.chip').textContent(), /math.ts/);
  checks.push('index+quote');
  if (!archived) {
    await page.locator('.composer .seg').getByRole('button', { name: 'Super', exact: true }).click();
    await page.locator('.build-preflight').filter({ hasText: '项目尚未准备好' }).waitFor();
    await page.locator('.composer textarea').fill('未配置隔离环境时保留输入');
    assert(await page.locator('.composer .send').isDisabled());
    assert.equal(calls, 0);
    checks.push('manual-isolation-absent');
  }
  const chatMode = page.locator('.composer .seg').getByRole('button', { name: /^(?:Chat|规划)$/ });
  await chatMode.click();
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
  if (!archived) await page.locator('.turn .history-trigger:enabled').first().click();
  await page.locator('.timeline').first().waitFor();
  checks.push('chat+SSE+IPC');
  if (!archived) {
    await click('工作台');
    await page.locator('.wb-hero h1').filter({ hasText: '请解释这个函数应如何测试' }).waitFor();
    await page.locator('.wb-hero .wb-state').filter({ hasText: '已回复' }).waitFor();
    await page.locator('.wb-tabs').getByText('活动流', { exact: true }).click();
    await page
      .locator('.wb-event')
      .filter({ hasText: '处理请求' })
      .getByRole('button', { name: '来源会话' })
      .first()
      .click();
    await page.getByText('已核对合成示例，两数相加。', { exact: true }).waitFor();
    await click('打开设置');
    await click('当前项目');
    await page.locator('.connection-summary').waitFor();
    assert.equal(await page.getByRole('button', { name: /兼容界面|Classic view/i }).count(), 0);
    await click('核查与恢复');
    await page.getByText('介入、交接与验收事实', { exact: true }).click();
    await page.getByText('近期没有交接或验收记录。', { exact: true }).waitFor();
    await page.locator('.rail .sessions button[data-session="' + sessions[0].id + '"]').click();
    await page.getByText('已核对合成示例，两数相加。', { exact: true }).waitFor();
    checks.push('overview+chat-activity+source+recovery');
  }
  await click('Inspector');
  if (archived) await click('任务');
  else {
    await page.locator('#inspector').getByText('任务进度', { exact: true }).first().click();
    await page.locator('#inspector .progress-panel').waitFor();
  }
  await shot('thread');
  await click('Close');
  if (archived) {
    await click('OWA 工作台');
    await page.getByText('OWA 执行视图').waitFor();
    await click('ARCS 协作');
  } else {
    await click('工作台');
    await page.locator('.wb-tabs').getByText('任务进度', { exact: true }).click();
    await page.locator('main .progress-panel').waitFor();
    await click('协作');
    await click('高级协作设置');
  }
  await click('查询');
  await page.locator('.arcs .split article .record').waitFor();
  await click('登记主体');
  if (patterns) {
    const id = page.locator('input[name=id]');
    const accepted = [];
    for (const value of ['a-b.c_0', 'A'.repeat(96), '-leading', 'a/b', 'A'.repeat(97), 'a b', 'a中']) {
      await id.fill(value);
      assert.equal(await id.inputValue(), value);
      accepted.push(await id.evaluate((input) => !input.validity.patternMismatch));
    }
    assert.deepEqual(accepted, [true, true, false, false, false, false, false], 'Native ID validation');
    checks.push('identifier-pattern');
  }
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
  if (!archived) {
    await click('依赖同步');
    await click('确认消息');
    await page.getByLabel('使用之前的回执').check();
    const imported = page.getByPlaceholder('从回执粘贴');
    const paste = (ref) =>
      imported.evaluate((input, value) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', value);
        input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
      }, ref);
    await paste('not a receipt');
    await page.getByText('请核对回执中的消息引用。').waitFor();
    const old = randomUUID();
    await paste(old);
    await page.getByText(/无法从旧登记读取主题/).waitFor();
    assert.equal(await page.locator('.arcs input[type=hidden][name=id]').inputValue(), old);
    assert.equal(await page.locator('.arcs input[type=text]').inputValue(), '');
    await click('核对变更');
    await click('确认变更');
    await page
      .getByRole('dialog')
      .getByText(/确认收到消息不会验收任务/)
      .waitFor();
    assert(!(await page.locator('body').textContent()).includes(old));
    await page.keyboard.press('Escape');
    checks.push('previous-receipt-hidden+no-ack');
  }
  if (archived) await click('Chat');
  else {
    await page.locator('.rail .sessions button[data-session="' + sessions[0].id + '"]').click();
    await page.locator('.composer[data-draft-ready=true]').waitFor();
    await page.locator('.composer .permission-trigger:disabled').waitFor();
    await page.locator('.composer .model-picker-trigger:disabled').waitFor();
  }
  await click('Theme');
  for (const width of [1280, 960, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 744 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (!archived) {
      assert(
        await page.locator('.composer-actions').evaluate((bar) => {
          const controls = [...bar.querySelectorAll('button')].map((b) => b.getBoundingClientRect());
          const bounds = bar.getBoundingClientRect();
          return controls.every(
            (r, i) =>
              r.left >= bounds.left - 4 &&
              r.right <= bounds.right + 4 &&
              controls
                .slice(0, i)
                .every(
                  (a) => r.left >= a.right || r.right <= a.left || r.top >= a.bottom || r.bottom <= a.top,
                ),
          );
        }),
        'Overlapping composer controls at ' + width,
      );
    }
    if (width === 390) await shot('mobile');
  }
  await page.setViewportSize({ width: 1360, height: 840 });
  checks.push('layout');
  if (faults) {
    // A second tab must obtain its own page key and be paired independently.
    const other = await ctx.newPage();
    other.setDefaultTimeout(9000);
    try {
      await other.goto(web.origin);
      const digits = other.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
      await digits.waitFor();
      assert.equal(await digits.textContent(), code);
      web.allow(code, 'chat');
      const title = '请解释这个函数应如何测试';
      await other.locator('.rail').getByText(title, { exact: true }).click();
      const draft = (tab) => tab.locator('.composer textarea');
      const save = (tab) => tab.getByRole('button', { name: '保存草稿', exact: true });
      const persist = async (tab) => {
        const response = tab.waitForResponse(responseFor('save'));
        await save(tab).click();
        return (await response).json();
      };
      await other.locator('.composer button:enabled').filter({ hasText: '保存草稿' }).waitFor();
      await draft(page).fill('本地待办');
      await draft(page).dispatchEvent('compositionstart');
      await draft(page).press('Enter');
      await draft(page).dispatchEvent('compositionend');
      assert.equal((await draft(page).inputValue()).trim(), '本地待办');
      await draft(page).fill('本地待办');
      await draft(other).fill('另一端的草稿');
      assert.equal((await persist(other)).ok, true);
      assert.equal((await persist(page)).error, 'CONFLICT');
      await page.locator('.draft-conflict pre').filter({ hasText: '另一端的草稿' }).waitFor();
      assert.equal(await draft(page).inputValue(), '本地待办');
      await click('保留本地编辑');
      await click('新建会话');
      await page.keyboard.press('Control+k');
      const search = page.getByRole('dialog');
      await search.getByRole('button', { name: '对话正文' }).click();
      await search.locator('input').fill('两数相加');
      await search.locator('.find-results').getByText(title, { exact: true }).click();
      await page.locator('.composer button:enabled').filter({ hasText: '保存草稿' }).waitFor();
      assert.equal(await draft(page).inputValue(), '本地待办');
      assert.equal((await persist(page)).ok, true);
      await draft(other).fill('并发修改');
      assert.equal((await persist(other)).error, 'CONFLICT');
      await other.getByRole('button', { name: '使用已保存的草稿', exact: true }).click();
      assert.equal(await draft(other).inputValue(), '本地待办');
      assert.equal(calls, 1);
      checks.push('IME+two-client-drafts+history-search');
    } finally {
      await other.close();
    }
  }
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
  if (faults) {
    await ready('work');
    if (!archived) await click('新建会话');
    await page.locator('.composer').waitFor();
    let tries = 0,
      droppedKey,
      external = 0;
    let creates = 0,
      originalCreate,
      createLookups = 0,
      refuse = false,
      refused = 0;
    const receipt = Promise.withResolvers();
    // Both transports cut the same commands at the same host boundary.
    function plan(body) {
      if (body.action === 'lookup' && body.intent === originalCreate) createLookups++;
      if (body.action === 'create') {
        creates++;
        if (refuse && creates === 2) return;
        if (creates > 1) {
          errors.push('unexpected create');
          return 'refuse';
        }
        originalCreate = body.key;
        return 'unknown';
      }
      if (body.action === 'submit') {
        if (droppedKey && body.key === droppedKey) {
          errors.push('duplicate submit');
          return 'refuse';
        }
        if (refuse) {
          refused++;
          return 'refuse';
        }
        tries++;
        if (tries === 1) {
          droppedKey = body.key;
          return (reply) => receipt.resolve(reply);
        }
      }
    }
    bidi?.arm(plan);
    await ctx.route('**/*', async (r) => {
      const req = r.request();
      if (new URL(req.url()).origin !== web.origin) {
        external++;
        return r.abort();
      }
      if (bidi || req.method() !== 'POST') return r.continue();
      const { body, request } = req.postDataJSON();
      const cut = plan(body);
      if (!cut) return r.continue();
      if (cut === 'refuse')
        return r.fulfill({
          status: 409,
          json: { ok: false, request, error: 'UNAVAILABLE', accepted: 'no' },
        });
      try {
        const rr = await r.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 9000 });
        try {
          const reply = await rr.json();
          if (cut === 'unknown') {
            assert.equal(reply.ok, true);
            return await r.fulfill({
              status: 409,
              json: { ok: false, request, error: 'BUDGET', accepted: 'unknown' },
            });
          }
          cut(reply);
        } finally {
          await rr.dispose();
        }
      } catch {
        if (cut === 'unknown') errors.push('creation probe failed');
        else receipt.reject(Error('Submit probe failed'));
      }
      return r.abort('connectionreset');
    });
    const composer = page.locator('.composer textarea');
    const prompt = '解释本地加法测试 WF18';
    await composer.fill(prompt);
    await chatMode.click();
    const [creation] = await Promise.all([page.waitForResponse(responseFor('create')), click('发送')]);
    assert.equal(creation.status(), 409);
    assert.equal((await creation.json()).accepted, 'unknown');
    await page.waitForFunction(() =>
      document.querySelector('.composer .draft-conflict button, .composer .send:enabled'),
    );
    assert(
      await page.getByRole('button', { name: '按原请求核查' }).isVisible(),
      'Unknown creation must remain pending',
    );
    assert.equal(tries, 0);
    assert.equal(await composer.inputValue(), prompt);
    assert(await page.getByRole('button', { name: /^(?:讨论方案|拆解需求)$/ }).isDisabled());
    await page.locator('.rail').getByText('请解释这个函数应如何测试', { exact: true }).click();
    await page.locator('.composer button:enabled').filter({ hasText: '保存草稿' }).waitFor();
    await click('新建会话');
    await page.getByRole('button', { name: '按原请求核查' }).waitFor();
    assert(await composer.isDisabled());
    assert.equal(await composer.inputValue(), prompt);
    const [found] = await Promise.all([page.waitForResponse(responseFor('lookup')), click('按原请求核查')]);
    const made = (await found.json()).result.intent;
    assert(made.key === originalCreate && made.action === 'create' && made.state === 'accepted');
    const sessionsAfterCreate = await p.conversations.list();
    assert.equal(sessionsAfterCreate.length, 2);
    assert(sessionsAfterCreate.some((s) => s.id === made.reference && s.title === prompt));
    await page.locator('.composer .send:enabled').waitFor();
    assert.equal(await composer.inputValue(), prompt);
    assert.equal(creates, 1);
    assert.equal(tries, 0);
    assert.equal(createLookups, 1);
    const automaticSubmits = tries;
    assert.equal(calls, 1);
    assert.equal(await chatMode.getAttribute('aria-pressed'), 'true');
    if (await page.getByRole('button', { name: 'Dismiss' }).isVisible()) await click('Dismiss');
    const [fetched, lost] = await Promise.all([
      receipt.promise,
      bidi
        ? bidi.waitForLoss()
        : page.waitForEvent(
            'requestfailed',
            (req) =>
              req.method() === 'POST' &&
              req.url() === web.origin + '/workbench/v1' &&
              req.postDataJSON()?.body?.key === droppedKey &&
              !!droppedKey,
          ),
      click('发送'),
    ]);
    if (bidi) assert(lost === droppedKey);
    assert(fetched?.ok);
    // Observe the loss on the page before navigating away, especially on WebKit.
    // The local gateway can close before Firefox sees any reply bytes.
    // Allow the page's own 18 s fetch deadline to report this loss.
    const startLoss = performance.now();
    await page
      .getByRole('alert')
      .filter({ hasText: '结果需要核查' })
      .waitFor({ timeout: bidi ? 22000 : 9000 });
    const lossMs = Math.round(performance.now() - startLoss);
    assert(await page.getByRole('button', { name: '发送', exact: true }).isDisabled());
    await click('按原请求核查');
    await page.getByText('MARKDOWN-PROBE', { exact: false }).first().waitFor();
    assert.equal(tries, 1);
    assert.equal(creates, 1);
    receipts = { creates, createLookups, submits: tries, automaticSubmits, ...(bidi && { lossMs }) };
    const previous = fetched.result.id;
    assert.equal(typeof previous, 'string');

    for (let cycle = 0; cycle < 2; cycle++) {
      await ready('work');
      if (!archived) await page.locator('.wb-navigation').waitFor();
      await click('核查与恢复');
      const original = page.locator('button[data-intent="' + droppedKey + '"]');
      await original.first().waitFor();
      const response = page.waitForResponse(responseFor('lookup'));
      await original.first().click();
      const lookup = await (await response).json();
      assert.equal(lookup.result.intent.key, droppedKey);
      assert.equal(lookup.result.intent.state, 'accepted');
      assert.equal(lookup.result.intent.reference, previous);
      assert.equal(tries, 1);
    }
    if (archived) await click('Chat');
    await page
      .getByRole('button', { name: /解释本地加法测试/ })
      .first()
      .click();
    await page.getByText('MARKDOWN-PROBE', { exact: false }).first().waitFor();
    await page.getByRole('heading', { name: '校验结果', exact: true }).waitFor();
    assert.equal(await page.locator('.turn li strong').textContent(), '内容');
    assert.equal(await page.locator('.turn li code').textContent(), 'inline');
    assert.equal(await page.locator('.turn pre code').textContent(), 'const n = 1;');
    assert.equal(await page.locator('iframe,form[action],img[src],.turn a:not(.reply-link)').count(), 0);
    if (!archived) {
      const image = page.locator('.turn a.reply-link');
      assert.equal(await image.count(), 1);
      assert.equal(await image.getAttribute('href'), 'https://synthetic.invalid/space');
    }
    assert.equal(external, 0);
    assert.equal(calls, 2);
    const sessions = await p.conversations.list();
    assert.equal(sessions.length, 2);
    const session = sessions.find((s) => s.title.includes('WF18'));
    assert(session);
    assert.equal(
      (await client.call('conversations.get', { project: p.id, session: session.id })).history.length,
      1,
    );
    assert.deepEqual(errors, []);
    checks.push('lost-reply+two-lookups', 'inert-markup');
    // Hold the head at a deterministic local SSE boundary. A paused/cancelled
    // follower must neither start a model call nor block another conversation.
    const send = page.getByRole('button', { name: '发送', exact: true });
    const submit = async (title, double = false) => {
      await page.locator('.composer textarea').fill(title);
      await page.locator('.composer .send:enabled').waitFor();
      if (double)
        await send.evaluate((el) => {
          el.click();
          el.click();
        });
      else await send.click();
      const turn = page
        .locator('.turn')
        .filter({ has: page.locator('.question').filter({ hasText: title }) });
      await turn.waitFor();
      return turn;
    };
    const head = await submit('Queue-A', true);
    await head.getByText('运行中', { exact: true }).waitFor();
    const next = await submit('Queue-B');
    await next.getByText('排队中', { exact: true }).waitFor();
    await next.getByRole('button', { name: '暂停', exact: true }).click();
    await next.getByRole('button', { name: '继续', exact: true }).click();
    await next.getByText('排队中', { exact: true }).waitFor();
    await next.getByRole('button', { name: '取消运行' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '取消运行', exact: true }).click();
    await next.getByText('已取消', { exact: true }).waitFor();
    assert.equal(calls, 3);
    const rows = async () => client.call('runs.list', { project: p.id, session: session.id });
    assert.deepEqual(
      (await rows()).map((r) => r.state),
      ['completed', 'running', 'cancelled'],
    );
    await page.locator('.rail').getByText('请解释这个函数应如何测试', { exact: true }).click();
    await page.locator('.composer button:enabled').filter({ hasText: '保存草稿' }).waitFor();
    assert.equal(await page.locator('.composer textarea').inputValue(), '本地待办');
    const independent = await submit('Independent-C');
    await (archived
      ? independent.getByText('已完成', { exact: true })
      : independent.locator('.response-actions')
    ).waitFor();
    assert.equal(calls, 4);
    assert.equal((await rows())[1].state, 'running');
    held.resolve();
    await page.locator('.rail').getByText(session.title, { exact: true }).click();
    await (archived
      ? head.getByText('已完成', { exact: true })
      : head.locator('.response-actions')
    ).waitFor();
    assert.deepEqual(
      (await rows()).map((r) => r.state),
      ['completed', 'completed', 'cancelled'],
    );
    assert.equal(tries, 4);
    assert.equal(calls, 4);
    assert.equal(external, 0);
    checks.push('double-submit+pause-resume-cancel+parallel-session');
    // The session is already durable, but the gateway did not dispatch
    // its first message. Keep that draft in the new session without a retry.
    refuse = true;
    await click('新建会话');
    await chatMode.click();
    await composer.fill('WF17 unsent draft');
    await click('发送');
    await page.getByRole('alert').filter({ hasText: '连接暂不可用' }).waitFor();
    await page.locator('.composer .send:enabled').waitFor();
    await page.locator('.rail').getByText('WF17 unsent draft', { exact: true }).waitFor();
    assert.equal(await composer.inputValue(), 'WF17 unsent draft');
    assert.equal(await page.getByRole('button', { name: '按原请求核查' }).count(), 0);
    assert.equal(creates, 2);
    assert.equal(refused, 1);
    const last = (await p.conversations.list()).filter((s) => s.title === 'WF17 unsent draft');
    assert.equal(last.length, 1);
    assert(new URL(page.url()).hash.endsWith('/c/' + last[0].id));
    assert.equal((await client.call('runs.list', { project: p.id, session: last[0].id })).length, 0);
    assert.equal(calls, 4);
    receipts.firstMessageRefused = refused;
    receipts.draftKept = true;
    await (await client.projects.open({ path: source })).trust(false);
    await page.getByText('连接已锁定').waitFor();
    assert.equal(await page.getByText('MARKDOWN-PROBE', { exact: false }).count(), 0);

    assert.equal(new URL(page.url()).hash, '');
    checks.push('trust-revocation');
  }
  assert.deepEqual(errors, []);
  for (const repeat of bidi?.repeats ?? [])
    assert.deepEqual(repeat, { samePacket: true, accepted: 'unknown', error: 'DENIED' });
  console.log(
    JSON.stringify({
      checks,
      platform: process.platform + '-' + process.arch,
      browser: browser.version(),
      ...(moz && { channel: 'moz-firefox' }),
      ...(bidi && { faultsAt: 'temporary gateway', transportRepeats: bidi.repeats }),
      build: manifest.build,
      readyMs: Math.round(readyMs),
      calls,
      packaged: !!kit,
      live: false,
      receipts,
    }),
  );
} catch (e) {
  if (bidi)
    console.error(
      'BiDi observation',
      JSON.stringify({
        transportRepeats: bidi.repeats,
        calls,
        originalCheck: await page
          ?.getByRole('button', { name: '按原请求核查', exact: true })
          .isVisible()
          .catch(() => false),
        canSend: await page
          ?.locator('.composer .send:enabled')
          .isVisible()
          .catch(() => false),
      }),
    );
  if (page && screenshots) await page.screenshot({ path: join(screenshots, 'failure.png') }).catch(() => {});
  console.error(
    'Browser checks before failure',
    checks,
    errors.map((e) => e.split(':')[0]),
  );
  throw e;
} finally {
  held.resolve();
  await browser?.close();
  bidi?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  server.closeAllConnections();
  server.close();
  rmSync(base, { recursive: true, force: true });
}

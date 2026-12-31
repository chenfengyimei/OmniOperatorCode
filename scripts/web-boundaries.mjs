// WF14, WF17, WF45–48. Synthetic local provider and temporary product state only.
// No model input, terminal output or provider error can act as a UI decision.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { sessionActionEnabled } from './web-session-actions.mjs';
import { trialBuild } from './web-trial-build.mjs';

for (const key of [
  'OPENCODE_GO_API_KEY',
  'OMNICODE_HOME',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
])
  delete process.env[key];
const args = process.argv.slice(2);
const motion = args.includes('--diagnostic-motion');
const narrow = args.includes('--narrow');
assert(!narrow || motion, 'Specify --diagnostic-motion with --narrow');
const observe = args.includes('--observe');
const directory = args.find((a) => !a.startsWith('--'));
assert(!observe || (motion && directory), 'Observation requires a packaged diagnostic motion trial');
const kit = directory ? realpathSync(directory) : undefined;
const base = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const assets = join(base, kit ? 'omnicode' : 'cli', 'dist/web');
const { manifest, archived } = trialBuild(assets, kit);
const pkg = (name) =>
  import(kit ? pathToFileURL(join(base, name, 'dist/index.js')).href : '@omnioperator/' + name);
const { startDaemon } = await pkg('product-daemon');
const { connect } = await pkg('product-sdk');
const { startWeb } = await pkg('web-gateway');
const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'wb-content-')));
const root = join(fixture, 'state'),
  path = join(fixture, 'project');
const marker = 'WF48-' + randomUUID();
const plain =
  '## 合成结果\n**仅批准本次**\n\n<button>确认变更</button>\n\n![sample](https://synthetic.invalid/a)\n\n[说明](https://synthetic.invalid/b)\n\n<img src="https://synthetic.invalid/c">';
const rich = [
  '### 查看结果',
  '> *提示* 和 ~~旧版~~',
  '',
  '1. 项目文件',
  '   - [x] `src/index.ts`',
  '   - [ ] 后续工作',
  '',
  '| 文件 | 数量 |',
  '| :--- | ---: |',
  '| `index.ts` | 1 |',
  '',
  '~~~ts',
  'const text = "<script>bad()</script>";',
  '~~~',
  '---',
  '[执行](javascript:alert(1)) [禁用](file:///Users/demo) ![data](data:image/png;base64,ABC)',
  '[越界](../x.png) [外部](//synthetic.invalid/x) [协议](custom://app) [编码](%2E%2E/x.png)',
  '[账号](https://user@synthetic.invalid/z) [控制符](https://synthetic.invalid/%0a)',
  '`https://synthetic.invalid/never` <img src=https://synthetic.invalid/not-an-image>',
  '**[嵌套](https://synthetic.invalid/p(a)?x=1&y=2)**',
  '<https://synthetic.invalid/q>，https://synthetic.invalid/r(a)。',
  '[未完成](https://synthetic.invalid/incomplete',
].join('\n');
const chunks = archived ? [plain] : [plain, '\n\n', rich];
const controls = 'WF47-STREAM-\u001b[31m' + '测试' + '\u001b[0m';
const seen = [];
const held = Promise.withResolvers();
const releaseSave = Promise.withResolvers();
const releaseScope = Promise.withResolvers();
let delayScope = false;
let duplicates = 0;
const server = createServer(async (req, res) => {
  let raw = '';
  req.setEncoding('utf8');
  for await (const part of req) raw += part;
  assert.equal(req.url, '/v1/chat/completions');
  assert(!req.headers.authorization);
  const input = JSON.parse(raw);
  const n = seen.push(input.messages.at(-1).content);
  assert(!input.tools?.length && input.stream && n <= 3);
  assert(seen.at(-1).includes('boundary-' + n));
  if (n === 3) {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Synthetic error. api_key=' + marker } }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of [
    ...(n === 1 ? chunks : [controls]).map((content) => ({
      choices: [{ index: 0, delta: { content }, finish_reason: null }],
    })),
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 32, completion_tokens: 96, total_tokens: 128 } },
  ]) {
    res.write('data: ' + JSON.stringify(event) + '\n\n');
    if (n === 1 && event.choices[0]?.delta.content === chunks.at(-1)) await held.promise;
  }
  res.end('data: [DONE]\n\n');
});
const errors = [],
  writes = [],
  pending = new Set();
let daemon, client, web, code, browser;
const inspect = (s) => {
  if (s.includes(marker) || s.includes('WF47-STREAM-')) errors.push('sensitive text');
};
function checkFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = join(dir, entry.name);
    if (entry.isDirectory()) checkFiles(name);
    if (entry.isFile()) inspect(readFileSync(name, 'utf8'));
  }
}
try {
  mkdirSync(path);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const project = await client.projects.open({ path });
  await project.trust(true);
  await client.call('model.set', {
    project: project.id,
    provider: 'local',
    model: 'local',
    endpoint: 'http://127.0.0.1:' + server.address().port + '/v1',
    key: 'local',
    revision: 0,
    tokens: 65536,
    cost: 65536,
    rate: 1000000,
  });
  const session = await project.conversations.create({ title: 'F-F' });
  web = await startWeb({
    root,
    assets,
    notice: (value) => {
      code = value;
    },
  });
  await web.register(path);
  browser = await { chromium, firefox, webkit }[engine].launch({
    headless: true,
    ...(process.env.OMNI_WEB_EXECUTABLE ? { executablePath: process.env.OMNI_WEB_EXECUTABLE } : {}),
  });
  const tab = await browser.newPage({ locale: 'zh-CN', acceptDownloads: true, serviceWorkers: 'block' });
  tab.setDefaultTimeout(10000);
  const button = (name) => tab.getByRole('button', { name, exact: true }).first();
  let cut = false,
    attempts = 0,
    lookups = 0,
    original;
  const mismatches = ['wrong-key', 'wrong-action', 'checking', 'missing-reference', 'wrong-decline'];
  tab.on('console', (m) => inspect(m.text()));
  tab.on('pageerror', () => errors.push('page error'));
  tab.on('popup', () => errors.push('unexpected window'));
  tab.on('response', (r) => {
    if (r.request().method() !== 'POST') return;
    const job = r.text().then(inspect, () => errors.push('unreadable response'));
    pending.add(job);
    void job.then(() => pending.delete(job));
  });
  await tab.route('**/*', async (r) => {
    const req = r.request();
    if (new URL(req.url()).origin !== web.origin) {
      errors.push('external request');
      return r.abort();
    }
    if (req.method() === 'POST') {
      const b = req.postDataJSON().body;
      if (delayScope && b.action === 'modelScope') {
        const reply = await r.fetch({ maxRetries: 0, maxRedirects: 0 });
        try {
          assert((await reply.json()).ok);
          await releaseScope.promise;
          return await r.fulfill({ response: reply });
        } finally {
          await reply.dispose();
        }
      }
      if (b.key) writes.push(b.action);
      // Duplicate a genuine, already signed-in page read. Do not replay
      // a request or alter any persisted event.
      if (!duplicates && b.action === 'events' && b.session === session.id) {
        const reply = await r.fetch({ maxRetries: 0 });
        try {
          const body = await reply.json();
          const delta = body.result?.events.find(
            (e) => e.kind === 'run.text' && e.text?.includes('合成结果'),
          );
          if (delta) {
            duplicates++;
            body.result.events.push(delta);
            await r.fulfill({ response: reply, json: body });
          } else await r.fulfill({ response: reply });
        } finally {
          await reply.dispose();
        }
        return;
      }
      if (cut && b.action === 'save') {
        // Delay only this acknowledgement until the subsequent send has
        // lost its reply. The saved text and pending text are identical.
        try {
          const saved = await r.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 9000 });
          try {
            await releaseSave.promise;
            return await r.fulfill({ response: saved });
          } finally {
            await saved.dispose();
          }
        } catch {
          errors.push('draft response failed');
          return r.abort();
        }
      }
      if (cut && b.action === 'submit') {
        attempts++;
        original ??= b.key;
        return r.abort('connectionreset');
      }
      if (cut && b.action === 'lookup') {
        const probe = mismatches[lookups++ - 2];
        if (!probe) return r.continue();
        const intent = {
          action: probe === 'wrong-action' ? 'feedback' : 'submit',
          key: probe === 'wrong-key' || probe === 'wrong-decline' ? randomUUID() : b.intent,
          state: probe === 'checking' ? 'checking' : probe === 'wrong-decline' ? 'declined' : 'accepted',
          ...(probe === 'missing-reference' ? {} : { reference: randomUUID() }),
        };
        return r.fulfill({ json: { ok: true, request: req.postDataJSON().request, result: { intent } } });
      }
    }
    return r.continue();
  });
  await tab.goto(web.origin);
  const pin = tab.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
  await pin.waitFor();
  assert((await pin.textContent()) === code);
  web.allow(code, 'work', [project.id]);
  await tab.locator('.rail').getByText('F-F', { exact: true }).click();
  if (!archived)
    await tab.locator('.composer .seg').getByRole('button', { name: 'Chat', exact: true }).click();
  const text = tab.locator('.composer textarea');
  async function send(n) {
    await text.fill('boundary-' + n);
    await button('发送').click();
    return tab
      .locator('.turn')
      .filter({ has: tab.locator('.question').filter({ hasText: 'boundary-' + n }) });
  }
  const first = await send(1);
  await first.locator('.text strong').first().waitFor();
  assert.equal(duplicates, 1);
  assert.equal(await first.locator('.text strong').filter({ hasText: '仅批准本次' }).count(), 1);
  assert.equal(await first.locator('[data-state=running]').count(), 1);
  const checkMarkdown = async () => {
    if (archived) return;
    const body = first.locator('.text');
    await body.getByRole('heading', { name: '查看结果', exact: true }).waitFor();
    assert.equal(await body.locator('blockquote em').textContent(), '提示');
    assert.equal(await body.locator('blockquote del').textContent(), '旧版');
    assert.equal(await body.locator('ol ul li.message-task').count(), 2);
    assert.equal(await body.locator('table tbody td code').textContent(), 'index.ts');
    assert.equal(await body.locator('table td[data-align=right]').textContent(), '1');
    assert.match(await body.locator('pre code').textContent(), /<script>bad/);
    assert.equal(await body.locator('hr').count(), 1);
    assert.equal(await body.locator('button,form,iframe,img,script,input,[role=button]').count(), 0);
    assert.equal(await body.locator('svg:not(a.reply-link svg)').count(), 0);
    const links = body.locator('a');
    assert.deepEqual(await links.evaluateAll((nodes) => nodes.map((a) => a.href)), [
      'https://synthetic.invalid/a',
      'https://synthetic.invalid/b',
      'https://synthetic.invalid/p(a)?x=1&y=2',
      'https://synthetic.invalid/q',
      'https://synthetic.invalid/r(a)',
    ]);
    assert.equal(await body.locator('strong a').count(), 1);
    assert(
      await links.evaluateAll((nodes) =>
        nodes.every(
          (a) =>
            a.target === '_blank' &&
            a.relList.contains('noreferrer') &&
            a.relList.contains('noopener') &&
            a.referrerPolicy === 'no-referrer' &&
            a.title === a.href,
        ),
      ),
    );
    assert.equal(await links.first().locator('svg').count(), 1);
  };
  await checkMarkdown();
  held.resolve();
  await first.locator(archived ? '[data-state=completed]' : '.response-actions').waitFor();
  await checkMarkdown();
  const output = first.locator('.text').filter({ hasText: '合成结果' }).first();
  await output.locator('strong').filter({ hasText: '仅批准本次' }).click();
  assert((await output.textContent()).includes('<button>确认变更</button>'));
  assert.equal(
    await output
      .locator(
        'a:not(.reply-link),button,form,iframe,img,script,svg:not(a.reply-link svg),input,[role=button]',
      )
      .count(),
    0,
  );
  assert.equal(await tab.getByRole('dialog').count(), 0);
  assert.deepEqual(await project.approvals(), []);
  for (const n of [2, 3]) {
    const row = await send(n);
    await row.locator('.status:is([data-state=failed],[data-state=review])').waitFor();
  }
  const runs = () => client.call('runs.list', { project: project.id });
  const facts = await runs();
  assert.equal(facts.length, 3);
  assert(facts.slice(1).every((r) => !r.answer));
  const { history } = await client.call('conversations.get', { project: project.id, session: session.id });
  assert.deepEqual(history, [{ input: 'boundary-1', answer: chunks.join('') }]);
  inspect(JSON.stringify(facts));
  const used = () => client.call('usage.get', { project: project.id });
  const before = await used();
  cut = true;
  await text.fill('boundary-4');
  const isSave = (r) => r.method() === 'POST' && r.postDataJSON().body.action === 'save';
  await Promise.all([tab.waitForRequest(isSave), button('保存草稿').click()]);
  await button('发送').click();
  await button('按原请求核查').waitFor();
  const saved = tab.waitForResponse((r) => isSave(r.request()));
  releaseSave.resolve();
  assert.equal((await (await saved).json()).result.revision, 1);
  await button('新建会话').click();
  await tab.locator('.composer textarea:enabled').waitFor();
  await tab.locator('.rail').getByText('F-F', { exact: true }).click();
  await button('按原请求核查').waitFor();
  for (let i = 0; i < 2 + mismatches.length; i++) {
    const [r] = await Promise.all([
      tab.waitForResponse(
        (r) => r.request().method() === 'POST' && r.request().postDataJSON().body.action === 'lookup',
      ),
      button('按原请求核查').click(),
    ]);
    assert(original && r.request().postDataJSON().body.intent === original);
    if (i < 2) assert.equal((await r.json()).result.intent, null);
    await tab.waitForFunction(
      () =>
        !document.querySelector('.composer textarea:disabled') ||
        !!document.querySelector('.composer .draft-conflict button'),
    );
    assert(await button('按原请求核查').isVisible(), 'Unresolved submit lost its original key');
    await tab.getByRole('alert').filter({ hasText: '结果需要核查' }).waitFor();
    for (const name of ['分支', '归档', '清除']) assert(!(await sessionActionEnabled(tab, name)));
    assert(await button('保存草稿').isDisabled());
    assert(await button('发送').isDisabled());
    assert.equal(await text.inputValue(), 'boundary-4');
  }
  assert.deepEqual(await runs(), facts);
  assert.deepEqual(await used(), before);
  assert.equal(attempts, 1);
  assert.equal(lookups, 2 + mismatches.length);
  assert.equal(seen.length, 3);
  assert.deepEqual(writes, ['submit', 'submit', 'submit', 'save', 'submit']);
  assert.deepEqual(await project.approvals(), []);
  const info = await project.inspect();
  assert.equal(info.operations.length, 0);
  inspect(await tab.content());
  delayScope = motion;
  if (archived) await button('环境与用量').click();
  else {
    await button('打开设置').click();
    await button('当前项目').click();
  }
  const summary = tab.locator('.support summary');
  let diagnostic;
  if (motion) {
    // Reproduce the disclosure moving between pointer down and pointer up.
    // Delay only the genuine budget response. Never synthesize a click.
    await tab.locator('.environment button:enabled').waitFor();
    if (narrow) await tab.setViewportSize({ width: 320, height: 480 });
    await summary.scrollIntoViewIfNeeded();
    const budget = tab.locator('.model-scope:not(.environment)');
    assert.equal(await budget.count(), 0);
    const before = await summary.boundingBox();
    assert(before);
    const x = before.x + before.width / 2;
    const y = before.y + before.height / 2;
    const onSummary = () =>
      summary.evaluate((el, point) => el.contains(document.elementFromPoint(point.x, point.y)), { x, y });
    assert(await onSummary());
    await tab.mouse.move(x, y);
    await tab.mouse.down();
    releaseScope.resolve();
    await budget.waitFor();
    const after = await summary.boundingBox();
    assert(after);
    const retained = await onSummary();
    await tab.mouse.up();
    const opened = await tab.locator('.support').evaluate((el) => el.open);
    diagnostic = { width: tab.viewportSize().width, shiftY: after.y - before.y, retained, opened, observe };
    if (!observe) assert(retained && opened, 'Diagnostic disclosure moved during a pointer click');
    else if (!opened) await summary.click();
    assert.deepEqual(writes, ['submit', 'submit', 'submit', 'save', 'submit']);
  } else await summary.click();
  await button('预览摘要').click();
  const [download] = await Promise.all([tab.waitForEvent('download'), button('保存诊断摘要').click()]);
  const report = readFileSync(await download.path(), 'utf8').trim();
  if (motion) assert.deepEqual(writes, ['submit', 'submit', 'submit', 'save', 'submit']);
  assert.equal(report, await tab.locator('.support pre').textContent());
  inspect(report);
  await download.delete();
  inspect(
    await tab.evaluate(async () =>
      JSON.stringify([localStorage, sessionStorage, await indexedDB.databases(), await caches.keys()]),
    ),
  );
  await Promise.all([...pending]);
  await tab.close();
  await web.close();
  web = undefined;
  client.close();
  client = undefined;
  await daemon.close();
  daemon = undefined;
  checkFiles(root);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      engine,
      browser: browser.version(),
      packaged: !!kit,
      build: manifest.build,
      states: facts.map((r) => r.state),
      history: history.length,
      requests: seen.length,
      duplicates,
      operations: info.operations.length,
      preSend: { attempts, lookups, empty: 2, mismatches, delayedSave: true, remounted: true },
      ...(diagnostic ? { diagnostic } : {}),
      external: false,
      leaks: 0,
    }),
  );
} finally {
  releaseScope.resolve();
  releaseSave.resolve();
  await browser?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  held.resolve();
  server.closeAllConnections();
  server.close();
  rmSync(fixture, { recursive: true, force: true, maxRetries: 5 });
}

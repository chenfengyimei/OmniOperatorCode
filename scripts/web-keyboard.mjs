// N175/N193–195/N209. Only keyboard events drive the paired page. The
// trusted side prepares the test project, grants access and checks outcomes.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { keyboardSteps } from './web-key-driver.mjs';

for (const name of [
  'OPENCODE_GO_API_KEY',
  'OMNI_GIT_PROFILE',
  'OMNI_CONTAINER_FIXTURE',
  'OMNICODE_HOME',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[name];
const args = process.argv.slice(2);
const follow = args.includes('--stream-focus');
const moz = args.includes('--moz-firefox');
const observe = args.includes('--observe');
const directory = args.find((a) => !a.startsWith('--'));
assert(!observe || (follow && directory), 'Observation requires a packaged stream focus trial');
const kit = directory && realpathSync(directory);
const base = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (name, file = 'index') =>
  import(
    kit
      ? pathToFileURL(join(base, name, 'dist', file + '.js')).href
      : '@omnioperator/' + name + (file === 'index' ? '' : '/' + file)
  );
const { startDaemon } = await pkg('product-daemon');
const { connect } = await pkg('product-sdk');
const { workbench } = await pkg('product-sdk', 'workbench-v1');
const { startWeb } = await pkg('web-gateway');
const assets = join(base, kit ? 'omnicode' : 'cli', 'dist/web');
const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
if (moz)
  assert(engine === 'firefox' && process.env.OMNI_WEB_EXECUTABLE, 'Select the verified Firefox executable');
const browser = await { chromium, firefox, webkit }[engine].launch({
  ...(moz && { channel: 'moz-firefox', args: ['--no-remote'] }),
  headless: true,
  executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
});
const results = [];
try {
  const sizes = follow
    ? [
        [320, 480],
        [320, 760],
        [1400, 810],
      ]
    : [
        [320, 480],
        [1400, 810],
      ];
  for (const [width, height] of sizes)
    for (const en of [false, true]) results.push(await journey(width, height, en));
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      engine,
      browser: browser.version(),
      ...(moz && { channel: 'moz-firefox', keysFrom: 'recent', packaged: !!kit }),
      build: JSON.parse(readFileSync(join(assets, 'manifest.json'))).build,
      ...(follow ? { observe, packaged: !!kit } : {}),
      results,
      externalModel: false,
    }),
  );
} finally {
  await browser.close();
}

async function journey(width, height, en) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oc-keys-')));
  const root = join(dir, 'state'),
    path = join(dir, 'demo');
  const received = [],
    writes = [],
    keys = [],
    errors = [],
    steps = [];
  const answer = 'Selected line received.';
  const release = Promise.withResolvers();
  const suffix = '\n' + 'More of the same answer.\n'.repeat(44);
  const selected = 'export const subtotal = 42;';
  const hidden = 'PRIVATE_UNSELECTED_LINE';
  const model = createServer(async (req, res) => {
    assert.equal(req.url, '/v1/chat/completions');
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    received.push(raw);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const data of [
      { choices: [{ index: 0, delta: { content: answer }, finish_reason: null }] },
      ...(follow ? [{ choices: [{ index: 0, delta: { content: suffix }, finish_reason: null }] }] : []),
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } },
    ]) {
      res.write('data: ' + JSON.stringify(data) + '\n\n');
      if (follow && data.choices[0]?.delta.content === answer) await release.promise;
    }
    res.end('data: [DONE]\n\n');
  });
  let daemon, client, web, context, code;
  try {
    mkdirSync(join(path, 'src'), { recursive: true });
    writeFileSync(join(path, 'src/math.ts'), '// ' + hidden + '\n' + selected + '\n');
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    daemon = await startDaemon(root);
    client = await connect({ root, start: false });
    const p = await client.projects.open({ path });
    const project = p.id;
    await p.trust(true);
    await client.call('model.set', {
      project,
      provider: 'local',
      endpoint: 'http://127.0.0.1:' + model.address().port + '/v1',
      model: 'local',
      key: 'local',
      revision: 0,
      tokens: 100000,
      cost: 100000,
      rate: 1000000,
    });
    web = await startWeb({
      root,
      assets,
      notice: (v) => {
        code = v;
      },
    });
    await web.register(path);
    context = await browser.newContext({
      viewport: { width, height },
      locale: 'zh-CN',
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    });
    await context.route('**/*', (r) => {
      if (new URL(r.request().url()).origin === web.origin) return r.continue();
      errors.push('external');
      return r.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5500);
    page.on('pageerror', (e) => errors.push(e.name));
    // Firefox BiDi does not expose request bodies. For this fresh project,
    // enumerate the entire intent journal and check every key independently.
    const trust = (await p.status()).revision;
    const read = (body, generation) => workbench({ project, trust, generation, body }, root);
    const { generation } = await read({ action: 'open' }, 0);
    async function readWrites() {
      if (!moz) return;
      const recent = await read({ action: 'recent', after: 0 }, generation);
      assert.equal(recent.next, null);
      assert.equal(recent.items.length, recent.total);
      for (const row of recent.items.reverse()) {
        assert.equal(row.state, 'accepted');
        writes.push(row.action);
        keys.push(row.key);
      }
    }
    if (!moz)
      page.on('request', (r) => {
        if (r.method() !== 'POST') return;
        const { body } = r.postDataJSON();
        if (body.key) {
          writes.push(body.action);
          keys.push(body.key);
        }
      });
    const { key, tab, selectedControl, reach } = keyboardSteps(page, engine, steps);
    const button = (name) => page.getByRole('button', { name, exact: true });
    await page.goto(web.origin);
    const pairing = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pairing.waitFor();
    assert.equal(await pairing.textContent(), code);
    if (en) {
      await reach('language', button('EN'));
      await key('Enter');
      await button('中文').waitFor();
    }
    web.allow(code, 'chat', [project]);
    const editor = page.locator('.composer textarea');
    await reach('compose', editor);
    await page.keyboard.type('Explain');
    await key('Shift+Enter');
    await page.keyboard.type('subtotal');
    const text = 'Explain\nsubtotal';
    assert.equal(await editor.inputValue(), text);
    await key('Control+k');
    await page.locator('input[data-search]').waitFor();
    await key('Escape');
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    assert(await selectedControl(editor));
    await reach('reference', button(en ? 'Reference source' : '引用源码'));
    await key('Enter');
    await reach('scan', button(en ? 'Scan' : '扫描'));
    await key('Enter');
    await reach('folder', page.locator('summary[title="src/"]'));
    await key('Enter');
    await reach('file', page.getByTitle('src/math.ts', { exact: true }));
    await key('Enter');
    await reach('first', button('L1'));
    await key('ArrowDown');
    assert(await selectedControl(button('L2')));
    await reach('second', button('L2'));
    await key('Enter');
    const chip = page.locator('.composer .chip');
    await chip.waitFor();
    assert((await chip.textContent()).includes('src/math.ts · L2'));
    assert(await selectedControl(chip));
    await reach('quoted', chip);
    await reach('return', editor);
    await reach('reverse', chip, true);
    await reach('prompt', editor);
    assert.equal(await editor.inputValue(), text);
    assert.equal(received.length, 0);
    await key('Enter');
    const clear = button(en ? 'Clear' : '清除');
    const completed = page.locator('.turn .status[data-state=completed]');
    let stream;
    if (follow) {
      await page.locator('.turn .status[data-state=running]').waitFor();
      await reach('clear during stream', clear);
      const read = () =>
        clear.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          const pane = el.closest('.scroll');
          return {
            active: el === document.activeElement,
            visible: !!hit && el.contains(hit),
            top: box.top,
            scroll: pane.scrollTop,
            remaining: pane.scrollHeight - pane.scrollTop - pane.clientHeight,
          };
        });
      const before = await read();
      release.resolve();
      await completed.waitFor();
      await page
        .locator('.turn')
        .getByText(/More of the same answer/)
        .first()
        .waitFor();
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      const after = await read();
      stream = { height, before, after };
      assert(before.active && before.visible && after.active && after.remaining + after.scroll > 400);
      if (observe && !after.visible) {
        await readWrites();
        assert.deepEqual(writes, ['scan', 'create', 'submit']);
        assert.equal(received.length, 1);
        return { width, language: en ? 'en' : 'zh', stream, writes, requests: received.length };
      }
      assert(after.visible, 'Streaming pushed a focused action out of view');
      await page.locator('.latest').waitFor();
    } else {
      await page.locator('.turn').getByText(answer, { exact: true }).waitFor();
      await completed.waitFor();
    }
    await reach('clear', clear);
    await key('Enter');
    await page.getByRole('dialog').waitFor();
    await reach('cancel', button('取消 / Cancel'));
    await key('Enter');
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    assert(await selectedControl(clear), 'Clear confirmation lost focus');
    if (stream) {
      await reach('after cancel', clear);
      // Tabbing to the last turn can itself reach the bottom and hide Latest.
      await reach('timeline', page.locator('.turn .timeline summary'));
      const gap = await page
        .locator('.scroll')
        .evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
      assert(gap < stream.after.remaining, 'Keyboard did not reach the end of the reply');
      stream.timelineGap = gap;
    }
    await reach('draft', editor);
    const draft = 'Keep this draft';
    await page.keyboard.type(draft);
    await reach('save', button(en ? 'Save draft' : '保存草稿'));
    const saved = page.waitForResponse(async (r) => {
      if (r.request().method() !== 'POST' || r.url() !== web.origin + '/workbench/v1') return false;
      if (!moz) return r.request().postDataJSON().body.action === 'save';
      const { ok, result } = await r.json();
      return ok && result?.revision === 1 && Object.keys(result).length === 1;
    });
    await key('Enter');
    assert((await saved).ok());
    const list = await p.conversations.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].state, 'open');
    await readWrites();
    assert.deepEqual(writes, ['scan', 'create', 'submit', 'save']);
    assert.equal(new Set(keys).size, writes.length);
    for (const [index, key] of keys.entries()) {
      const { intent } = await read({ action: 'lookup', intent: key }, generation);
      assert.equal(intent.action, writes[index]);
      assert.equal(intent.state, 'accepted');
    }
    const stored = await read({ action: 'draft', session: list[0].id }, generation);
    assert.equal(stored.text, draft);
    assert.equal(stored.revision, 1);
    assert.equal(received.length, 1);
    assert(received[0].includes(selected) && !received[0].includes(hidden));
    assert.equal((await client.call('usage.get', { project })).requests, 1);
    assert.equal((await client.call('runs.list', { project })).length, 1);
    web.revoke();
    await page.getByText(en ? 'Connection locked' : '连接已锁定', { exact: true }).waitFor();
    assert.equal(await page.locator('.composer,.rail,dialog[open]').count(), 0);
    assert.deepEqual(errors, []);
    return {
      width,
      language: en ? 'en' : 'zh',
      tab,
      steps,
      writes,
      accepted: keys.length,
      draftRevision: stored.revision,
      requests: received.length,
      onlyQuotedLine: true,
      revoked: true,
      ...(stream ? { stream } : {}),
    };
  } catch (err) {
    console.error(JSON.stringify({ width, en, steps, writes, requests: received.length, errors }));
    throw err;
  } finally {
    release.resolve();
    await context?.close();
    await web?.close();
    client?.close();
    await daemon?.close();
    model.closeAllConnections();
    model.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

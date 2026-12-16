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

for (const name of [
  'OPENCODE_GO_API_KEY',
  'OMNI_GIT_PROFILE',
  'OMNI_CONTAINER_FIXTURE',
  'OMNICODE_HOME',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[name];
const kit = process.argv[2] && realpathSync(process.argv[2]);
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
const browser = await { chromium, firefox, webkit }[engine].launch({
  headless: true,
  executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
});
const results = [];
try {
  for (const width of [320, 1400]) for (const en of [false, true]) results.push(await journey(width, en));
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      engine,
      browser: browser.version(),
      build: JSON.parse(readFileSync(join(assets, 'manifest.json'))).build,
      results,
      externalModel: false,
    }),
  );
} finally {
  await browser.close();
}

async function journey(width, en) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oc-keys-')));
  const root = join(dir, 'state'),
    path = join(dir, 'demo');
  const received = [],
    writes = [],
    keys = [],
    errors = [],
    steps = [];
  const answer = 'Selected line received.';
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
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } },
    ])
      res.write('data: ' + JSON.stringify(data) + '\n\n');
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
      viewport: { width, height: width === 320 ? 480 : 810 },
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
    page.on('request', (r) => {
      if (r.method() !== 'POST') return;
      const { body } = r.postDataJSON();
      if (body.key) {
        writes.push(body.action);
        keys.push(body.key);
      }
    });
    const key = (k) => page.keyboard.press(k);
    // WebKit on macOS uses Option-Tab to include push buttons and links.
    const tab = engine === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
    const selectedControl = (control) => control.evaluate((el) => el === document.activeElement);
    async function reach(name, control, reverse = false) {
      await control.waitFor();
      let n = 0;
      while (!(await selectedControl(control)) && n < 36) {
        await key(reverse ? 'Shift+' + tab : tab);
        n++;
      }
      assert(await selectedControl(control), name + ' is unreachable at ' + width);
      const visible = await control.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        const css = getComputedStyle(el);
        return !!hit && el.contains(hit) && css.outlineStyle !== 'none' && parseFloat(css.outlineWidth) >= 1;
      });
      assert(visible, name + ' is obscured or has no visible keyboard focus at ' + width);
      steps.push({ name, tabs: reverse ? -n : n });
    }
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
    await page.locator('.turn').getByText(answer, { exact: true }).waitFor();
    await page.locator('.turn .status[data-state=completed]').waitFor();
    const clear = button(en ? 'Clear' : '清除');
    await reach('clear', clear);
    await key('Enter');
    await page.getByRole('dialog').waitFor();
    await reach('cancel', button('取消 / Cancel'));
    await key('Enter');
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    assert(await selectedControl(clear), 'Clear confirmation lost focus');
    await reach('draft', editor);
    const draft = 'Keep this draft';
    await page.keyboard.type(draft);
    await reach('save', button(en ? 'Save draft' : '保存草稿'));
    const saved = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.request().postDataJSON().body.action === 'save',
    );
    await key('Enter');
    assert((await saved).ok());
    const list = await p.conversations.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].state, 'open');
    assert.deepEqual(writes, ['scan', 'create', 'submit', 'save']);
    assert.equal(new Set(keys).size, writes.length);
    const trust = (await p.status()).revision;
    const read = (body, generation) => workbench({ project, trust, generation, body }, root);
    const { generation } = await read({ action: 'open' }, 0);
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
    };
  } catch (err) {
    console.error(JSON.stringify({ width, en, steps, writes, requests: received.length, errors }));
    throw err;
  } finally {
    await context?.close();
    await web?.close();
    client?.close();
    await daemon?.close();
    model.closeAllConnections();
    model.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

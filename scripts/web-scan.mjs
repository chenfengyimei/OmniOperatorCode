// N173, N193. Only the disposable browser's replies are interrupted. The
// product host records real scan intents and controls every index update.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { trialBuild } from './web-trial-build.mjs';

for (const k of [
  'OPENCODE_GO_API_KEY',
  'OMNICODE_HOME',
  'OMNI_GIT_PROFILE',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[k];
const kit = process.argv[2] && realpathSync(process.argv[2]);
const base = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (name) =>
  import(kit ? pathToFileURL(join(base, name, 'dist/index.js')).href : '@omnioperator/' + name);
const { startDaemon } = await pkg('product-daemon'),
  { connect } = await pkg('product-sdk'),
  { startWeb } = await pkg('web-gateway');
const assets = join(base, kit ? 'omnicode' : 'cli', 'dist/web');
const { manifest, archived } = trialBuild(assets, kit);
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wb-scan-')));
const root = join(dir, 'state'),
  path = join(dir, 'project'),
  file = join(path, 'sample.ts');
let daemon, client, web, code, browser;
const errors = [],
  scans = [],
  lookups = [],
  committed = [],
  checks = [];
const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
const delayedPreview = Promise.withResolvers();
try {
  mkdirSync(path);
  writeFileSync(file, 'const sample = 5;\n');
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const project = await client.projects.open({ path });
  await project.trust(true);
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
    timeout: 20000,
    executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
  });
  const tab = await browser.newPage({ locale: 'zh-CN', serviceWorkers: 'block' });
  tab.setDefaultTimeout(6500);
  tab.on('pageerror', () => errors.push('page error'));
  let previews = 0;
  await tab.route('**/*', async (route) => {
    const req = route.request();
    if (new URL(req.url()).origin !== web.origin) {
      errors.push('external request');
      return route.abort();
    }
    if (req.method() !== 'POST') return route.continue();
    const { request, body } = req.postDataJSON();
    const unavailable = () =>
      route.fulfill({ status: 409, json: { ok: false, request, error: 'UNAVAILABLE', accepted: 'unknown' } });
    if (body.action === 'source') {
      if (++previews <= 2) return unavailable();
      if (previews === 4) {
        const reply = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
        try {
          await delayedPreview.promise;
          return await route.fulfill({ response: reply });
        } finally {
          await reply.dispose();
        }
      }
    }
    if (body.action === 'scan') {
      const n = scans.push(body.key);
      if (n === 4)
        return route.fulfill({
          status: 409,
          json: { ok: false, request, error: 'UNAVAILABLE', accepted: 'no' },
        });
      if (n === 5) return route.abort('connectionreset');
      const reply = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
      try {
        const data = await reply.json();
        committed.push(data.ok ? data.result.index : data.error);
        if (n === 1) return await route.abort('connectionreset');
        if (n === 2) return await unavailable();
        return await route.fulfill({ response: reply });
      } finally {
        await reply.dispose();
      }
    }
    if (body.action === 'lookup') {
      const position = lookups.push(body.intent);
      if (position <= 3) {
        const intent = { key: body.intent, action: 'scan', state: 'accepted' };
        if (position === 1) intent.key = randomUUID();
        if (position === 2) intent.action = 'save';
        if (position === 3) intent.state = 'checking';
        return route.fulfill({ json: { ok: true, request, result: { intent } } });
      }
    }
    return route.continue();
  });
  const button = (name) => tab.getByRole('button', { name, exact: true }).first();
  const click = (name) => button(name).click();
  const check = button('核查原扫描');
  const pending = async () => {
    await check.waitFor();
    assert(await tab.locator('.files aside header button').isDisabled());
    const receipt = tab.locator('.files aside [data-intent]');
    assert.equal(
      archived && !(await receipt.count())
        ? await tab.locator('.files aside code').textContent()
        : await receipt.getAttribute('data-intent'),
      scans.at(-1),
    );
  };
  const inspect = async () => {
    const [r] = await Promise.all([
      tab.waitForResponse(
        (r) => r.request().method() === 'POST' && r.request().postDataJSON()?.body?.action === 'lookup',
      ),
      check.click(),
    ]);
    assert.equal(r.request().postDataJSON().body.intent, scans.at(-1));
    return (await r.json()).result.intent;
  };
  await tab.goto(web.origin);
  const pin = tab.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
  await pin.waitFor();
  assert.equal(await pin.textContent(), code);
  web.allow(code, 'chat');
  if (archived) await click('项目源码');
  else await tab.getByRole('button', { name: /^浏览项目源码/ }).click();
  await click('扫描');
  await pending();
  if (!archived) await click('工作台');
  await click('核查与恢复');
  if (!archived) await click('工作台');
  if (archived) await click('项目源码');
  else await tab.getByRole('button', { name: /^浏览项目源码/ }).click();
  await pending();
  for (let i = 0; i < 3; i++) {
    await inspect();
    await tab.getByText(/仍待确认/).waitFor();
    await pending();
  }
  assert.equal((await inspect()).state, 'accepted');
  await tab.getByText(/索引 v1/).waitFor();
  assert.equal(scans.length, 1);
  checks.push('accepted-response-lost+view-change+wrong-key+wrong-action+checking');
  await tab.getByTitle('sample.ts').click();
  await tab
    .locator('.files article')
    .getByText(/无法核实文件读取权限/)
    .waitFor();
  assert.equal(await tab.locator('.code').count(), 0);
  await tab.getByTitle('sample.ts').click();
  await tab.setViewportSize({ width: 320, height: 570 });
  await click('重新读取预览');
  await tab.locator('.code #line-1').waitFor();
  assert.equal(previews, 3);
  // A jump inside the same page must discard the previous preview, and a
  // delayed read must not steal focus after the user has moved elsewhere.
  await Promise.all([
    tab.waitForRequest((r) => r.method() === 'POST' && r.postDataJSON()?.body?.action === 'source'),
    tab.getByLabel('起始行').press('Enter'),
  ]);
  await tab.locator('.code').waitFor({ state: 'detached' });
  const back = button('返回文件列表');
  await back.focus();
  delayedPreview.resolve();
  await tab.locator('.code #line-1.highlight').waitFor();
  assert.equal(previews, 4);
  assert(await back.evaluate((b) => b === document.activeElement));
  checks.push('same-page-jump+stale-preview-hidden+focus-retained');
  await click('返回文件列表');
  await tab.setViewportSize({ width: 1360, height: 810 });
  checks.push('unavailable-preview+explicit-read');
  const alias = join(dir, 'link.ts');
  linkSync(file, alias);
  await click('重新扫描');
  await pending();
  const declined = await inspect();
  assert.equal(declined.state, 'declined');
  assert.equal(declined.reason, 'DENIED');
  await tab
    .locator('.files aside')
    .getByText(/文件权限与链接/)
    .waitFor();
  await tab.getByText(/索引 v1/).waitFor();
  unlinkSync(alias);
  await click('重新扫描');
  await tab.getByText(/索引 v2/).waitFor();
  checks.push('declined-after-unknown+old-index+explicit-rescan');
  await click('重新扫描');
  await tab
    .locator('.files aside')
    .getByText(/无法核实文件读取权限/)
    .waitFor();
  assert(await button('重新扫描').isEnabled());
  assert.equal(await check.count(), 0);
  checks.push('correlated-not-sent');
  await click('重新扫描');
  await tab.setViewportSize({ width: 320, height: 570 });
  for (let i = 0; i < 2; i++) {
    await pending();
    assert.equal(await inspect(), null);
    await tab.getByText(/仍待确认/).waitFor();
  }
  await pending();
  assert.equal(scans.length, 5);
  assert.equal(new Set(scans).size, 5);
  assert(await tab.locator('.files aside').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  assert.deepEqual(lookups, [scans[0], scans[0], scans[0], scans[0], scans[1], scans[4], scans[4]]);
  assert.deepEqual(committed, [1, 'DENIED', 2]);
  assert.deepEqual(errors, []);
  assert.equal((await client.call('usage.get', { project: project.id })).requests, 0);
  checks.push('before-send+two-missing-lookups+no-retry');
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      engine,
      browser: browser.version(),
      packaged: !!kit,
      build: manifest.build,
      checks,
      attempts: scans.length,
      lookups: lookups.length,
      host: committed,
      modelRequests: 0,
    }),
  );
} finally {
  delayedPreview.resolve();
  await browser?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

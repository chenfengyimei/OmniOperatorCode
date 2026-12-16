// WF09–10. Only start a full Chromium browser with our own empty test profile.
// No login session, desktop preferences, existing tab or user project is used.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

for (const key of [
  'OPENCODE_GO_API_KEY',
  'OMNICODE_HOME',
  'OMNI_GIT_PROFILE',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[key];
const kit = process.argv[2] && realpathSync(process.argv[2]);
const prefix = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (n) => import(kit ? pathToFileURL(join(prefix, n, 'dist/index.js')).href : '@omnioperator/' + n);
const { startDaemon } = await pkg('product-daemon'),
  { connect } = await pkg('product-sdk'),
  { startWeb } = await pkg('web-gateway');
const assets = join(prefix, kit ? 'omnicode' : 'cli', 'dist/web');
const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-restore-')));
const root = join(base, 'state'),
  path = join(base, 'project'),
  profile = join(base, 'profile');
const title = 'Topic-' + randomUUID(),
  draft = 'Draft-' + randomUUID(),
  query = 'Query-' + randomUUID();
let daemon, client, web, ctx, code;
const errors = [],
  changes = [],
  sizes = [],
  cycles = [],
  persisted = new Set();
assert(!process.env.OMNI_WEB_BROWSER || process.env.OMNI_WEB_BROWSER === 'chromium');
const program = process.env.OMNI_WEB_EXECUTABLE ?? chromium.executablePath();
async function launch(dir, restore = false) {
  ctx = await chromium.launchPersistentContext(dir, {
    executablePath: program,
    headless: true,
    viewport: null,
    serviceWorkers: 'block',
    locale: 'zh-CN',
    args: ['--window-size=1280,960', ...(restore ? ['--restore-last-session'] : [])],
  });
  ctx.setDefaultTimeout(8000);
  ctx.on('weberror', (e) => errors.push(e.error().name));
  ctx.on('request', (r) => {
    if (r.method() !== 'POST' || new URL(r.url()).origin !== web.origin) return;
    const { body } = r.postDataJSON();
    if ('key' in body) changes.push(body.action);
  });
  await ctx.route('**/*', (r) =>
    new URL(r.request().url()).origin === web.origin ? r.continue() : r.abort(),
  );
}
async function size(page) {
  const s = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
    outer: outerWidth,
    dpr: devicePixelRatio,
    scale: visualViewport.scale,
  }));
  sizes.push(s);
  return s;
}
function sessionCheck() {
  const dir = join(profile, 'Default', 'Sessions');
  const files = { Session: 0, Tabs: 0 };
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !/^(Session|Tabs)_\d+$/.test(entry.name)) continue;
    const bytes = readFileSync(join(dir, entry.name));
    for (const [key, value] of Object.entries({ title, draft, query })) {
      for (const encoding of ['utf8', 'utf16le'])
        if (bytes.includes(Buffer.from(value, encoding)))
          persisted.add(entry.name.split('_')[0] + '/' + key + '/' + encoding);
    }
    files[entry.name.split('_')[0]]++;
  }
  assert(files.Session > 0 && files.Tabs > 0);
  return files;
}
async function pairing(page, prior) {
  const digits = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
  await digits.waitFor();
  assert((await digits.textContent()) === code, 'Expected the new local challenge');
  assert.equal(await page.locator('.rail,.composer,dialog[open]').count(), 0);
  const markup = await page.content();
  assert(![title, draft, query].some((v) => markup.includes(v)));
  assert.deepEqual(
    web
      .list()
      .filter((r) => r.id !== prior)
      .map((r) => [r.claimed, r.mode]),
    [[false, 'pending']],
  );
}
async function restored(url) {
  const end = performance.now() + 10000;
  do {
    const tab = ctx.pages().find((p) => p.url() === url);
    if (tab) {
      await tab.bringToFront();
      return tab;
    }
    await delay(50);
  } while (performance.now() < end);
  assert.fail('The browser did not restore the previous workbench tab');
}
try {
  mkdirSync(path);
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const p = await client.projects.open({ path });
  await p.trust(true);
  await p.conversations.create({ title });
  const initial = await p.conversations.list();
  web = await startWeb({
    root,
    assets,
    notice: (v) => {
      code = v;
    },
  });
  await web.register(path);
  await launch(join(base, 'reference'));
  const reference = ctx.pages()[0];
  await reference.goto(web.origin);
  await pairing(reference);
  const normal = await size(reference);
  await ctx.close();
  web.revoke();
  // Chromium stores page zoom in powers of 1.2. Never use a CSS transform or
  // device scale emulation as evidence of page zoom.
  mkdirSync(join(profile, 'Default'), { recursive: true });
  writeFileSync(
    join(profile, 'Default', 'Preferences'),
    JSON.stringify({ partition: { default_zoom_level: { x: Math.log(2) / Math.log(1.2) } } }),
    { flag: 'wx', mode: 0o600 },
  );
  await launch(profile);
  let page = ctx.pages()[0];
  await page.goto(web.origin);
  const browser = ctx.browser().version();
  for (let i = 0; i <= 2; i++) {
    await pairing(page);
    const zoom = await size(page);
    assert(
      zoom.outer === normal.outer &&
        Math.abs(2 * zoom.width - normal.width) <= 1 &&
        Math.abs(zoom.dpr / normal.dpr - 2) < 0.01 &&
        zoom.scale === 1,
    );
    web.allow(code, 'chat', [p.id]);
    await page.locator('.top').waitFor();
    const key = (k) => page.keyboard.press(k);
    const focused = (s) => page.waitForFunction((s) => document.activeElement?.matches(s), s);
    if (!i) {
      await page.locator('.toggle').press('Enter');
      await focused('.rail .project');
      await page.locator('.sessions button').press('Enter');
    }
    const field = page.locator('.composer textarea:enabled');
    await field.waitFor();
    await page.locator('.top b').filter({ hasText: title }).waitFor();
    assert((await field.inputValue()) === '', 'Unexpected restored message');
    if (i !== 2) await field.fill(draft);
    await page.locator('button[aria-label=Inspector]').press('Enter');
    await focused('.inspector .active');
    await key('Escape');
    await focused('button[aria-label=Inspector]');
    await key('Control+k');
    await focused('input[data-search]');
    const filter = page.locator('input[data-search]');
    assert((await filter.inputValue()) === '', 'Unexpected restored search');
    if (i === 2) {
      web.revoke();
      break;
    }
    await filter.fill(query);
    assert((await field.inputValue()) === draft);
    for (const s of ['.top', '.composer', 'dialog[open]']) {
      assert(
        await page
          .locator(s)
          .evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1,
          ),
        s + ' overflow',
      );
    }
    // Let the browser's deferred form state update run before closing the process.
    await delay(1500);
    const url = page.url();
    assert(new URL(url).hash.includes('/c/'));
    const [prior] = web.list();
    assert(prior.claimed);
    await ctx.close();
    const grants = web.list().filter((r) => r.claimed).length;
    // First observe a fresh challenge even if browser exit lost its lock request.
    // On the second restart explicitly revoke the old grant while the page is away.
    if (i === 1) web.revoke(prior.id);
    const files = sessionCheck();
    await launch(profile, true);
    page = await restored(url);
    await pairing(page, prior.id);
    web.revoke(prior.id);
    cycles.push({
      restored: true,
      files,
      revokedBeforeRestore: i === 1,
      grantsAtExit: grants,
      newGrantsBeforeConsent: web.list().filter((r) => r.claimed).length,
    });
  }
  assert.deepEqual(await p.conversations.list(), initial);
  const usage = await client.call('usage.get', { project: p.id });
  assert.equal(usage.requests, 0);
  await ctx.close();
  ctx = undefined;
  const finalFiles = sessionCheck();
  assert.deepEqual(errors, []);
  assert.deepEqual(changes, []);
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      browser,
      build: (await (await fetch(web.origin + '/info')).json()).build,
      sizes,
      cycles,
      finalFiles,
      persisted: [...persisted].sort(),
      modelRequests: usage.requests,
      mutations: changes.length,
    }),
  );
  assert.deepEqual([...persisted], [], 'Private input found in browser session files');
} finally {
  await ctx?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}

// Short, deterministic, browser-only startup and interaction measurements. No external models.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';

delete process.env.OPENCODE_GO_API_KEY;
const kit = process.argv[2] && realpathSync(process.argv[2]);
const prefix = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (n) => import(kit ? pathToFileURL(join(prefix, n, 'dist/index.js')).href : '@omnioperator/' + n);
const { startDaemon } = await pkg('product-daemon'),
  { startWeb } = await pkg('web-gateway'),
  { connect } = await pkg('product-sdk');
const assets = join(prefix, kit ? 'omnicode' : 'cli', 'dist/web');
const manifest = JSON.parse(readFileSync(join(assets, 'manifest.json'), 'utf8'));
const bytes = Object.entries(manifest.files)
  .filter(([name]) => name.endsWith('.js'))
  .reduce((n, [name]) => n + gzipSync(readFileSync(join(assets, name))).length, 0);
const base = realpathSync(mkdtempSync(join(tmpdir(), 'web-baseline-')));
const root = join(base, 'profile'),
  first = join(base, 'first', 'lab'),
  second = join(base, 'second', 'lab');
const samples = { server: [], shell: [], authorized: [], switch: [] };
function stats(batch) {
  const sorted = batch.toSorted((a, b) => a - b);
  const at = (q) => Math.round(sorted[Math.ceil(q * batch.length) - 1] * 100) / 100;
  return { n: batch.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}
let daemon, browser, client, web;
const rss = process.memoryUsage().rss;
const released = [];
try {
  mkdirSync(first, { recursive: true });
  mkdirSync(second, { recursive: true });
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  for (const [path, title] of [
    [first, 'Alpha'],
    [second, 'Beta'],
  ]) {
    const p = await client.projects.open({ path });
    await p.trust(true);
    await p.conversations.create({ title });
  }
  const executablePath = process.env.OMNI_WEB_EXECUTABLE;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  for (let i = 0; i < 9; i++) {
    let code;
    const t = performance.now();
    web = await startWeb({
      root,
      assets,
      notice: (c) => {
        code = c;
      },
    });
    samples.server.push(performance.now() - t);
    const a = await web.register(first),
      b = await web.register(second);
    const context = await browser.newContext({ serviceWorkers: 'block', locale: 'zh-CN' });
    await context.route('**/*', (r) =>
      new URL(r.request().url()).origin === web.origin ? r.continue() : r.abort(),
    );
    const p = await context.newPage();
    p.setDefaultTimeout(7000);
    const t0 = performance.now();
    await p.goto(web.origin);
    await p
      .getByTestId('pairing')
      .filter({ hasText: /^\d{6}$/ })
      .waitFor();
    samples.shell.push(performance.now() - t0);
    assert.equal(code, await p.getByTestId('pairing').textContent());
    const t1 = performance.now();
    web.allow(code, 'read', [a.id, b.id]);
    await p.getByText('Alpha', { exact: true }).waitFor();
    samples.authorized.push(performance.now() - t1);
    for (const [target, title, absent] of [
      [b, 'Beta', 'Alpha'],
      [a, 'Alpha', 'Beta'],
    ]) {
      await p.locator('.project').click();
      const t2 = performance.now();
      const choices = p.locator('dialog button');
      const destination = choices.filter({ hasText: 'lab · 同名目录 ' + (title === 'Beta' ? 2 : 1) });
      const projectButton = kit
        ? destination.or(choices.filter({ hasText: target.id.slice(0, 10) }))
        : destination;
      await projectButton.click();
      await p.getByText(title, { exact: true }).waitFor();
      samples.switch.push(performance.now() - t2);
      assert.equal(await p.getByText(absent, { exact: true }).count(), 0);
    }
    await context.close();
    await web.close();
    const pages = web.list().length,
      contexts = browser.contexts().length;
    assert.equal(pages, 0);
    assert.equal(contexts, 0);
    // Process-local samples after teardown. Neither the browser's working set
    // nor retained heap after a forced collection is implied by these values.
    const { rss, heapUsed, external } = process.memoryUsage();
    released.push({ pages, contexts, rss, heapUsed, external });
    web = undefined;
  }
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      browser: browser.version(),
      build: manifest.build,
      packaged: !!kit,
      profile: '9 fresh contexts / 2 same-name projects',
      ms: Object.fromEntries(Object.entries(samples).map(([k, b]) => [k, stats(b)])),
      samples,
      released,
      jsGzip: bytes,
      rssDelta: process.memoryUsage().rss - rss,
      externalModel: false,
    }),
  );
} finally {
  await browser?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  rmSync(base, { recursive: true, force: true });
}

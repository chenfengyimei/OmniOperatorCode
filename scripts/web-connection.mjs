// Two independent browser connections to an expendable loopback profile.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { sessionAction, sessionActionEnabled } from './web-session-actions.mjs';

for (const k of [
  'OPENCODE_GO_API_KEY',
  'OMNICODE_HOME',
  'OMNI_GIT_PROFILE',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[k];
const resume = process.argv.includes('--resume');
const release = process.argv.includes('--release');
const pairing = process.argv.includes('--pair-loss');
const observe = process.argv.includes('--observe');
assert([resume, release, pairing].filter(Boolean).length <= 1, 'Run lifecycle trials separately');
const dir = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const kit = dir && realpathSync(dir);
assert(!observe || (pairing && kit), 'Observation requires a packaged pairing trial');
const prefix = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (n) => import(kit ? pathToFileURL(join(prefix, n, 'dist/index.js')).href : '@omnioperator/' + n);
const { startDaemon } = await pkg('product-daemon'),
  { connect } = await pkg('product-sdk'),
  { startWeb } = await pkg('web-gateway');
const assets = join(prefix, kit ? 'omnicode' : 'cli', 'dist/web');
const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-link-')));
const root = join(base, 'state'),
  path = join(base, 'project');
let daemon, client, web, browser, peer, code, controlled;
const events = [],
  errors = [],
  checks = [];
const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
const title = 'Synthetic link test';
// The lifecycle browser has no focus emulation. Chromium can leave a newly
// created tab behind its initial blank window, with animation frames paused.
async function foreground(page) {
  if (!resume) return;
  await page.bringToFront();
  await page.waitForFunction(() => !document.hidden, null, { polling: 50 });
}
async function paired(existing) {
  const ctx =
    existing ??
    (await browser.newContext({
      serviceWorkers: 'block',
      locale: 'zh-CN',
      viewport: { width: 1400, height: 900 },
    }));
  const page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror', (e) => errors.push(e.name));
  page.on('request', (r) => {
    if (r.method() !== 'POST') return;
    const { body } = r.postDataJSON();
    if ('key' in body) events.push(body.action);
  });
  await ctx.route('**/*', async (r) => {
    if (existing) await controlled.beforeRequest?.(r.request());
    if (new URL(r.request().url()).origin === web.origin) return r.continue();
    errors.push('external');
    return r.abort();
  });
  await page.goto(web.origin);
  const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
  await pin.waitFor();
  assert.equal(await pin.textContent(), code);
  web.allow(code, 'chat');
  await foreground(page);
  await page.locator('.sessions').getByText(title, { exact: true }).click();
  await page.locator('.composer[data-draft-ready=true], .feed .tools').first().waitFor();
  return page;
}
// Inspect the gateway instead of inferring revocation from a closing tab.
// Only the test page can lose its own pre-signed lock. No command is replayed.
async function pageExit(other, interrupt) {
  const [peer] = web.list();
  const page = await paired();
  const grant = web.list().find((item) => item.id !== peer.id);
  assert(grant?.claimed);
  let locks = 0;
  await page.context().route(web.origin + '/workbench/v1', (route) => {
    const req = route.request();
    if (req.method() === 'POST' && req.postDataJSON().body.action === 'lock') {
      locks++;
      if (interrupt) return route.abort('connectionreset');
    }
    return route.fallback();
  });
  await page.goto(web.origin + '/info');
  await delay(250);
  await page.context().close();
  await delay(250);
  const retained = web.list().some((item) => item.id === grant.id);
  if (retained) web.revoke(grant.id);
  assert.deepEqual(web.list(), [peer]);
  assert(await sessionActionEnabled(other, '清除'));
  assert.equal(locks, 1, 'Did not observe one page lock');
  assert.equal(retained, interrupt, 'Page grant retention differed from the controlled lock delivery');
  return { interrupt, locks, retained, revokedLocally: retained, peerStillAuthorized: true };
}
async function disconnect(page) {
  await foreground(page);
  await (await sessionAction(page, '清除')).click();
  await page.getByRole('dialog').waitFor();
  await page.context().setOffline(true);
  await page.locator('.curtain').waitFor();
  assert.equal(await page.locator('dialog[open]').count(), 0, 'sensitive modal above disconnect cover');
  assert.equal(await page.locator('main[inert]').count(), 1);
  assert.equal(await page.locator('.rail[inert]').count(), 1);
  assert(
    await page.evaluate(
      () => !!document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('.curtain'),
    ),
  );
}
try {
  mkdirSync(path);
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const p = await client.projects.open({ path });
  await p.trust(true);
  await p.conversations.create({ title });
  const initial = await p.conversations.list();
  assert.equal(initial[0].state, 'open');
  web = await startWeb({
    root,
    assets,
    notice: (v) => {
      code = v;
    },
  });
  await web.register(path);
  if (resume) {
    assert.equal(engine, 'chromium', 'Browser lifecycle test requires a Chromium engine');
    controlled = await (await import('./web-resume.mjs')).launchLifecycle(base);
  }
  browser =
    controlled?.browser ??
    (await { chromium, firefox, webkit }[engine].launch({
      headless: true,
      ...(process.env.OMNI_WEB_EXECUTABLE ? { executablePath: process.env.OMNI_WEB_EXECUTABLE } : {}),
    }));
  const first = await paired();
  const [a] = web.list();
  const second = await paired(controlled?.context);
  assert.equal(web.list().length, 2);
  await disconnect(first);
  await foreground(second);
  assert(await sessionActionEnabled(second, '清除'));
  await foreground(first);
  await first.context().setOffline(false);
  await first.locator('.curtain').waitFor({ state: 'hidden' });
  assert.equal(await first.locator('dialog[open]').count(), 0);
  assert(await sessionActionEnabled(first, '清除'));
  checks.push('disconnect-covered+dialog-dismissed+fresh-read');
  await disconnect(first);
  web.revoke(a.id);
  await first.context().setOffline(false);
  await first.getByText('连接已锁定', { exact: true }).waitFor();
  assert.equal(await first.locator('.rail,.composer,dialog[open]').count(), 0);
  assert.equal(await first.getByText(title, { exact: true }).count(), 0);
  assert.equal(web.list().length, 1);
  await foreground(second);
  assert(await sessionActionEnabled(second, '清除'));
  assert.deepEqual(events, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(await p.conversations.list(), initial);
  checks.push('offline-revocation+no-confirmation+peer-unaffected');
  let lost;
  if (pairing) {
    const { pairLoss } = await import('./web-pair-loss.mjs');
    lost = await pairLoss({ browser, web, peerPage: second, observe });
    assert.deepEqual(events, []);
    assert.deepEqual(errors, []);
    assert.deepEqual(await p.conversations.list(), initial);
    assert.equal((await client.call('usage.get', { project: p.id })).requests, 0);
    checks.push('pairing-interruption+independent-peer');
  }
  let exits;
  if (release) {
    exits = [await pageExit(second, false), await pageExit(second, true)];
    assert.deepEqual(events, []);
    assert.deepEqual(errors, []);
    assert.deepEqual(await p.conversations.list(), initial);
    assert.equal((await client.call('usage.get', { project: p.id })).requests, 0);
    checks.push('pagehide-lock+lost-lock+targeted-revocation');
  }
  let lifecycle;
  if (resume) {
    const { checkResume } = await import('./web-resume.mjs');
    lifecycle = await checkResume(second, web, p, controlled);
    lifecycle.modelRequests = (await client.call('usage.get', { project: p.id })).requests;
    assert.equal(lifecycle.modelRequests, 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(events, []);
  }
  const { port, host } = new URL(web.origin);
  peer = createConnection({ host: '127.0.0.1', port: Number(port) });
  peer.on('error', () => {});
  peer.resume();
  const stopped = new Promise((done) => peer.once('close', done));
  await once(peer, 'connect');
  peer.write(
    [
      'POST /workbench/v1 HTTP/1.1',
      'Host: ' + host,
      'Origin: ' + web.origin,
      'Content-Length: 20',
      'Content-Type: application/json',
      '',
      '{',
    ].join('\r\n'),
  );
  assert.equal((await (await fetch(web.origin + '/info')).json()).instance, web.instance);
  assert(!peer.destroyed);
  const start = performance.now();
  const result = await Promise.race([
    Promise.all([web.close(), web.close(), stopped]),
    delay(1800, false, { ref: false }),
  ]);
  assert(result && peer.destroyed);
  const closeMs = Math.round(performance.now() - start);
  assert.equal(web.list().length, 0);
  if (resume) assert.equal((await p.conversations.list()).length, initial.length + 12);
  else assert.equal((await p.conversations.list())[0].title, title);
  checks.push('slow-body+concurrent-stop+daemon-retained');
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      build: JSON.parse(readFileSync(join(assets, 'manifest.json'), 'utf8')).build,
      engine,
      browser: browser.version(),
      checks,
      closeMs,
      lifecycle,
      ...(lost && { lost, observe, packaged: !!kit, modelRequests: 0 }),
      ...(exits && { exits, packaged: !!kit, modelRequests: 0 }),
      mutations: events.length,
      externalModel: false,
    }),
  );
  if (lifecycle) assert(lifecycle.ms.p95 <= 500, 'Foreground event P95 exceeds 500 ms');
} finally {
  peer?.destroy();
  if (controlled) await controlled.close();
  else await browser?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 4 });
}

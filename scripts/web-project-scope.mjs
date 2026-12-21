// E02. Exercise the same loopback gateway with isolated pages and two disposable roots.
// Only delay reads. Never replay a write or use the user's profile or model.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { verifyKit } from './product-integrity.mjs';
import { probeRoutes } from './web-continuity-probe.mjs';

for (const k of [
  'OPENCODE_GO_API_KEY',
  'OMNICODE_HOME',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNI_GIT_PROFILE',
  'OMNI_CONTAINER_FIXTURE',
])
  delete process.env[k];
const args = process.argv.slice(2);
const observe = args[0] === '--observe';
if (observe) args.shift();
const [label, directory] = args;
assert((!observe && !args.length) || (args.length === 2 && /^R\d+$/.test(label) && directory));
const kit = directory && realpathSync(directory);
const platform = process.platform + '-' + process.arch;
if (kit) {
  const index = JSON.parse(readFileSync(new URL('../docs/acceptance/web-candidate.json', import.meta.url)));
  const manifest = index.builds[label]?.[platform]?.manifestSha256;
  assert(manifest);
  verifyKit(kit, manifest);
}
const prefix = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (n) => import(kit ? pathToFileURL(join(prefix, n, 'dist/index.js')).href : '@omnioperator/' + n);
const { startDaemon } = await pkg('product-daemon');
const { connect } = await pkg('product-sdk');
const { startWeb } = await pkg('web-gateway');
const assets = join(prefix, kit ? 'omnicode' : 'cli', 'dist/web');
const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-scope-')));
const a = join(base, 'left', 'lab'),
  b = join(base, 'right', 'lab'),
  root = join(base, 'state');
const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
const errors = [],
  writes = [];
const { observe: intercept, finish, routeFor } = probeRoutes(errors);
const left = 'Left session',
  right = 'Right session',
  marker = 'A saved draft';
const input = (page) => page.locator('.composer textarea');
const ready = (page) => page.locator('.composer button:enabled').filter({ hasText: '保存草稿' });
const locked = (page) => page.getByText('连接已锁定', { exact: true });
const conversation = (page, name) => page.locator('.sessions').getByText(name, { exact: true });
const action = (req) => req.method() === 'POST' && req.postDataJSON().body.action;
let browser,
  web,
  daemon,
  client,
  code,
  stage = 'setup';
async function enter(page, title, expected) {
  await conversation(page, title).click();
  await ready(page).waitFor();
  assert.equal(await input(page).inputValue(), expected);
}
async function pair(ids, allowDenied = false) {
  const context = await browser.newContext({
    serviceWorkers: 'block',
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', () => errors.push('page error'));
  page.on('request', (req) => {
    if (req.method() === 'POST' && 'key' in req.postDataJSON().body) writes.push(action(req));
  });
  await context.route('**/*', routeFor(page, web.origin));
  await page.goto(web.origin);
  const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
  await pin.waitFor();
  assert.equal(await pin.textContent(), code);
  const grant = web.list().find((g) => g.code === code);
  assert(grant && !grant.claimed);
  try {
    web.allow(code, 'chat', ids);
  } catch (e) {
    if (!allowDenied || e.message !== 'DENIED') throw e;
    web.revoke(grant.id);
    await context.close();
    return;
  }
  await page.locator('.project').waitFor();
  return {
    page,
    live: () => web.list().some((g) => g.id === grant.id && g.claimed),
    revoke: () => web.revoke(grant.id),
  };
}
async function save(page, text) {
  await input(page).fill(text);
  const reply = page.waitForResponse((r) => action(r.request()) === 'save');
  await ready(page).click();
  assert((await (await reply).json()).ok);
  await ready(page).waitFor();
}
async function checkLock(page) {
  await locked(page).waitFor();
  assert.equal(await page.locator('.rail, .composer, .turn, dialog[open], textarea').count(), 0);
  assert.equal(await page.getByText(left, { exact: true }).count(), 0);
  assert.equal(new URL(page.url()).hash, '');
}
// Hold one delivered draft reply, or one outgoing event read, never both.
async function hold(page, kind, start, change) {
  const arrived = Promise.withResolvers(),
    release = Promise.withResolvers();
  let first = true;
  intercept(page, async (r) => {
    if (!first || action(r.request()) !== kind || (kind === 'events' && !r.request().headers().prefer))
      return r.continue();
    first = false;
    if (kind === 'events') {
      arrived.resolve(true);
      await release.promise;
      return r.continue();
    }
    const reply = await r.fetch({ maxRetries: 0, maxRedirects: 0 });
    try {
      const value = await reply.json();
      arrived.resolve(value.ok && value.result.text === marker);
      await release.promise;
      await r.fulfill({ response: reply });
    } finally {
      await reply.dispose();
    }
  });
  try {
    await start();
    assert(await Promise.race([arrived.promise, delay(7500, false, { ref: false })]), 'missing read');
    await change();
  } finally {
    release.resolve();
    await finish(page);
  }
  assert.deepEqual(errors, []);
}
try {
  mkdirSync(a, { recursive: true });
  mkdirSync(b, { recursive: true });
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  web = await startWeb({
    root,
    assets,
    notice: (v) => {
      code = v;
    },
  });
  const open = (path) => client.projects.open({ path });
  const setup = async (path, title) => {
    await (await open(path)).trust(true);
    const project = await open(path);
    await project.conversations.create({ title });
    return web.register(path);
  };
  const p = await setup(a, left),
    q = await setup(b, right);
  assert.equal(p.name, q.name);
  assert.notEqual(p.id, q.id);
  browser = await { chromium, firefox, webkit }[engine].launch({
    headless: true,
    executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
  });
  stage = 'save and independent peer';
  const old = await pair([p.id]),
    peer = await pair([q.id]);
  await enter(old.page, left, '');
  await save(old.page, marker);
  await enter(peer.page, right, '');
  await input(peer.page).fill('B unsaved');
  const checkPeer = async () => {
    assert(peer.live());
    assert.equal(await input(peer.page).inputValue(), 'B unsaved');
    assert(await ready(peer.page).isEnabled());
    assert.equal(await conversation(peer.page, left).count(), 0);
  };
  stage = 'late draft after switch';
  const mixed = await pair([p.id, q.id]);
  await hold(
    mixed.page,
    'draft',
    () => conversation(mixed.page, left).click(),
    async () => {
      await mixed.page.locator('.project').click();
      const choices = mixed.page.locator('dialog button');
      const destination = choices.filter({ hasText: 'lab · 同名目录 2' });
      const projectButton = kit
        ? destination.or(choices.filter({ hasText: q.id.slice(0, 10) }))
        : destination;
      await projectButton.click();
      await enter(mixed.page, right, '');
    },
  );
  assert.equal(await input(mixed.page).inputValue(), '');
  assert.equal(await conversation(mixed.page, left).count(), 0);
  // Drain earlier reads on both views before changing the trust revision.
  const idle = (page) =>
    page.waitForResponse((r) => action(r.request()) === 'events' && r.request().headers().prefer && r.ok());
  await Promise.all([idle(mixed.page), idle(old.page)]);
  const masked = kit
    ? new RegExp('^(?:历史会话 · |… ' + (await (await open(a)).conversations.list())[0].id.slice(0, 8) + '$)')
    : /^历史会话 · /;
  stage = 'renew while old read held';
  let fresh;
  const renew = async () => {
    await (await open(a)).trust(false);
    await (await open(a)).trust(true);
    const next = await web.register(a);
    assert.equal(next.id, p.id);
    return next.trust;
  };
  await hold(
    old.page,
    'events',
    () => {},
    async () => {
      assert.equal(await renew(), p.trust + 2);
      stage = 'fresh pair';
      fresh = await pair([p.id]);
      stage = 'fresh draft';
      await enter(fresh.page, masked, '');
    },
  );
  stage = 'old lock after renew';
  await checkLock(old.page);
  assert(!old.live() && fresh.live());
  await checkPeer();
  stage = 'pair after old read';
  const extra = await pair([p.id], observe);
  const renewal = { newPair: !!extra, mixedRetained: mixed.live(), freshRetained: fresh.live() };
  if (!observe) await checkLock(mixed.page);
  else if (mixed.live()) mixed.revoke();
  // Re-establish identical starting conditions even on a kit where the
  // preceding late request removed the project from the launcher.
  await web.register(a);
  const second = extra ?? (await pair([p.id]));
  await enter(second.page, masked, '');
  await save(fresh.page, 'Before root change');
  await Promise.all([idle(fresh.page), idle(second.page)]);
  stage = 'replace physical root';
  const moved = join(base, 'moved');
  const denial = fresh.page.waitForResponse((r) => action(r.request()) === 'events' && r.status() >= 400);
  renameSync(a, moved);
  mkdirSync(a);
  let replacement;
  try {
    const result = await (await denial).json();
    assert(!result.ok && !('result' in result));
    await fresh.page.locator('.curtain,.pairbox').first().waitFor();
    replacement = { error: result.error, retained: fresh.live(), secondRetained: second.live() };
    await checkPeer();
  } finally {
    renameSync(a, join(base, 'replacement'));
    renameSync(moved, a);
  }
  stage = 'restore physical root';
  if (replacement.retained) await fresh.page.locator('.curtain').waitFor({ state: 'hidden' });
  else await checkLock(fresh.page);
  replacement.draftVisibleAfterRestore =
    (await input(fresh.page).count()) > 0 && (await input(fresh.page).inputValue()) === 'Before root change';
  if (!observe) {
    assert.deepEqual(renewal, { newPair: true, mixedRetained: false, freshRetained: true });
    assert.deepEqual(replacement, {
      error: 'LOCKED',
      retained: false,
      secondRetained: false,
      draftVisibleAfterRestore: false,
    });
    await checkLock(second.page);
  } else {
    // Old kits can still have live polls. End the observation before the
    // separate explicit revocation and empty-draft control.
    for (const tab of [fresh, second]) {
      if (tab.live()) tab.revoke();
      await checkLock(tab.page);
    }
  }
  stage = 'revoke and explicitly renew';
  assert.equal(await renew(), p.trust + 4);
  const last = await pair([p.id]);
  await enter(last.page, masked, '');
  await checkPeer();
  await save(peer.page, 'B saved');
  const verifyPeer = await pair([q.id]);
  await enter(verifyPeer.page, right, 'B saved');
  for (const [path, project] of [
    [a, p],
    [b, q],
  ]) {
    assert.equal((await (await open(path)).conversations.list()).length, 1);
    assert.equal((await client.call('usage.get', { project: project.id })).requests, 0);
  }
  assert.deepEqual(writes, ['save', 'save', 'save']);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      platform,
      source: label ?? 'workspace',
      observe,
      engine,
      browser: browser.version(),
      lateDraftExcluded: true,
      renewal,
      replacement,
      emptyAfterRevoke: true,
      peerSaved: true,
      writes: writes.length,
      modelRequests: 0,
    }),
  );
} catch (e) {
  console.error('E02 stage', stage, 'failed', e.name, errors, e.stack?.match(/web-project-scope.mjs:\d+/g));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 4 });
}

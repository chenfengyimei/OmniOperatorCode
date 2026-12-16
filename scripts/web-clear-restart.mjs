// E03 / WF18. Two real browser writes, one rejected and one accepted.
// Cut only the synthetic gateway's replies and never reissue either request.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { watchWorkbench } from '../tests/web/bidi.ts';
import { verifyKit } from './product-integrity.mjs';

for (const name of [
  'OPENCODE_GO_API_KEY',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
  'OMNICODE_HOME',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[name];
const args = process.argv.slice(2);
const moz = args[0] === '--moz-firefox';
if (moz) args.shift();
const [label, directory] = args;
assert(args.length === 2 && /^R[1-9]\d*$/.test(label) && Number(label.slice(1)) >= 32);
const platform = process.platform + '-' + process.arch;
const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
if (moz) assert(engine === 'firefox' && process.env.OMNI_WEB_EXECUTABLE);
const kit = realpathSync(directory);
const pin = JSON.parse(readFileSync(new URL('../docs/acceptance/web-candidate.json', import.meta.url)))
  .builds[label][platform];
assert(pin.manifestSha256);
verifyKit(kit, pin.manifestSha256);
const prefix = join(kit, 'lib/node_modules/@omnioperator');
const assets = join(prefix, 'omnicode/dist/web');
assert.equal(JSON.parse(readFileSync(join(assets, 'manifest.json'))).build, pin.web);
const pkg = (name, file = 'index') => import(pathToFileURL(join(prefix, name, 'dist', file + '.js')).href);
const { startDaemon } = await pkg('product-daemon');
const { startWeb } = await pkg('web-gateway');
const { connect } = await pkg('product-sdk');
const { workbench } = await pkg('product-sdk', 'workbench-v1');
const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-clear-')));
const path = join(base, 'synthetic'),
  root = join(base, 'state');
const btn = (page, name) => page.getByRole('button', { name, exact: true });
const trials = [],
  receipts = [],
  repeats = [],
  errors = [];
let browser,
  stage = 'setup',
  identity,
  original,
  cursor,
  lastGeneration;
async function visit(round) {
  const writer = round === 0;
  let client, web, watch, page, code, armed;
  const daemon = await startDaemon(root);
  const writes = [],
    lookups = [],
    previews = [];
  try {
    client = await connect({ root, start: false });
    const p = await client.projects.open({ path });
    const project = p.id,
      trust = writer ? (await p.trust(true)).revision : p.info.revision;
    if (writer) identity = { project, trust };
    assert.deepEqual({ project, trust }, identity);
    const { generation } = await workbench({ project, trust, generation: 0, body: { action: 'open' } }, root);
    if (!writer) assert(generation > lastGeneration);
    lastGeneration = generation;
    const call = (body) => workbench({ project, trust, generation, body }, root);
    if (writer) {
      for (const title of ['Peer save', 'Confirmed']) {
        const row = await p.conversations.create({ title });
        await call({ action: 'save', key: randomUUID(), session: row.id, revision: 0, text: title });
        trials.push({ session: row.id, title });
      }
    }
    web = await startWeb({
      root,
      assets,
      notice(v) {
        code = v;
      },
    });
    await web.register(path);
    watch = watchWorkbench(web.origin, ({ packet, drop }) => {
      const { body } = packet;
      if (body.action === 'lookup') lookups.push(body.intent);
      if (body.action === 'clearPreview') previews.push(body.session);
      if (!body.key) return;
      writes.push(body.action);
      const target = armed;
      armed = undefined;
      if (!writer || !target || body.action !== 'clearSession' || body.session !== target.session) {
        errors.push('unexpected write');
        throw Error('UNAVAILABLE');
      }
      target.key = body.key;
      drop((reply) => {
        target.correlated = target.conflict
          ? reply.ok === false && reply.error === 'CONFLICT'
          : reply.ok === true && reply.result.id === body.session && reply.result.state === 'cleared';
      }, target.closed.resolve);
    });
    const width = round === 1 ? 320 : 1420;
    page = await browser.newPage({
      locale: 'zh-CN',
      viewport: { width, height: width === 320 ? 480 : 850 },
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(9000);
    page.on('pageerror', () => errors.push('page error'));
    await page.route('**/*', (r) => {
      if (new URL(r.request().url()).origin === web.origin) return r.continue();
      errors.push('foreign origin');
      return r.abort();
    });
    stage = 'pair ' + round;
    await page.goto(web.origin);
    const pairing = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pairing.waitFor();
    assert(code && (await pairing.textContent()) === code);
    if (round === 2) await btn(page, 'EN').click();
    web.allow(code, writer ? 'chat' : 'read', [project]);
    if (writer) {
      for (const [i, trial] of trials.entries()) {
        const { session, title } = trial;
        stage = 'clear ' + i;
        await page.locator('.sessions').getByTitle(title, { exact: true }).click();
        await btn(page, '保存草稿').and(page.locator(':enabled')).waitFor();
        assert.equal(await page.locator('.composer textarea').inputValue(), title);
        await btn(page.locator('.tools'), '清除').click();
        const dialog = page.getByRole('dialog');
        const confirm = btn(dialog, '清除').and(page.locator(':enabled'));
        await confirm.waitFor();
        assert((await dialog.getByRole('status').textContent()).includes('已保存草稿修订 1'));
        if (!i)
          await call({ action: 'save', session, revision: 1, text: 'changed elsewhere', key: randomUUID() });
        armed = { session, conflict: !i, closed: Promise.withResolvers() };
        const cut = armed;
        await confirm.click();
        assert(await Promise.race([cut.closed.promise, delay(9000, false, { ref: false })]));
        assert(cut.correlated && cut.key);
        await page.getByTestId('command-receipt').locator('code').filter({ hasText: cut.key }).waitFor();
        const { intent } = await call({ action: 'lookup', intent: cut.key });
        assert.equal(intent.action, 'clearSession');
        assert.equal(intent.reference, session);
        assert.equal(intent.state, i ? 'accepted' : 'declined');
        if (i) assert.equal(intent.revision, 2);
        else assert.equal(intent.reason, 'CONFLICT');
        receipts.push(intent);
      }
      assert.deepEqual(
        previews,
        trials.map((t) => t.session),
      );
      assert.deepEqual(lookups, []);
      assert.deepEqual(writes, ['clearSession', 'clearSession']);
      assert.notEqual(receipts[0].key, receipts[1].key);
    } else {
      stage = 'read-only recovery ' + round;
      if (width === 320) await btn(page, 'Menu').click();
      await btn(page, round === 2 ? 'Recovery' : '核查与恢复').click();
      for (const r of receipts) {
        await page
          .locator('main section.contents button.nav')
          .filter({ hasText: r.key.slice(0, 10) })
          .click();
        const detail = page.getByTestId('intent-detail').locator('dl');
        for (const value of [r.key, r.reference, r.hash, r.action, ...(r.reason ? [r.reason] : [])])
          await detail.getByText(value, { exact: true }).first().waitFor();
        assert.deepEqual((await call({ action: 'lookup', intent: r.key })).intent, r);
      }
      assert.deepEqual(
        lookups,
        receipts.map((r) => r.key),
      );
      assert.deepEqual(writes, []);
    }
    stage = 'effects ' + round;
    const state = await p.conversations.list();
    assert.equal(state.length, 2);
    for (const [i, trial] of trials.entries()) {
      const c = state.find((c) => c.id === trial.session);
      assert.deepEqual([c.state, c.revision], i ? ['cleared', 2] : ['open', 1]);
      const draft = call({ action: 'draft', session: trial.session });
      if (i) await assert.rejects(draft, /DENIED/);
      else {
        const v = await draft;
        assert.deepEqual([v.revision, v.text], [2, 'changed elsewhere']);
      }
    }
    const events = await call({ action: 'events', after: 0 });
    const recent = await call({ action: 'recent', after: 0 });
    assert.equal(recent.total, 5);
    if (writer) {
      original = recent;
      cursor = events.cursor;
    }
    assert.deepEqual(recent, original);
    assert.equal(events.cursor, cursor);
    assert.equal((await client.call('usage.get', { project })).requests, 0);
    for (const repeat of watch.repeats)
      assert.deepEqual(repeat, { samePacket: true, error: 'DENIED', accepted: 'unknown' });
    repeats.push(...watch.repeats);
    return {
      round,
      width,
      mode: writer ? 'chat' : 'read',
      writes: writes.length,
      lookups: lookups.length,
      previews: previews.length,
      unchanged: true,
      retainedRevision: 2,
      clearedRevision: 2,
      entries: recent.total,
    };
  } finally {
    await page?.close();
    watch?.close();
    await web?.close();
    client?.close();
    await daemon.close();
  }
}
try {
  mkdirSync(path);
  browser = await { chromium, firefox, webkit }[engine].launch({
    headless: true,
    executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
    ...(moz && { channel: 'moz-firefox', args: ['--no-remote'] }),
  });
  const rounds = [];
  for (let i = 0; i < 3; i++) rounds.push(await visit(i));
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      label,
      platform,
      engine,
      browser: browser.version(),
      ...(moz && { channel: 'moz-firefox' }),
      build: pin.web,
      manifest: pin.manifestSha256,
      rounds,
      repeats,
      lost: receipts.map((r) => r.state),
      requests: 0,
      externalModel: false,
    }),
  );
} catch (e) {
  console.error('WB08', stage, errors, e.name, e.stack?.match(/web-clear-restart.mjs:\d+/g));
  process.exitCode = 1;
} finally {
  await browser?.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 4 });
}

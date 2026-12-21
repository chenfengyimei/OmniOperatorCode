// WB05 read-only UI. A separate trusted fixture seeds the intent journal.
// Hold only signed read replies, never reissue a business action.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { recoveryReads } from './web-bidi-faults.mjs';

for (const k of [
  'OPENCODE_GO_API_KEY',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNICODE_HOME',
])
  delete process.env[k];
const args = process.argv.slice(2);
const observe = args.includes('--observe');
const tickets = args.includes('--ticket-history');
const moz = args.includes('--moz-firefox');
const directory = args.find((a) => !['--observe', '--ticket-history', '--moz-firefox'].includes(a));
const kit = directory && realpathSync(directory);
const base = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (name, entry = 'index') =>
  import(
    kit
      ? pathToFileURL(join(base, name, 'dist', entry + '.js')).href
      : '@omnioperator/' + name + (entry === 'index' ? '' : '/' + entry)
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
  headless: true,
  ...(moz && { channel: 'moz-firefox', args: ['--no-remote'] }),
  executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
});
const results = [];
try {
  const history = tickets && (await import('./web-ticket-history.mjs')).historyTrial;
  for (const width of [320, 1420])
    for (const en of [false, true]) {
      if (history)
        results.push(await history({ browser, assets, pkg, observe, width, en, moz, packaged: !!kit }));
      else await trial(width, en);
    }
  assert.equal(results.length, 4, 'Incomplete recovery checks');
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      engine,
      browser: browser.version(),
      ...(moz && { channel: 'moz-firefox', faultsAt: 'temporary gateway' }),
      packaged: !!kit,
      observe,
      build: JSON.parse(readFileSync(join(assets, 'manifest.json'))).build,
      results,
      externalModel: false,
    }),
  );
} finally {
  await browser.close();
}

async function trial(width, en) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'wb-recent-')));
  const root = join(temp, 'state'),
    path = join(temp, 'project');
  const info = { width, language: en ? 'en' : 'zh' };
  let daemon,
    client,
    web,
    code,
    ctx,
    stage = 'seed',
    cut,
    held,
    monitor;
  const errors = [],
    pages = [],
    lookups = [];
  let writes = 0;
  try {
    mkdirSync(path);
    daemon = await startDaemon(root);
    client = await connect({ root, start: false });
    const p = await client.projects.open({ path });
    const trust = (await p.trust(true)).revision;
    const setup = (body, generation = 0) => workbench({ project: p.id, trust, generation, body }, root);
    const { generation } = await setup({ action: 'open' });
    const call = (body) => setup(body, generation);
    const first = randomUUID();
    const { id: session } = await call({ action: 'create', title: 'Read-only recovery', key: first });
    for (let revision = 0; revision < 33; revision++) {
      const saved = await call({
        action: 'save',
        session,
        revision,
        key: randomUUID(),
        text: 'Fixture ' + revision,
      });
      assert.equal(saved.revision, revision + 1);
    }
    await assert.rejects(
      call({ action: 'save', session, revision: 0, key: randomUUID(), text: 'Conflict' }),
      /CONFLICT/,
    );
    const head = await call({ action: 'recent', after: 0 });
    assert(head.total === 35 && head.next === 32 && head.items.length === 32 && !head.tickets.length);
    const tail = await call({ action: 'recent', after: head.next });
    assert(tail.items.length === 3 && tail.next === null && tail.items.at(-1).key === first);
    const [refused, a, b] = head.items;
    assert(refused.state === 'declined' && a.state === 'accepted' && b.state === 'accepted');
    web = await startWeb({
      root,
      assets,
      notice: (v) => {
        code = v;
      },
    });
    await web.register(path);
    ctx = await browser.newContext({
      locale: 'zh-CN',
      serviceWorkers: 'block',
      viewport: { width, height: width === 320 ? 480 : 850 },
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(7000);
    page.on('pageerror', () => errors.push('page'));
    page.on('popup', () => errors.push('popup'));
    monitor = await recoveryReads(
      ctx,
      web.origin,
      moz,
      async (body) => {
        if (body.action === 'recent') pages.push(body.after);
        else if (body.action === 'lookup') lookups.push(body.intent);
        else return;
        const plan = cut;
        if (
          !plan ||
          body.action !== plan.action ||
          (body.action === 'recent' ? body.after : body.intent) !== plan.match
        )
          return;
        cut = undefined;
        if (plan.kind === 'insert') {
          held.received.resolve(true);
          await held.release.promise;
          return;
        }
        return async ({ result: r }) => {
          if (plan.kind === 'hold') {
            held.received.resolve(true);
            await held.release.promise;
            return;
          }
          switch (plan.kind) {
            case 'other':
              r.intent = structuredClone(a);
              break;
            case 'empty':
              r.intent = null;
              break;
            case 'wrong-action':
              r.intent.action = 'create';
              break;
            case 'wrong-hash':
              r.intent.hash = '0'.repeat(64);
              break;
            case 'wrong-revision':
              r.intent.revision++;
              break;
            case 'wrong-state':
              r.intent.state = 'declined';
              break;
            case 'wrong-trust':
              r.intent.trust++;
              break;
            case 'wrong-date':
              r.intent.at++;
              break;
            case 'stale-page':
              r.total++;
              break;
            case 'duplicate-page':
              r.items[0] = a;
              break;
            default:
              throw Error('unexpected probe');
          }
        };
      },
      (write) => {
        if (write) writes++;
        errors.push('route');
        held?.received.resolve(false);
      },
    );
    const frames = () =>
      page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const button = (name) => page.getByRole('button', { name, exact: true });
    const panel = page.locator('main section.contents');
    const rows = panel.locator('button.nav');
    let legacyLabels = false;
    const row = (key) =>
      legacyLabels
        ? rows.filter({ hasText: key.slice(0, 10) })
        : rows.and(panel.locator('[data-intent="' + key + '"]'));
    const detail = (key) =>
      legacyLabels
        ? panel.locator('dl').getByText(key, { exact: true }).first()
        : panel.locator('.receipt-result[data-intent="' + key + '"]');
    const next = button(en ? 'Older operations' : '较早操作');
    const prev = button(en ? 'Newer operations' : '较新操作');
    const response = (action, key) => page.waitForResponse((r) => monitor.matches(r, action, key));
    const check = async (key, trigger = () => row(key).click()) => {
      const [r] = await Promise.all([response('lookup', key), trigger()]);
      await r.finished();
      await frames();
    };
    const hold = async (key) => {
      held = { received: Promise.withResolvers(), release: Promise.withResolvers() };
      cut = { action: 'lookup', match: key, kind: 'hold' };
      await row(key).click();
      assert(await Promise.race([held.received.promise, delay(7500, false, { ref: false })]));
    };
    stage = 'pair';
    await page.goto(web.origin);
    const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pin.waitFor();
    assert(code && (await pin.textContent()) === code);
    if (en) await button('EN').click();
    web.allow(code, 'read', [p.id]);
    if (width === 320) await button('Menu').click();
    await button(en ? 'Recovery' : '核查与恢复').click();
    await rows.first().waitFor();
    legacyLabels = !!kit && !(await rows.first().getAttribute('data-intent'));
    await row(a.key).waitFor();
    assert.equal(await rows.count(), 32);
    const canPage = await next.isVisible();
    stage = 'reverse-order';
    await hold(a.key);
    await check(b.key);
    await detail(b.key).waitFor();
    await check(a.key, () => held.release.resolve());
    const lateReplaced = await detail(a.key).isVisible();
    if (!observe) assert(!lateReplaced && (await detail(b.key).isVisible()));
    stage = 'wrong-key';
    cut = { kind: 'other', action: 'lookup', match: b.key };
    await check(b.key);
    const wrongShown = await detail(a.key).isVisible();
    const result = { ...info, canPage, lateReplaced, wrongShown };
    if (!observe) {
      const unavailable = panel.getByTestId('intent-unconfirmed');
      assert(canPage && !wrongShown);
      await unavailable.waitFor();
      assert(await row(b.key).locator('[data-state="review"]').isVisible());
      assert.equal(
        await panel
          .getByTestId('intent-detail')
          .locator(legacyLabels ? 'dl' : '.receipt-result')
          .count(),
        0,
      );
      for (const kind of [
        'empty',
        'wrong-action',
        'wrong-hash',
        'wrong-revision',
        'wrong-state',
        'wrong-trust',
        'wrong-date',
      ]) {
        stage = kind;
        cut = { kind, action: 'lookup', match: b.key };
        await check(b.key);
        assert(!cut);
        await unavailable.waitFor();
        assert.equal(
          await panel
            .getByTestId('intent-detail')
            .locator(legacyLabels ? 'dl' : '.receipt-result')
            .count(),
          0,
        );
      }
      stage = 'same-key';
      await hold(b.key);
      cut = { kind: 'empty', action: 'lookup', match: b.key };
      await check(b.key);
      await unavailable.waitFor();
      await check(b.key, () => held.release.resolve());
      assert(await unavailable.isVisible());
      assert(!(await detail(b.key).isVisible()));
      stage = 'real-replies';
      await check(b.key);
      await detail(b.key).waitFor();
      await check(refused.key);
      await detail(refused.key).waitFor();
      if (legacyLabels) assert(await panel.getByText('CONFLICT', { exact: true }).isVisible());
      else {
        assert.equal(await detail(refused.key).getAttribute('data-reason'), 'CONFLICT');
        assert(!(await panel.textContent()).includes(refused.key.slice(0, 10)));
      }
      stage = 'page-changed';
      for (const kind of ['stale-page', 'duplicate-page']) {
        cut = { action: 'recent', match: 32, kind };
        await Promise.all([response('recent', 32), next.click()]);
        await panel.getByTestId('recent-changed').waitFor();
        assert.equal(await row(first).count(), 0);
      }
      stage = 'page-away';
      await hold(a.key);
      await next.focus();
      await page.keyboard.press('Enter');
      await row(first).waitFor();
      assert(
        await panel.locator('#recent-title').evaluate((el) => {
          const box = el.getBoundingClientRect();
          return el === document.activeElement && box.top >= 0 && box.bottom <= innerHeight;
        }),
      );
      assert.equal(await rows.count(), 3);
      await check(first, () => row(first).press('Enter'));
      await detail(first).waitFor();
      await check(a.key, () => held.release.resolve());
      assert(!(await detail(a.key).isVisible()) && (await detail(first).isVisible()));
      assert.equal(
        await panel.evaluate(
          (el) => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      stage = 'return';
      await prev.click();
      await row(b.key).waitFor();
      assert.equal(await rows.count(), 32);
      assert.equal(await detail(first).count(), 0);
      result.oldestVerified = true;
      result.mismatchesBlocked = 8;
      result.sameKeyKept = true;
      result.keyboardFocus = true;
      result.changedPageBlocked = true;
      result.repeatedRowBlocked = true;
      result.pageKept = true;
    }
    assert(!cut && writes === 0 && errors.length === 0);
    assert.deepEqual(await call({ action: 'recent', after: 0 }), head);
    assert.deepEqual(await call({ action: 'recent', after: 32 }), tail);
    if (!observe) {
      // The second client records a new refusal without changing the draft
      // or emitting a business event. Let the browser read the real new page.
      stage = 'concurrent-insert';
      held = { received: Promise.withResolvers(), release: Promise.withResolvers() };
      cut = { action: 'recent', match: 32, kind: 'insert' };
      await next.click();
      assert(await Promise.race([held.received.promise, delay(7500, false, { ref: false })]));
      const extra = randomUUID();
      await assert.rejects(
        call({ action: 'save', session, revision: 0, key: extra, text: 'Concurrent conflict' }),
        /CONFLICT/,
      );
      const changed = await call({ action: 'recent', after: 0 });
      assert(changed.total === 36 && changed.items[0].key === extra && changed.items[0].state === 'declined');
      held.release.resolve();
      await panel.getByTestId('recent-changed').waitFor();
      assert.equal(await row(first).count(), 0);
      await button(en ? 'Refresh list' : '刷新列表').click();
      await row(extra).waitFor();
      await next.click();
      await row(first).waitFor();
      assert.equal(await rows.count(), 4);
      await check(first);
      await detail(first).waitFor();
      assert.deepEqual(await call({ action: 'recent', after: 0 }), changed);
      assert.equal((await call({ action: 'draft', session })).revision, 33);
      assert(!cut && !writes && errors.length === 0);
      result.concurrentInsert = true;
    }
    assert.equal((await client.call('usage.get', { project: p.id })).requests, 0);
    assert.equal((await p.approvals()).length, 0);
    assert.equal((await client.call('runs.list', { project: p.id })).length, 0);
    web.revoke();
    await page.getByText(en ? 'Connection locked' : '连接已锁定').waitFor();
    assert.equal(await rows.count(), 0);
    results.push({ ...result, lookups: lookups.length, pages, writes, modelRequests: 0, revoked: true });
  } catch (e) {
    console.error(
      JSON.stringify({
        ...info,
        stage,
        line: Number(e.stack?.match(/web-recent\.mjs:(\d+)/)?.[1]) || null,
        error: e.name,
        errors,
        pages,
        writes,
        lookups: lookups.length,
      }),
    );
  } finally {
    held?.release.resolve();
    monitor?.close();
    await ctx?.close();
    await web?.close();
    client?.close();
    await daemon?.close();
    rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  }
}

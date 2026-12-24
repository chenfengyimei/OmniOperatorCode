// WB05, WB08, WB09. Delay or lose only synthetic browser replies. The real
// host receives at most one copy of each planned action, even in observation.
import { sessionAction, sessionActionEnabled } from './web-session-actions.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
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
const args = process.argv.slice(2);
const observe = args.includes('--observe');
const directory = args.find((a) => !a.startsWith('--'));
assert(!observe || directory, 'Use a packaged candidate for observation');
const kit = directory && realpathSync(directory);
const legacy =
  kit && !JSON.parse(readFileSync(join(kit, 'BUILD.json'))).inputs['product/web/1.6.0.lock.json'];
const clearAction = legacy ? 'change' : 'clearSession';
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
  for (const width of [320, 1420]) for (const en of [false, true]) results.push(await trial(width, en));
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      engine,
      browser: browser.version(),
      build: JSON.parse(readFileSync(join(assets, 'manifest.json'))).build,
      packaged: !!kit,
      observe,
      results,
      externalModel: false,
    }),
  );
} finally {
  await browser.close();
}

async function trial(width, en) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wb-command-')));
  const path = join(dir, 'project'),
    root = join(dir, 'state');
  const release = Promise.withResolvers(),
    arrived = Promise.withResolvers();
  const errors = [],
    outcomes = [];
  let calls = 0,
    daemon,
    client,
    web,
    page,
    code,
    cut,
    stage = 'setup';
  const model = createServer(async (req, res) => {
    assert.equal(req.url, '/v1/chat/completions');
    req.resume();
    calls++;
    arrived.resolve();
    await release.promise;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const item of [
      { choices: [{ index: 0, delta: { content: 'Ready' }, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } },
    ])
      res.write('data: ' + JSON.stringify(item) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  const bounded = (promise) => Promise.race([promise, delay(9000, null, { ref: false })]);
  try {
    mkdirSync(path);
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    daemon = await startDaemon(root);
    client = await connect({ root, start: false });
    const p = await client.projects.open({ path });
    await p.trust(true);
    await client.call('model.set', {
      project: p.id,
      key: 'local',
      provider: 'local',
      model: 'local',
      endpoint: 'http://127.0.0.1:' + model.address().port + '/v1',
      revision: 0,
      tokens: 100000,
      cost: 100000,
      rate: 1000000,
    });
    const session = await p.conversations.create({ title: 'Conversation A' });
    const queue = await p.conversations.create({ title: 'Queue B' });
    const trust = (await p.status()).revision;
    const query = (body, generation) => workbench({ project: p.id, trust, generation, body }, root);
    const { generation } = await query({ action: 'open' }, 0);
    web = await startWeb({
      root,
      assets,
      notice: (v) => {
        code = v;
      },
    });
    await web.register(path);
    page = await browser.newPage({
      viewport: { width, height: width === 320 ? 480 : 850 },
      locale: 'zh-CN',
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(8000);
    page.on('pageerror', () => errors.push('page error'));
    const probes = ['empty', 'wrong-key', 'wrong-action', 'wrong-target', 'checking', 'stale'];
    async function handle(route) {
      const req = route.request();
      assert.equal(new URL(req.url()).origin, web.origin);
      if (req.method() !== 'POST') return route.continue();
      const { body, request } = req.postDataJSON();
      const send = (json) => route.fulfill({ json: { request, ...json } });
      if (body.action === 'lookup') {
        assert(cut && cut.key === body.intent);
        const probe = cut.probes[cut.lookups++];
        if (!probe) return route.continue();
        const intent =
          probe === 'empty'
            ? null
            : {
                key: probe === 'wrong-key' ? randomUUID() : cut.key,
                action: probe === 'wrong-action' ? 'create' : cut.action,
                reference: probe === 'wrong-target' ? randomUUID() : cut.target,
                state: probe === 'checking' ? 'checking' : 'accepted',
                revision: cut.base + (probe === 'stale' ? 0 : 1),
              };
        return send({ ok: true, result: { intent } });
      }
      if (!body.key) return route.continue();
      const run = body.action === 'control';
      const step = cut;
      const command = run ? body.command : body.action === 'clearSession' ? 'clear' : body.state;
      assert(step && step.action === body.action && step.command === command);
      assert.equal(step.target, run ? body.run : body.session);
      step.attempts++;
      step.key ??= body.key;
      if (step.attempts > 1 || step.fault === 'no')
        return send({ ok: false, accepted: 'no', error: 'UNAVAILABLE' });
      step.base = body.revision;
      step.started.resolve(true);
      await step.forward.promise;
      const reply = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 8000 });
      try {
        const value = await reply.json();
        if (step.fault === 'declined') assert(!value.ok && value.error === 'CONFLICT');
        else assert(value.ok && value.result.id === step.target);
        step.finished.resolve(true);
        if (step.fault === 'late') await step.resume.promise;
        if (step.fault === 'wrong')
          return await send({ ok: true, result: { ...value.result, id: randomUUID() } });
        if (step.fault === 'lost' || step.fault === 'declined') return await route.abort('connectionreset');
        return await route.fulfill({ response: reply });
      } finally {
        await reply.dispose();
      }
    }
    await page.route('**/*', (r) =>
      handle(r).catch(async () => {
        errors.push('route failed');
        cut?.finished.resolve(false);
        await r.abort().catch(() => {});
      }),
    );
    const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
    const button = (name) => btn(page, name);
    const resolveAction = (control) => (typeof control === 'string' ? sessionAction(page, control) : control);
    const enabled = (control) =>
      typeof control === 'string' ? sessionActionEnabled(page, control) : control.isEnabled();
    const open = async (name, archived = false) => {
      if (width === 320) await button('Menu').click();
      const rail = page.locator('.rail');
      const toggle = rail.locator('.label button');
      const current = await toggle.textContent();
      if ((current === (en ? 'Recent' : '最近')) !== archived) await toggle.click();
      await rail.getByTitle(name, { exact: true }).click();
      await page.locator('.session-trigger, .feed .tools').first().waitFor();
    };
    const frames = () =>
      page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const notice = page.getByTestId('command-receipt');
    await page.goto(web.origin);
    const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pin.waitFor();
    assert(code && (await pin.textContent()) === code);
    if (en) {
      await button('EN').click();
      await button('中文').waitFor();
    }
    web.allow(code, 'chat', [p.id]);
    await page.locator('.shell main:not([inert])').waitFor();
    async function perform(action, command, target, trigger, peer, fault = 'lost', remount) {
      stage = action + '-' + command + '-' + fault;
      const step = {
        action,
        command,
        target,
        fault,
        attempts: 0,
        lookups: 0,
        probes,
        started: Promise.withResolvers(),
        finished: Promise.withResolvers(),
        forward: Promise.withResolvers(),
        resume: Promise.withResolvers(),
      };
      cut = step;
      const targetButton = await resolveAction(trigger);
      await targetButton.and(page.locator(':enabled')).waitFor();
      await targetButton.evaluate((el) => {
        el.click();
        el.click();
      });
      if (fault === 'no') {
        await page.getByRole('alert').waitFor();
        await frames();
        assert.equal(await notice.count(), 0);
        assert.equal(step.attempts, 1);
        assert.equal((await query({ action: 'lookup', intent: step.key }, generation)).intent, null);
        assert(await enabled(trigger));
        await button('Dismiss').click();
        outcomes.push({ action, command, fault, attempts: 1, lookups: 0 });
        return;
      }
      assert(await bounded(step.started.promise));
      await frames();
      const locked = !(await enabled(peer));
      if (action === 'control' && !observe) {
        assert(!(await enabled(clear)));
        assert(await headCancel.isEnabled());
      }
      step.forward.resolve();
      assert(await bounded(step.finished.promise));
      if (fault === 'late') {
        stage = 'switch-during-archive';
        await remount();
        stage = 'archive-reply';
      }
      const destination = page.url();
      const refreshed =
        fault === 'late'
          ? page.waitForResponse(
              (r) => r.request().method() === 'POST' && r.request().postDataJSON().body.action === 'snapshot',
            )
          : undefined;
      step.resume.resolve();
      const { intent } = await query({ action: 'lookup', intent: step.key }, generation);
      assert(intent.action === action && intent.key === step.key);
      if (fault === 'declined') {
        assert(intent.state === 'declined' && intent.reason === 'CONFLICT');
        assert.equal(intent.reference, action === 'clearSession' ? target : undefined);
      } else {
        assert(intent.state === 'accepted' && intent.reference === target);
        assert.equal(intent.revision, step.base + 1);
      }
      await frames();
      if (observe) {
        await page.getByRole('alert').waitFor();
        outcomes.push({
          action,
          command,
          fault,
          attempts: step.attempts,
          locked,
          receipt: await notice.count(),
          hostRevisionDelta: intent.revision - step.base,
        });
        await button('Dismiss').click();
        return;
      }
      assert(locked, 'Conflicting control still enabled');
      if (fault === 'late') {
        await refreshed;
        await frames();
        assert.equal(page.url(), destination);
        assert(await row.isVisible());
        assert.equal(await notice.count(), 0);
      } else if (fault === 'pass') {
        assert.equal(await notice.count(), 0);
      } else {
        await notice.waitFor();
        if (remount) await remount();
        const original = async () =>
          (await notice.getAttribute('data-intent')) ?? (kit && (await notice.locator('code').textContent()));
        assert.equal(await original(), step.key);
        if (action === 'control') assert(!(await enabled(clear)));
        if (fault === 'declined') assert(!(await enabled(peer)));
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const inspect = notice.getByRole('button');
        for (const probe of probes) {
          await inspect.click();
          await notice.locator('button:enabled').waitFor();
          assert.equal(await original(), step.key, probe);
          if (action === 'control') assert(!(await enabled(clear)));
        }
        await inspect.click();
        await notice.waitFor({ state: 'detached' });
        assert.equal(step.lookups, probes.length + 1);
        if (fault === 'declined') {
          await page.getByRole('alert').waitFor();
          await button('Dismiss').click();
          assert(await enabled(peer));
        }
      }
      assert.equal(step.attempts, 1);
      outcomes.push({
        action,
        command,
        fault,
        attempts: step.attempts,
        locked,
        lookups: step.lookups,
        hostRevisionDelta: fault === 'declined' ? 0 : intent.revision - step.base,
      });
    }
    const archive = en ? 'Archive' : '归档',
      restore = en ? 'Restore' : '恢复',
      clear = en ? 'Clear' : '清除';
    let otherDraftLoading = false;
    await open('Conversation A');
    if (!observe) await perform('change', 'archive', session.id, archive, clear, 'no');
    await perform('change', 'archive', session.id, archive, clear, 'lost', async () => {
      await open('Queue B');
      assert(await enabled(archive));
      await open('Conversation A', true);
      assert(!(await enabled(restore)));
    });
    assert.equal((await session.get()).state, 'archived');
    if (!observe) {
      await perform('change', 'resume', session.id, restore, clear, 'wrong');
      await (await sessionAction(page, archive)).and(page.locator(':enabled')).waitFor();
    }
    stage = 'queue';
    await open('Queue B');
    const submit = (text) => queue.submit({ mode: 'ask', text, requestKey: randomUUID() });
    const head = await submit('Waiting');
    await bounded(arrived.promise);
    assert.equal(calls, 1);
    const tail = await submit('Following');
    const row = page.locator('.turn').filter({ hasText: 'Following' });
    const headCancel = btn(
      page.locator('.turn').filter({ hasText: 'Waiting' }),
      en ? 'Cancel run' : '取消运行',
    );
    const pause = btn(row, en ? 'Pause' : '暂停'),
      resume = btn(row, en ? 'Resume' : '继续'),
      cancel = btn(row, en ? 'Cancel run' : '取消运行');
    if (!observe) {
      await pause.waitFor();
      await (await sessionAction(page, clear)).click();
      await perform(
        clearAction,
        'clear',
        queue.id,
        btn(page.getByRole('dialog'), en ? 'Clear' : '清除'),
        pause,
        'declined',
      );
      assert.equal((await queue.get()).state, 'open');
    }
    await perform('control', 'pause', tail.id, pause, cancel, 'lost', async () => {
      await open('Conversation A');
      // The toolbar can mount before the independent draft read. Check
      // availability against the editor's readiness, not the presence of a row.
      if (!observe && !legacy) {
        const save = button(en ? 'Save draft' : '保存草稿');
        otherDraftLoading = await save.isDisabled();
        await save.and(page.locator(':enabled')).waitFor();
      }
      assert(await enabled(clear));
      await open('Queue B');
      assert((await resume.isDisabled()) && (await cancel.isDisabled()));
    });
    assert.equal((await tail.status()).state, 'paused');
    if (!observe) {
      await perform('control', 'resume', tail.id, resume, cancel, 'wrong');
      await pause.and(page.locator(':enabled')).waitFor();
      await cancel.click();
      await perform(
        'control',
        'cancel',
        tail.id,
        btn(page.getByRole('dialog'), en ? 'Cancel run' : '取消运行'),
        pause,
      );
      assert.equal((await tail.status()).state, 'cancelled');
      assert(await enabled(clear));
      await open('Conversation A');
      await perform('change', 'archive', session.id, archive, clear, 'late', () => open('Queue B'));
      await open('Conversation A', true);
      await perform('change', 'resume', session.id, restore, clear, 'pass');
      await (await sessionAction(page, archive)).and(page.locator(':enabled')).waitFor();
      await (await sessionAction(page, clear)).click();
      await perform(
        clearAction,
        'clear',
        session.id,
        btn(page.getByRole('dialog'), en ? 'Clear' : '清除'),
        archive,
      );
      assert.equal((await session.get()).state, 'cleared');
      assert.equal(await notice.count(), 0);
    }
    assert.deepEqual(errors, []);
    release.resolve();
    assert.equal((await head.result(AbortSignal.timeout(8000))).state, 'completed');
    assert.equal(calls, 1);
    return { width, language: en ? 'en' : 'zh', outcomes, requests: calls, otherDraftLoading };
  } catch (error) {
    const line = error.stack?.match(/web-control-receipts\.mjs:(\d+)/)?.[1];
    console.error(
      JSON.stringify({ stage, width, en, errors, attempts: cut?.attempts, lookups: cut?.lookups, line }),
    );
    throw Error('Browser command trial failed');
  } finally {
    release.resolve();
    cut?.forward.resolve();
    cut?.resume.resolve();
    await page?.close();
    await web?.close();
    client?.close();
    await daemon?.close();
    model.closeAllConnections();
    model.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

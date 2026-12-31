// WB05, WB08. Inspect a saved draft independently after its message was
// accepted. Only the disposable browser loses or waits for a real reply.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { sessionAction } from './web-session-actions.mjs';
import { trialBuild } from './web-trial-build.mjs';

for (const name of [
  'OPENCODE_GO_API_KEY',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNICODE_HOME',
])
  delete process.env[name];
const observe = process.argv.includes('--observe');
const manual = process.argv.includes('--manual');
const overlap = process.argv.includes('--overlap');
const submission = process.argv.includes('--submission');
assert(Number(overlap) + Number(manual) + Number(submission) <= 1);
const directory = process.argv
  .slice(2)
  .find((s) => !['--observe', '--manual', '--overlap', '--submission'].includes(s));
const kit = directory && realpathSync(directory);
const base = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (name, file = 'index') =>
  import(
    kit
      ? pathToFileURL(join(base, name, 'dist', `${file}.js`)).href
      : `@omnioperator/${name}${file === 'index' ? '' : `/${file}`}`
  );
const { startDaemon } = await pkg('product-daemon');
const { connect } = await pkg('product-sdk');
const { workbench } = await pkg('product-sdk', 'workbench-v1');
const { startWeb } = await pkg('web-gateway');
const assets = join(base, kit ? 'omnicode' : 'cli', 'dist/web');
const { manifest, archived: archivedBuild } = trialBuild(assets, kit);
const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
const cases = ['lost', 'newer-same', 'newer-different', 'late-save'];
if (!observe)
  cases.push('wrong-session', 'missing-id', 'lost-clear', 'remount-clear', 'before-clear', 'archived');
const results = [];
let browser;
try {
  browser = await { chromium, firefox, webkit }[engine].launch({
    headless: true,
    executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
  });
  if (manual) {
    const { manualSaves } = await import('./web-manual-saves.mjs');
    for (const width of [320, 1420])
      for (const en of [false, true])
        results.push(
          await manualSaves({
            width,
            en,
            observe,
            browser,
            startDaemon,
            connect,
            workbench,
            startWeb,
            assets,
          }),
        );
  } else if (submission) {
    for (const scenario of [
      'wrong-trust',
      'wrong-hash',
      'no-revision',
      'false-decline',
      'accepted-with-reason',
    ])
      results.push(await journey(scenario));
  } else if (overlap) {
    for (const scenario of ['accepted', 'both-lost', 'newer-same', 'not-dispatched', 'missing-save'])
      results.push(await journey(scenario));
  } else for (const scenario of cases) results.push(await journey(scenario));
  const passed = results.every((r) => r.passed);
  console.log(
    JSON.stringify({
      platform: `${process.platform}-${process.arch}`,
      engine,
      browser: browser.version(),
      packaged: !!kit,
      build: manifest.build,
      observe,
      results,
      passed,
      externalModel: false,
    }),
  );
  if (!observe && !passed) process.exitCode = 1;
} catch {
  // Never log exception text, temporary paths, signed requests or page data.
  console.error(JSON.stringify({ engine, completed: results.length, error: 'draft check incomplete' }));
  process.exitCode = 1;
} finally {
  await browser?.close();
}

async function journey(scenario) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wb-draft-')));
  const root = join(dir, 'state'),
    path = join(dir, 'example');
  const late = overlap || scenario === 'late-save';
  const newer = scenario.startsWith('newer-');
  const invalid = scenario === 'wrong-session' || scenario === 'missing-id';
  const beforeClear = scenario === 'before-clear';
  const cleanup = scenario.endsWith('-clear');
  const sent = 'Saved message';
  const expected = newer ? (scenario === 'newer-same' ? sent : 'Another edit') : '';
  const answer = 'Local response';
  const stored = Promise.withResolvers();
  const release = Promise.withResolvers();
  const cleaned = Promise.withResolvers();
  const errors = [],
    saves = [],
    submissions = [],
    lookups = [];
  let calls = 0;
  const model = createServer(async (req, res) => {
    try {
      calls++;
      assert.equal(req.url, '/v1/chat/completions');
      assert(!req.headers.authorization);
      req.setEncoding('utf8');
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const input = JSON.parse(raw);
      assert(input.stream && !input.tools?.length && input.messages.at(-1).content.includes(sent));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const data of [
        { choices: [{ index: 0, delta: { content: answer }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } },
      ])
        res.write(`data: ${JSON.stringify(data)}\n\n`);
      res.end('data: [DONE]\n\n');
    } catch {
      errors.push('unexpected model input');
      res.writeHead(400).end();
    }
  });
  let daemon, client, web, context, code;
  let stage = 'setup';
  try {
    mkdirSync(path);
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    daemon = await startDaemon(root);
    client = await connect({ root, start: false });
    const project = await client.projects.open({ path });
    await project.trust(true);
    await client.call('model.set', {
      project: project.id,
      provider: 'local',
      model: 'local',
      endpoint: `http://127.0.0.1:${model.address().port}/v1`,
      key: 'local',
      revision: 0,
      tokens: 65536,
      cost: 65536,
      rate: 1000000,
    });
    const title = 'Receipt check';
    const conversation = await project.conversations.create({ title });
    const session = conversation.id;
    const trust = (await project.status()).revision;
    const other = (body, generation) => workbench({ project: project.id, trust, generation, body }, root);
    const { generation } = await other({ action: 'open' }, 0);
    const draft = () => other({ action: 'draft', session }, generation);
    const lookup = (intent) => other({ action: 'lookup', intent }, generation).then((r) => r.intent);
    web = await startWeb({
      root,
      assets,
      notice: (v) => {
        code = v;
      },
    });
    await web.register(path);
    context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', () => errors.push('page error'));
    page.on('popup', () => errors.push('unexpected window'));
    async function handle(route) {
      const req = route.request();
      if (new URL(req.url()).origin !== web.origin) throw Error('external');
      if (req.method() !== 'POST') return route.continue();
      const { body } = req.postDataJSON();
      if (body.action === 'lookup') {
        const submitFirst = scenario === 'both-lost' && !lookups.length;
        const expected = overlap
          ? submitFirst
            ? submissions[0]
            : saves[0].key
          : lookups.length && !submission
            ? saves[1].key
            : submissions[0];
        assert.equal(body.intent, expected);
        lookups.push(body.intent);
        if (submission && lookups.length === 1) {
          const reply = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 9000 });
          try {
            const data = await reply.json();
            const intent = data.result.intent;
            assert(
              data.ok &&
                intent.key === body.intent &&
                intent.state === 'accepted' &&
                intent.action === 'submit',
            );
            assert(intent.trust === trust && intent.revision === 1 && intent.reference);
            switch (scenario) {
              case 'wrong-trust':
                intent.trust++;
                break;
              case 'wrong-hash':
                intent.hash = '0'.repeat(64);
                break;
              case 'no-revision':
                delete intent.revision;
                break;
              case 'false-decline':
                intent.state = 'declined';
                intent.reason = 'CONFLICT';
                break;
              case 'accepted-with-reason':
                intent.reason = 'DENIED';
                break;
              default:
                throw Error('Unexpected scenario');
            }
            return await route.fulfill({ json: data });
          } finally {
            await reply.dispose();
          }
        }
      }
      if (!body.key) return route.continue();
      assert.equal(body.session, session);
      if (scenario === 'archived' && body.action === 'change') {
        assert.equal(body.state, 'resume');
        return route.continue();
      }
      if (body.action === 'save') {
        const first = !saves.length;
        saves.push(body);
        assert.equal(body.text, first ? sent : '');
        if (!first && beforeClear) {
          cleaned.resolve();
          return route.abort('connectionreset');
        }
        if (first && scenario === 'missing-save') {
          stored.resolve(0);
          await release.promise;
          return route.abort('connectionreset');
        }
        if (first ? !late : !cleanup) return route.continue();
      } else {
        assert.equal(body.action, 'submit');
        assert.equal(body.text, sent);
        submissions.push(body.key);
        assert.equal(submissions.length, 1);
        if (scenario === 'not-dispatched') {
          const { request } = req.postDataJSON();
          return route.fulfill({ json: { ok: false, error: 'BUDGET', accepted: 'no', request } });
        }
        if (late && scenario !== 'both-lost') return route.continue();
      }
      const reply = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 9000 });
      try {
        const value = await reply.json();
        assert(value.ok);
        if (body.action === 'submit') {
          if (!invalid) return await route.abort('connectionreset');
          assert(value.result.id && value.result.session === session);
          if (scenario === 'wrong-session') value.result.session = randomUUID();
          else delete value.result.id;
          return await route.fulfill({ response: reply, json: value });
        }
        if (cleanup) {
          assert.equal(value.result.revision, 2);
          cleaned.resolve();
          if (scenario === 'lost-clear') return await route.abort('connectionreset');
          await release.promise;
          return await route.fulfill({ response: reply });
        }
        // The first save has committed. Let the message pass it on the way
        // back to the page, without delaying or replaying the host write.
        stored.resolve(value.result.revision);
        await release.promise;
        if (overlap) return await route.abort('connectionreset');
        return await route.fulfill({ response: reply });
      } finally {
        await reply.dispose();
      }
    }
    await context.route('**/*', (route) =>
      handle(route).catch(async () => {
        errors.push('route failed');
        await route.abort().catch(() => {});
      }),
    );
    const button = (name) => page.getByRole('button', { name, exact: true });
    const input = page.getByRole('textbox', { name: '消息', exact: true });
    const check = button('按原请求核查');
    const checkClear = button('核查草稿清理');
    const isAction = (req, action) => req.method() === 'POST' && req.postDataJSON().body.action === action;
    const frames = () =>
      page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    async function response(action, trigger, match = () => true) {
      const [reply] = await Promise.all([
        page.waitForResponse((r) => isAction(r.request(), action) && match(r.request().postDataJSON().body)),
        trigger(),
      ]);
      const value = await reply.json();
      assert(value.ok);
      await frames();
      return value.result;
    }
    async function remount() {
      await button('新建会话').click();
      await page.waitForURL((url) => url.hash.endsWith('/c/new'));
      assert.equal(await input.inputValue(), '');
      return response('draft', () => button(title).click());
    }
    stage = 'pair';
    await page.goto(web.origin);
    const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pin.waitFor();
    assert(code && (await pin.textContent()) === code);
    web.allow(code, 'chat', [project.id]);
    const initial = await response('draft', () => button(title).click());
    assert.equal(initial.revision, 0);
    // The current workbench defaults to Super. This fixture grants Chat
    // only and intentionally has no project execution environment.
    if (!archivedBuild)
      await page.locator('.composer .seg').getByRole('button', { name: 'Chat', exact: true }).click();
    stage = 'save';
    await input.fill(sent);
    if (late) {
      await button('保存草稿').click();
      assert.equal(
        await Promise.race([stored.promise, delay(9000, null, { ref: false })]),
        scenario === 'missing-save' ? 0 : 1,
      );
    } else {
      const first = await response('save', () => button('保存草稿').click());
      assert.equal(first.revision, 1);
    }
    const before = await draft();
    const absent = scenario === 'missing-save';
    const refused = scenario === 'not-dispatched';
    assert(absent ? before.revision === 0 && !before.text : before.revision === 1 && before.text === sent);
    stage = 'submit';
    if (overlap) {
      const fail = (name, trigger) =>
        Promise.all([page.waitForEvent('requestfailed', (req) => isAction(req, name)), trigger()]);
      const submit = () => button('发送').click();
      if (scenario === 'both-lost') await fail('submit', submit);
      else if (refused) {
        const [reply] = await Promise.all([
          page.waitForResponse((r) => isAction(r.request(), 'submit')),
          submit(),
        ]);
        assert.equal((await reply.json()).accepted, 'no');
      } else assert((await response('submit', submit)).id);
      const run = await lookup(submissions[0]);
      if (refused) assert.equal(run, null);
      else {
        assert.equal(run.state, 'accepted');
        assert.equal((await project.run(run.reference).result(AbortSignal.timeout(9000))).state, 'completed');
      }
      if (newer)
        assert.equal(
          (await other({ action: 'save', session, text: sent, revision: 1, key: randomUUID() }, generation))
            .revision,
          2,
        );
      stage = 'release-original';
      await fail('save', () => release.resolve());
      if (scenario === 'both-lost') {
        await check.waitFor();
        await remount();
        assert.equal((await response('lookup', () => check.click())).intent.key, submissions[0]);
      }
      const inspect = button(refused ? '核查原保存' : '核查原保存并清理已发送的草稿');
      await page.locator('.composer textarea:enabled').or(inspect).waitFor();
      await remount();
      const offered = await inspect.isVisible();
      const wasLocked = await input.isDisabled();
      if (!observe) {
        assert(offered && wasLocked && (await button('发送').isDisabled()));
        assert.equal(await input.inputValue(), refused ? sent : '');
        stage = 'lookup-save';
        assert.equal(saves.length, 1);
        if (refused) await inspect.focus();
        const first = await response('lookup', () =>
          refused ? page.keyboard.down('Enter') : inspect.click(),
        );
        if (absent) {
          assert.equal(first.intent, null);
          assert.equal((await response('lookup', () => inspect.click())).intent, null);
          await inspect.waitFor();
          assert(await input.isDisabled());
        } else {
          assert.equal(first.intent.key, saves[0].key);
          await page.locator('.composer textarea:enabled').waitFor();
        }
      }
      if (!observe && refused) {
        stage = 'repeat-enter';
        assert(await input.evaluate((el) => el === document.activeElement));
        await page.evaluate(() => {
          document.addEventListener(
            'keydown',
            (e) => {
              window.heldKey = {
                repeated: e.repeat,
                prevented: e.defaultPrevented,
                editor: e.target.matches('.composer textarea'),
              };
            },
            { once: true },
          );
        });
        await page.keyboard.down('Enter');
        await page.keyboard.up('Enter');
        await frames();
        const repeat = await page.evaluate(() => window.heldKey);
        if (!repeat?.prevented || !repeat.repeated || !repeat.editor || submissions.length !== 1)
          console.error(JSON.stringify({ scenario, repeat, submits: submissions.length }));
        assert.deepEqual(repeat, { repeated: true, prevented: true, editor: true });
        assert.equal(submissions.length, 1);
        assert.equal(await input.inputValue(), sent);
      }
      stage = 'confirm-overlap';
      await remount();
      const current = await draft();
      const visible = await input.inputValue();
      const hostRevision = absent ? 0 : refused ? 1 : 2;
      const kept = newer || refused;
      assert.equal(submissions.length, 1);
      assert.equal(calls, refused ? 0 : 1);
      assert.equal((await client.call('runs.list', { project: project.id })).length, calls);
      assert.equal((await client.call('usage.get', { project: project.id })).requests, calls);
      assert.equal((await project.approvals()).length, 0);
      assert.deepEqual(errors, []);
      if (!observe) {
        assert.equal(current.revision, hostRevision);
        assert.equal(current.text, kept ? sent : '');
        assert.equal(visible, current.text);
        assert.equal(lookups.length, absent || scenario === 'both-lost' ? 2 : 1);
        assert.deepEqual(
          saves.map((x) => x.revision),
          kept || absent ? [0] : [0, 1],
        );
        assert.equal((await inspect.isVisible()) && (await input.isDisabled()), absent);
        if (saves.length === 2) {
          assert.equal(new Set([...submissions, ...saves.map((x) => x.key)]).size, 3);
          assert.equal((await lookup(saves[1].key)).state, 'accepted');
        }
      }
      return {
        scenario,
        offered,
        wasLocked,
        ...(!observe && refused && { heldEnterBlocked: true }),
        submits: submissions.length,
        lookups: lookups.length,
        modelRequests: calls,
        saveBases: saves.map((s) => s.revision),
        hostRevision: current.revision,
        hostEmpty: !current.text,
        inputEmpty: !visible,
        passed: !observe,
      };
    }
    if (late) {
      const accepted = await response('submit', () => button('发送').click());
      assert(accepted.id);
      stage = 'release-save';
      const saved = await response(
        'save',
        () => release.resolve(),
        (body) => body.key === saves[0].key,
      );
      assert.equal(saved.revision, 1);
    } else {
      if (invalid) await response('submit', () => button('发送').click());
      else
        await Promise.all([
          page.waitForEvent('requestfailed', (r) => isAction(r, 'submit')),
          button('发送').click(),
        ]);
      await check.waitFor();
      assert(await input.isDisabled());
      assert.equal(await input.inputValue(), sent);
      const record = await lookup(submissions[0]);
      assert(record.key === submissions[0] && record.action === 'submit' && record.state === 'accepted');
      stage = 'concurrent-save';
      if (newer) {
        const next = await other(
          { action: 'save', session, text: expected, revision: 1, key: randomUUID() },
          generation,
        );
        assert.equal(next.revision, 2);
      }
      stage = 'pending-remount';
      let pending;
      if (scenario === 'archived') {
        await project.run(record.reference).result(AbortSignal.timeout(9000));
        await button('新建会话').click();
        await conversation.change('archive');
        await page.locator('.rail').getByRole('button', { name: '归档', exact: true }).click();
        await button(title).click();
        await page.getByText('恢复会话后可核查原请求，不会重发。').waitFor();
        const restore = await sessionAction(page, '恢复');
        pending = await response('draft', () => restore.click());
        assert.equal(lookups.length, 0);
        const recent = page.locator('.rail').getByRole('button', { name: '最近', exact: true });
        if (await recent.isVisible()) await recent.click();
        await page.locator('.rail .sessions').getByText(title, { exact: true }).waitFor();
      } else pending = await remount();
      assert.equal(pending.revision, newer ? 2 : 1);
      assert.equal(pending.text, newer ? expected : sent);
      await check.waitFor();
      assert(await input.isDisabled());
      assert.equal(await input.inputValue(), sent);
      stage = 'lookup';
      if (submission) {
        await response('lookup', () => check.click());
        // The UI either unlocks the composer or returns to the original check.
        await page
          .locator('.composer textarea:enabled')
          .or(check.and(page.locator(':not([aria-busy=true])')))
          .waitFor();
        const locked = await input.isDisabled();
        const preserved = (await input.inputValue()) === sent;
        const row = await draft();
        const before = { locked, preserved, hostRevision: row.revision, clears: saves.length - 1 };
        const accepted = await lookup(submissions[0]);
        assert.deepEqual(accepted, record);
        assert.equal(
          (await project.run(record.reference).result(AbortSignal.timeout(9000))).state,
          'completed',
        );
        if (!observe) {
          assert(locked && preserved && (await check.isVisible()));
          assert.equal(row.text, sent);
          assert.equal(row.revision, 1);
          assert.equal(saves.length, 1);
          const { intent } = await response('lookup', () => check.click());
          assert.deepEqual(intent, record);
          await page.locator('.composer textarea:enabled').waitFor();
          assert.equal(await input.inputValue(), '');
          assert.equal(saves.length, 2);
          assert.equal(saves[1].revision, 1);
        }
        const final = await draft();
        assert.equal(lookups.length, observe ? 1 : 2);
        assert.equal(calls, 1);
        assert.equal(submissions.length, 1);
        assert.deepEqual(errors, []);
        if (!observe) assert(final.revision === 2 && final.text === '');
        web.revoke();
        await page.getByText('连接已锁定').waitFor();
        return {
          scenario,
          before,
          submits: submissions.length,
          lookups: lookups.length,
          modelRequests: calls,
          clears: saves.length - 1,
          hostRevision: final.revision,
          revoked: true,
          passed: !observe,
        };
      }
      const { intent } = await response('lookup', () => check.click());
      assert(intent.key === record.key && intent.action === 'submit' && intent.state === 'accepted');
      assert(intent.reference && intent.reference === record.reference);
      if (cleanup) {
        stage = 'cleanup';
        assert.equal(
          await Promise.race([cleaned.promise, delay(9000, 'timeout', { ref: false })]),
          undefined,
        );
        assert.equal(saves.length, 2);
        assert.notEqual(saves[1].key, submissions[0]);
        const reopened = await remount();
        assert.equal(reopened.revision, beforeClear ? 1 : 2);
        assert.equal(reopened.text, beforeClear ? sent : '');
        await checkClear.waitFor();
        assert(await input.isDisabled());
        assert.equal(await input.inputValue(), '');
        const again = await response('lookup', () => checkClear.click());
        if (beforeClear) {
          assert.equal(again.intent, null);
          const repeated = await response('lookup', () => checkClear.click());
          assert.equal(repeated.intent, null);
          assert(await checkClear.isVisible());
        } else {
          assert.equal(again.intent.key, saves[1].key);
          assert.equal(again.intent.action, 'save');
          assert.equal(again.intent.state, 'accepted');
          assert.equal(again.intent.revision, 2);
        }
        if (scenario === 'remount-clear') {
          await response(
            'save',
            () => release.resolve(),
            (body) => body.key === saves[1].key,
          );
        }
      }
      await check.waitFor({ state: 'hidden' });
    }
    stage = 'settled';
    if (!beforeClear) await page.locator('.composer textarea:enabled').waitFor();
    await page.getByText(answer, { exact: true }).waitFor();
    const record = await lookup(submissions[0]);
    assert(record.state === 'accepted' && record.reference);
    const run = await project.run(record.reference).result(AbortSignal.timeout(9000));
    assert(run.session === session && run.state === 'completed');
    stage = 'final-remount';
    const mounted = await remount();
    const current = await draft();
    const visible = await input.inputValue();
    const clears = saves.slice(1);
    assert.equal(saves[0].revision, 0);
    assert.equal(submissions.length, 1);
    if (newer && !observe) {
      // The cleanup is refused, and the UI independently reads that exact
      // decision before using the other client's newer draft.
      assert.deepEqual(lookups, [submissions[0], saves[1].key]);
      const refusal = await lookup(saves[1].key);
      assert.equal(refusal.state, 'declined');
      assert.equal(refusal.reason, 'CONFLICT');
    } else assert.equal(lookups.length, late ? 0 : beforeClear ? 3 : cleanup ? 2 : 1);
    assert.equal(calls, 1);
    assert.equal((await client.call('runs.list', { project: project.id })).length, 1);
    assert.equal((await client.call('usage.get', { project: project.id })).requests, 1);
    assert.equal((await project.approvals()).length, 0);
    assert.deepEqual(errors, []);
    // The saved revision belongs to the original send. A matching text at
    // a later revision is another client's draft and must survive too.
    const hostMatches =
      current.revision === (beforeClear ? 1 : 2) && current.text === (beforeClear ? sent : expected);
    const remountMatches =
      mounted.revision === current.revision && mounted.text === current.text && visible === expected;
    const locked = (await input.isDisabled()) && (await checkClear.isVisible());
    assert.equal(locked, beforeClear);
    const revisionGuard =
      clears.length <= 1 && (newer || clears.length === 1) && clears.every((s) => s.revision === 1);
    return {
      scenario,
      lostReply: !late && !invalid,
      delayedSave: late,
      cleanupPending: locked,
      submits: submissions.length,
      lookups: lookups.length,
      modelRequests: calls,
      clearRevisions: clears.map((s) => s.revision),
      hostRevision: current.revision,
      hostEmpty: current.text === '',
      inputEmpty: visible === '',
      hostMatches,
      remountMatches,
      revisionGuard,
      passed: hostMatches && remountMatches && revisionGuard,
    };
  } catch (error) {
    const line = Number(error.stack?.match(/web-draft-receipts\.mjs:(\d+):/)?.[1]) || null;
    console.error(JSON.stringify({ scenario, stage, line, errors, saves: saves.length, calls }));
    throw Error('Incomplete draft probe');
  } finally {
    release.resolve();
    await context?.close();
    await web?.close();
    client?.close();
    await daemon?.close();
    model.close();
    model.closeAllConnections();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

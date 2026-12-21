// All writes here are to independent disposable sessions. The observer lets
// a second *manual* click reach the old host to distinguish it from a retry.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function manualSaves({
  width,
  en,
  observe,
  browser,
  startDaemon,
  connect,
  workbench,
  startWeb,
  assets,
}) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'wb-save-')));
  const root = join(temp, 'state'),
    path = join(temp, 'project');
  const result = { width, language: en ? 'en' : 'zh' };
  const errors = [],
    writes = [],
    queries = [];
  const text = 'Draft A · 初稿',
    edited = 'Draft B · 续写';
  let daemon, client, web, code, ctx, hold, scenario, cut, session, first, delayed;
  let stage = 'seed';
  try {
    mkdirSync(path);
    daemon = await startDaemon(root);
    client = await connect({ root, start: false });
    const p = await client.projects.open({ path });
    const trust = (await p.trust(true)).revision;
    const call = (body, generation = 0) => workbench({ project: p.id, trust, generation, body }, root);
    const { generation } = await call({ action: 'open' });
    const read = (body) => call(body, generation);
    const draft = () => read({ action: 'draft', session });
    const lookup = async (intent) => (await read({ action: 'lookup', intent })).intent;
    const names = observe
      ? ['late', 'lost']
      : ['late', 'lost', 'no-receipt', 'unsent', 'conflict', 'edited', 'newer', 'wrong-result'];
    const sessions = new Map();
    for (const name of names)
      sessions.set(name, (await p.conversations.create({ title: 'Trial ' + name })).id);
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
    page.setDefaultTimeout(9000);
    page.on('pageerror', () => errors.push('page'));
    page.on('popup', () => errors.push('popup'));
    async function handle(route) {
      const req = route.request();
      assert.equal(new URL(req.url()).origin, web.origin);
      if (req.method() !== 'POST') return route.continue();
      const { body, request } = req.postDataJSON();
      const fetch = () => route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 8000 });
      if (body.action === 'lookup') {
        assert(first && body.intent === first.key);
        queries.push(body.intent);
        if (!cut) return route.continue();
        const fault = cut;
        cut = undefined;
        const reply = await fetch();
        try {
          const data = await reply.json();
          const intent = data.result.intent;
          assert(data.ok && intent.state === 'accepted');
          switch (fault) {
            case 'delay':
              delayed.arrived.resolve(true);
              await delayed.release.promise;
              break;
            case 'empty':
              data.result.intent = null;
              break;
            case 'wrong-key':
              intent.key = randomUUID();
              break;
            case 'wrong-action':
              intent.action = 'submit';
              break;
            case 'checking':
              intent.state = 'checking';
              break;
            case 'wrong-revision':
              intent.revision++;
              break;
            case 'wrong-trust':
              intent.trust++;
              break;
            case 'wrong-hash':
              intent.hash = '0'.repeat(64);
              break;
            case 'false-decline':
              intent.state = 'declined';
              break;
            default:
              throw Error('probe');
          }
          return await route.fulfill({ json: data });
        } finally {
          await reply.dispose();
        }
      }
      if (!body.key) return route.continue();
      assert.equal(body.action, 'save');
      assert.equal(body.session, session);
      writes.push(body);
      if (first) {
        assert(observe || scenario === 'edited' || scenario === 'newer');
        return route.continue();
      }
      first = body;
      assert(body.text === text && body.revision === 0);
      if (scenario === 'unsent')
        return route.fulfill({ json: { ok: false, request, accepted: 'no', error: 'BUDGET' } });
      if (scenario === 'no-receipt') return route.abort('connectionreset');
      if (scenario === 'conflict') return route.continue();
      const reply = await fetch();
      try {
        const data = await reply.json();
        assert(data.ok && data.result.revision === 1);
        if (scenario === 'wrong-result')
          return await route.fulfill({ json: { ...data, result: { revision: 2 } } });
        hold.received.resolve(true);
        await hold.release.promise;
        if (scenario === 'late') return await route.fulfill({ response: reply });
        return await route.abort('connectionreset');
      } finally {
        await reply.dispose();
      }
    }
    await ctx.route('**/*', (route) =>
      handle(route).catch(async () => {
        hold?.received.resolve(false);
        errors.push('route');
        await route.abort().catch(() => {});
      }),
    );
    const button = (name) => page.getByRole('button', { name, exact: true });
    const input = page.locator('.composer textarea');
    const save = button(en ? 'Save draft' : '保存草稿');
    const inspect = button(en ? 'Check original save' : '核查原保存');
    const draftMode = page.locator('.composer .seg').getByRole('button', { name: /^(?:Chat|规划|Plan)$/ });
    const action = (req) => req.method() === 'POST' && req.postDataJSON().body.action;
    const frames = () =>
      page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    async function response(name, trigger) {
      const [reply] = await Promise.all([
        page.waitForResponse((r) => action(r.request()) === name),
        trigger(),
      ]);
      const data = await reply.json();
      await frames();
      return data;
    }
    async function go(name) {
      if (width === 320) await button('Menu').click();
      await button(name).click();
    }
    const enter = () => response('draft', () => go('Trial ' + scenario));
    async function away() {
      await go(en ? 'New conversation' : '新建会话');
      await page.waitForURL((url) => url.hash.endsWith('/c/new'));
      assert.equal(await input.inputValue(), '');
    }
    async function locked(value = text) {
      await inspect.waitFor();
      assert((await save.isDisabled()) && (await input.isDisabled()));
      assert.equal(await input.inputValue(), value);
      assert.equal(await draftMode.getAttribute('aria-pressed'), 'true');
      assert(await button(en ? 'Clear' : '清除').isDisabled());
      assert(
        await page
          .locator('.tools')
          .getByRole('button', { name: en ? 'Archive' : '归档', exact: true })
          .isDisabled(),
      );
    }
    async function lose(trigger) {
      await Promise.all([page.waitForEvent('requestfailed', (req) => action(req) === 'save'), trigger()]);
      await frames();
    }
    stage = 'pair';
    await page.goto(web.origin);
    const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pin.waitFor();
    assert(code && (await pin.textContent()) === code);
    if (en) await button('EN').click();
    web.allow(code, 'chat', [p.id]);
    const trials = [];
    for (const name of names) {
      stage = 'edit';
      scenario = name;
      session = sessions.get(name);
      first = undefined;
      const from = writes.length,
        start = queries.length;
      hold = { received: Promise.withResolvers(), release: Promise.withResolvers() };
      assert.equal((await enter()).result.revision, 0);
      await input.fill(text);
      await draftMode.click();
      const other = () =>
        read({
          action: 'save',
          key: randomUUID(),
          session,
          text: 'Other editor',
          revision: scenario === 'newer' ? 1 : 0,
        });
      stage = 'dispatch';
      const outcome = { scenario };
      if (scenario === 'unsent') {
        const r = await response('save', () => save.click());
        assert.equal(r.accepted, 'no');
        assert.equal(await lookup(first.key), null);
        assert((await save.isEnabled()) && !(await inspect.isVisible()));
        assert.equal(await input.inputValue(), text);
      } else if (scenario === 'conflict') {
        assert.equal((await other()).revision, 1);
        const r = await response('save', () => save.click());
        assert.equal(r.error, 'CONFLICT');
        await page.locator('.draft-conflict pre').filter({ hasText: 'Other editor' }).waitFor();
        assert.equal(await input.inputValue(), text);
        assert.equal((await lookup(first.key)).state, 'declined');
        await button(en ? 'Use saved draft' : '使用已保存的草稿').click();
        assert.equal(await input.inputValue(), 'Other editor');
      } else if (scenario === 'no-receipt') {
        await lose(() => save.click());
        for (let i = 0; i < 2; i++) {
          await locked();
          assert.equal((await response('lookup', () => inspect.click())).result.intent, null);
          await away();
          await enter();
        }
        await locked();
      } else {
        if (scenario === 'wrong-result') await response('save', () => save.click());
        else {
          await save.dblclick();
          assert.equal(await Promise.race([hold.received.promise, delay(8500, false, { ref: false })]), true);
          assert(await save.isDisabled());
          if (scenario === 'edited') await input.fill(edited);
          if (scenario !== 'late') await lose(() => hold.release.resolve());
        }
        assert.equal((await lookup(first.key)).state, 'accepted');
        assert.equal((await draft()).text, text);
        assert.equal(writes.length - from, 1);
        stage = 'remount';
        if (scenario === 'newer') assert.equal((await other()).revision, 2);
        await away();
        await enter();
        if (observe) {
          outcome.canRepeat = await save.isEnabled();
          outcome.hasCheck = await inspect.isVisible();
          assert.equal(await input.inputValue(), text);
          if (outcome.canRepeat) {
            const repeated = await response('save', () => save.click());
            assert.equal(repeated.result.revision, 2);
            assert.notEqual(writes.at(-1).key, first.key);
            assert.equal((await lookup(writes.at(-1).key)).state, 'accepted');
          }
        } else {
          stage = 'inspect';
          const value = scenario === 'edited' ? edited : text;
          await locked(value);
          if (scenario === 'wrong-result') {
            stage = 'late-lookup';
            delayed = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
            cut = 'delay';
            await inspect.click();
            assert(await Promise.race([delayed.arrived.promise, delay(8500, false, { ref: false })]));
            await away();
            await input.fill(edited);
            await response('lookup', () => delayed.release.resolve());
            assert.equal(await input.inputValue(), edited);
            assert(await input.evaluate((el) => el === document.activeElement));
            await input.fill('');
            await enter();
            await locked();
            outcome.ignoredLate = true;
          }
          if (scenario === 'lost') {
            const probes = [
              'empty',
              'wrong-key',
              'wrong-action',
              'checking',
              'wrong-revision',
              'wrong-trust',
              'wrong-hash',
              'false-decline',
            ];
            for (const probe of probes) {
              stage = probe;
              cut = probe;
              await response('lookup', () => inspect.click());
              assert(!cut);
              await locked();
            }
            outcome.blocked = probes.length;
          }
          stage = 'settle';
          await inspect.focus();
          assert(await inspect.evaluate((el) => el === document.activeElement));
          const reply = await response('lookup', () => page.keyboard.press('Enter'));
          assert.equal(reply.result.intent.key, first.key);
          await input.and(page.locator(':enabled')).waitFor();
          await frames();
          const focused = await page.evaluate(() => {
            const el = document.activeElement;
            const rect = el.getBoundingClientRect();
            const box = el.closest('.composeWrap')?.getBoundingClientRect();
            return {
              target: el.matches('.composer textarea')
                ? 'editor'
                : el.matches('.draft-conflict[role=alert]')
                  ? 'comparison'
                  : 'other',
              visible:
                !!box &&
                rect.top >= Math.max(0, box.top) - 1 &&
                rect.bottom <= Math.min(innerHeight, box.bottom) + 1,
            };
          });
          if (!focused.visible || focused.target !== (scenario === 'newer' ? 'comparison' : 'editor')) {
            console.error(JSON.stringify({ scenario, width, en, focused }));
            throw Error('keyboard focus');
          }
          outcome.focus = focused.target;
          assert.equal(await input.inputValue(), value);
          if (scenario === 'newer') {
            await page.locator('.draft-conflict pre').filter({ hasText: 'Other editor' }).waitFor();
            assert(await save.isDisabled());
            assert.equal((await draft()).text, 'Other editor');
            await button(en ? 'Keep my edits' : '保留本地编辑').click();
          }
          if (scenario === 'edited' || scenario === 'newer') {
            assert.equal(
              (await response('save', () => save.click())).result.revision,
              scenario === 'edited' ? 2 : 3,
            );
            assert.equal((await draft()).text, value);
          }
        }
        if (scenario === 'late') await response('save', () => hold.release.resolve());
      }
      const current = await draft();
      if (!observe) {
        const expected = {
          late: 1,
          lost: 1,
          edited: 2,
          newer: 3,
          unsent: 0,
          conflict: 1,
          'no-receipt': 0,
          'wrong-result': 1,
        };
        assert.equal(current.revision, expected[scenario]);
        assert.equal(writes.length - from, ['edited', 'newer'].includes(scenario) ? 2 : 1);
      }
      trials.push({
        ...outcome,
        writes: writes.length - from,
        lookups: queries.length - start,
        hostRevision: current.revision,
      });
      await away();
    }
    assert.deepEqual(errors, []);
    assert.equal((await client.call('usage.get', { project: p.id })).requests, 0);
    assert.equal((await client.call('runs.list', { project: p.id })).length, 0);
    assert.equal((await p.approvals()).length, 0);
    web.revoke();
    await page.getByText(en ? 'Connection locked' : '连接已锁定').waitFor();
    return { ...result, trials, modelRequests: 0, revoked: true, passed: !observe };
  } catch (e) {
    console.error(
      JSON.stringify({
        ...result,
        scenario,
        stage,
        line: Number(e.stack?.match(/web-manual-saves\.mjs:(\d+)/)?.[1]),
        writes: writes.length,
        lookups: queries.length,
        errors,
      }),
    );
    throw Error('save check incomplete');
  } finally {
    delayed?.release.resolve();
    hold?.release.resolve();
    await ctx?.close();
    await web?.close();
    client?.close();
    await daemon?.close();
    rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  }
}

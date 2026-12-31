// WB05, WB13–14. Only the disposable page sees the test responses. Compare
// each attempted registration with the actual project host via the SDK.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { keyboardSteps } from './web-key-driver.mjs';
import { trialBuild } from './web-trial-build.mjs';

for (const name of [
  'OPENCODE_GO_API_KEY',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNICODE_HOME',
])
  delete process.env[name];
const kit = process.argv[2] && realpathSync(process.argv[2]);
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
const { manifest, archived } = trialBuild(assets, kit);
const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
const browser = await { chromium, firefox, webkit }[engine].launch({
  headless: true,
  executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
});
const results = [];
try {
  for (const width of [320, 1420]) for (const en of [false, true]) await journey(width, en);
  assert.equal(results.length, 4, 'ARCS keyboard check failed');
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      engine,
      browser: browser.version(),
      packaged: !!kit,
      build: manifest.build,
      results,
      externalModel: false,
    }),
  );
} finally {
  await browser.close();
}

async function journey(width, en) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wb-arcs-')));
  const root = join(dir, 'state'),
    path = join(dir, 'example');
  const steps = [],
    attempts = [],
    observed = [],
    lookups = [],
    errors = [];
  const info = {
    width,
    language: en ? 'en' : 'zh',
    response: en ? 'mismatched-no' : 'unknown-budget',
    steps,
    observed,
  };
  const hold = Promise.withResolvers();
  let daemon, client, web, code, context;
  try {
    mkdirSync(path);
    daemon = await startDaemon(root);
    client = await connect({ root, start: false });
    const project = await client.projects.open({ path });
    await project.trust(true);
    const trust = (await project.status()).revision;
    const read = (body, generation) => workbench({ project: project.id, trust, generation, body }, root);
    const { generation } = await read({ action: 'open' }, 0);
    const lookup = (intent) => read({ action: 'lookup', intent }, generation).then((x) => x.intent);
    const registry = () => read({ action: 'ar.list', offset: 0 }, generation).then((x) => x.value);
    web = await startWeb({
      root,
      assets,
      notice: (v) => {
        code = v;
      },
    });
    await web.register(path);
    context = await browser.newContext({
      viewport: { width, height: width === 320 ? 480 : 850 },
      locale: 'zh-CN',
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    page.on('pageerror', () => errors.push('page error'));
    let trial;
    const probes = ['absent', 'key', 'action', 'checking'];
    async function handle(route) {
      const req = route.request();
      if (new URL(req.url()).origin !== web.origin) throw Error('external');
      if (req.method() !== 'POST') return route.continue();
      const { body, request } = req.postDataJSON();
      if (body.action === 'lookup') {
        assert(body.intent === attempts.at(-1));
        lookups.push(body.intent);
        const probe = trial === 'unknown' && probes.shift();
        if (probe) {
          const intent =
            probe === 'absent'
              ? null
              : {
                  key: probe === 'key' ? randomUUID() : body.intent,
                  action: probe === 'action' ? 'ar.intervene' : 'ar.subject',
                  state: probe === 'checking' ? 'checking' : 'accepted',
                };
          return route.fulfill({ json: { ok: true, request, result: { intent } } });
        }
      }
      if (!body.key) return route.continue();
      assert.equal(body.action, 'ar.subject');
      attempts.push(body.key);
      assert.equal(new Set(attempts).size, attempts.length);
      if (trial === 'no')
        return route.fulfill({
          status: 409,
          json: { ok: false, request, accepted: 'no', error: 'UNAVAILABLE' },
        });
      if (trial === 'disconnect') return route.abort('connectionreset');
      if (trial === 'unknown' || trial === 'late') {
        const result = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
        try {
          assert.equal((await result.json()).ok, true);
          if (trial === 'unknown')
            return await route.fulfill({
              status: 409,
              json: en
                ? { ok: false, request: randomUUID(), accepted: 'no', error: 'UNAVAILABLE' }
                : { ok: false, request, accepted: 'unknown', error: 'BUDGET' },
            });
          await hold.promise;
          return await route.fulfill({ response: result });
        } finally {
          await result.dispose();
        }
      }
      return route.continue();
    }
    await context.route('**/*', (route) =>
      handle(route).catch(async () => {
        errors.push('route failed');
        await route.abort().catch(() => {});
      }),
    );
    const { key, reach, press, focused, selectedControl } = keyboardSteps(page, engine, steps, 60);
    const button = (name) => page.getByRole('button', { name, exact: true });
    const ui = page.locator('section.arcs');
    const heading = ui.locator(':scope > h2');
    const submit = ui.locator('form.fields button[type=submit]');
    const input = ui.locator('input[name=id]');
    const open = ui.getByRole('button', { name: en ? 'Confirm change' : '确认变更', exact: true }).first();
    const check = button(en ? 'Check original operation' : '核查原操作');
    await page.goto(web.origin);
    const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pin.waitFor();
    assert((await pin.textContent()) === code);
    if (en) await press(button('EN'), 'language');
    web.allow(code, 'collab', [project.id]);
    await page.locator('.shell main:not([inert])').waitFor();
    async function navigate(name) {
      if (!archived && name !== collab) {
        await press(page.locator('.wb-sub').getByRole('button', { name, exact: true }), 'navigate', true);
        await heading.waitFor();
        return;
      }
      // Both the menu and the desktop rail precede the current page.
      // Do not require Tab to wrap through the browser's own controls.
      if (archived && width === 320) await press(button('Menu'), 'menu', true);
      await press(
        page.locator(archived ? '.links' : '.wb-utilities').getByRole('button', { name, exact: true }),
        'navigate',
        width !== 320,
      );
      if (!archived) await press(button(en ? 'Advanced collaboration settings' : '高级协作设置'), 'advanced');
      await heading.waitFor();
    }
    const collab = en ? 'Collaboration' : archived ? 'ARCS 协作' : '协作';
    await navigate(collab);
    const subject = ui.getByRole('button', { name: en ? 'subject' : '登记主体', exact: true });
    await press(subject, 'subject');
    const inspect = async () => {
      const [answer] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().method() === 'POST' && r.request().postDataJSON().body.action === 'lookup',
        ),
        press(check, 'lookup', !(await selectedControl(heading))),
      ]);
      const result = (await answer.json()).result.intent;
      await page.waitForFunction(() => !document.querySelector('.arcs .warning button:disabled'));
      await focused('receipt lookup', heading);
      return result;
    };
    const pending = async () => {
      await check.waitFor();
      assert(await submit.isDisabled());
      const receipt = ui.locator('.warning [data-intent]');
      if (archived && !(await receipt.count()))
        assert((await ui.locator('.warning code').textContent()).includes(attempts.at(-1)));
      else {
        assert.equal(await receipt.getAttribute('data-intent'), attempts.at(-1));
        assert(!(await ui.textContent()).includes(attempts.at(-1)));
      }
    };
    async function edit(kind, id) {
      trial = kind;
      const n = attempts.length;
      await reach('id', input);
      assert(
        await input.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return rect.top >= 0 && rect.bottom <= innerHeight;
        }),
      );
      await key('ControlOrMeta+a');
      await page.keyboard.type(id);
      await press(submit, 'review');
      await press(open, 'open');
      await page.locator('dialog[open]').waitFor();
      await key('Escape');
      await page.locator('dialog[open]').waitFor({ state: 'detached' });
      assert(await selectedControl(open));
      assert.equal(attempts.length, n);
      await press(open, 'reopen');
      const commit = page
        .getByRole('dialog')
        .getByRole('button', { name: en ? 'Confirm change' : '确认变更', exact: true });
      await press(commit, 'confirm');
      await page.locator('dialog[open]').waitFor({ state: 'detached' });
      if (kind === 'late') {
        await focused('dispatch', heading);
        await reach('leave', subject);
        hold.resolve();
        await ui.locator('article .record').waitFor();
        await focused('delayed reply', subject);
      } else if (kind === 'disconnect') await pending();
      else {
        await page.waitForFunction(() => document.querySelector('.arcs .warning button,main [role=alert]'));
      }
      assert.equal(attempts.length, n + 1);
      const fact = await lookup(attempts.at(-1));
      if (fact) assert(fact.key === attempts.at(-1) && fact.action === 'ar.subject');
      observed.push({
        trial: kind,
        host: fact?.state ?? 'absent',
        locked: await submit.isDisabled(),
        check: await check.isVisible(),
        heading: await selectedControl(heading),
      });
      assert.equal(
        fact?.state ?? 'absent',
        { no: 'absent', unknown: 'accepted', duplicate: 'declined', late: 'accepted', disconnect: 'absent' }[
          kind
        ],
      );
      if (kind === 'no') {
        assert(!(await check.isVisible()));
        assert(!(await submit.isDisabled()));
        await focused('not sent', heading);
        await press(button('Dismiss'), 'dismiss', true);
        await page.locator('main [role=alert]').waitFor({ state: 'detached' });
      } else if (kind !== 'late') {
        assert(await submit.isDisabled(), 'Unconfirmed edit must stay locked');
        await pending();
        await focused('check original', heading);
        await key('Enter');
        assert.equal(attempts.length, n + 1);
      }
    }
    if (en) await edit('no', 'never-sent');
    await edit('unknown', 'first');
    for (let i = 0; i < 4; i++) {
      await inspect();
      await pending();
    }
    assert.equal((await inspect()).state, 'accepted');
    await ui
      .locator(archived ? 'aside .record :is(code,bdi)' : 'aside .record bdi')
      .filter({ hasText: /^first$/ })
      .waitFor();
    assert(!(await submit.isDisabled()));
    if (!en) await edit('no', 'never-sent');
    await edit('duplicate', 'first');
    const denied = await inspect();
    assert.equal(denied.state, 'declined');
    assert.equal(denied.reason, 'CONFLICT');
    await ui
      .getByText(en ? /Original operation declined.*State changed/ : /原操作已被拒绝.*状态已变化/)
      .waitFor();
    await edit('late', 'second');
    await edit('disconnect', 'third');
    await navigate(en ? 'Intervention' : '动态介入');
    await press(
      ui.getByRole('button', { name: en ? 'intervene' : '设置下一次介入', exact: true }),
      'intervene',
    );
    await pending();
    for (let i = 0; i < 2; i++) {
      assert.equal(await inspect(), null);
      await pending();
    }
    assert.equal(attempts.length, 5);
    assert.equal(lookups.length, 8);
    const records = await registry();
    assert.equal(records.total, 2);
    assert.deepEqual(records.items.map((x) => x.id).sort(), ['first', 'second']);
    assert.equal((await client.call('usage.get', { project: project.id })).requests, 0);
    assert.equal((await project.approvals()).length, 0);
    assert.deepEqual(errors, []);
    results.push({
      ...info,
      attempts: attempts.length,
      lookups: lookups.length,
      registrations: records.total,
      modelRequests: 0,
      approvals: 0,
    });
  } catch (error) {
    // Do not include exception messages, signed requests, keys or DOM contents.
    const line = Number(error.stack?.match(/web-arcs-keys\.mjs:(\d+):/)?.[1]) || null;
    const focus = await context
      ?.pages()[0]
      ?.evaluate(() => {
        const el = document.activeElement;
        if (!el) return;
        const { x, y, width, height } = el.getBoundingClientRect();
        return {
          field: el.matches('.arcs input[name=id]'),
          center: [Math.round(x + width / 2), Math.round(y + height / 2)],
          visible: el.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
          outline: getComputedStyle(el).outlineWidth,
        };
      })
      .catch(() => undefined);
    console.error(
      JSON.stringify({ ...info, attempts: attempts.length, lookups: lookups.length, errors, line, focus }),
    );
  } finally {
    hold.resolve();
    await context?.close();
    await web?.close();
    client?.close();
    await daemon?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

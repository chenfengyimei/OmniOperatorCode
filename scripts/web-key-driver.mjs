// Keyboard-only controls for isolated browser acceptance journeys.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { limits, messageFocusContrast } from '../tests/web/contrast.ts';

export function keyboardSteps(page, engine, steps, limit = 36) {
  const { width } = page.viewportSize();
  const key = (k) => page.keyboard.press(k);
  // WebKit on macOS uses Option-Tab to include push buttons and links.
  const tab = engine === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
  const selectedControl = (control) => control.evaluate((el) => el === document.activeElement);
  async function focused(name, control) {
    assert(await selectedControl(control), name + ' is unreachable at ' + width);
    if (await control.evaluate((el) => el.matches('.composer > textarea'))) {
      assert((await messageFocusContrast(control)) >= limits.messageFocus, 'Composer focus at ' + width);
      return;
    }
    const visible = await control.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      const css = getComputedStyle(el);
      return !!hit && el.contains(hit) && css.outlineStyle !== 'none' && parseFloat(css.outlineWidth) >= 1;
    });
    assert(visible, name + ' is obscured or has no visible keyboard focus at ' + width);
  }
  async function reach(name, control, reverse = false) {
    await control.waitFor();
    let n = 0;
    while (!(await selectedControl(control)) && n < limit) {
      await key(reverse ? 'Shift+' + tab : tab);
      n++;
    }
    await focused(name, control);
    steps.push({ name, tabs: reverse ? -n : n });
  }

  async function press(control, name, reverse = false) {
    // A ticket may already be visible while its authoritative refresh is in
    // flight. Do not start traversing past disabled controls in that window.
    await control.and(page.locator(':not(:disabled)')).waitFor();
    await reach(name, control, reverse);
    await key('Enter');
  }
  return { key, tab, selectedControl, focused, reach, press };
}

// Only the two-file offline fixture calls this. Cancel every confirmation once,
// then verify a single accepted intent for each deliberate action.
export function deliveryKeys(page, { width, en, loseReplies, writes, lost }) {
  const steps = [],
    failures = [];
  const button = (name) => page.getByRole('button', { name, exact: true });
  const delivery = page.locator('.delivery-heading');
  const inspect = button(en ? 'Check original delivery request' : '核查原交付请求');
  const warning = page.locator('.delivery-receipt');
  const controls = page
    .locator('.contents footer > button')
    .filter({ hasText: en ? /^(Prepare |Confirm |Reject|Verify again)/ : /^(准备|确认|拒绝|复验原候选)/ });
  const locked = () =>
    controls.evaluateAll((buttons) => buttons.length > 0 && buttons.every((b) => b.disabled));
  const probes = [
    ['missing', 'wrong-key', 'missing-ticket'],
    ['wrong-action', 'checking', 'wrong-ticket'],
  ];
  let handled = 0,
    lookups = 0,
    attempt = 0,
    hold;
  let observed = Promise.withResolvers();
  const { key, press, reach, selectedControl, focused } = keyboardSteps(
    page,
    process.env.OMNI_WEB_BROWSER,
    steps,
    64,
  );
  const bounded = (promise) => Promise.race([promise, delay(10000, 'timeout', { ref: false })]);
  page.on('pageerror', () => failures.push('page error'));
  page.on('request', (r) => {
    if (r.method() !== 'POST') return;
    const { trust, generation, body } = r.postDataJSON();
    const { action, key, ticket, approval } = body;
    if (key) writes.push({ action, key, ticket, approval, trust, generation });
  });
  let cancels = 0;
  return {
    press,
    focused,
    async handle(route) {
      const req = route.request();
      if (!loseReplies || req.method() !== 'POST') return route.continue();
      const { request, body } = req.postDataJSON();
      const action = body.action;
      if (hold && action === hold.action) {
        hold.entered.resolve('refresh');
        if ((await bounded(hold.release.promise)) !== 'resume') failures.push('refresh timeout');
        return route.continue();
      }
      if (action === 'lookup' && handled < lost.length) {
        if (body.intent !== lost[handled].key) failures.push('wrong lookup key');
        lookups++;
        const probe = probes[handled][attempt++];
        if (probe) {
          const intent =
            probe === 'missing'
              ? null
              : {
                  key: probe === 'wrong-key' ? randomUUID() : body.intent,
                  action: probe === 'wrong-action' ? 'prepare' : lost[handled].action,
                  reference:
                    probe === 'wrong-ticket'
                      ? randomUUID()
                      : probe === 'missing-ticket'
                        ? undefined
                        : lost[0].ticket,
                  state: probe === 'checking' ? 'checking' : 'accepted',
                };
          return route.fulfill({ json: { request, ok: true, result: { intent } } });
        }
        // Hold the next read while the old ticket is still on screen.
        hold = {
          action: handled === 0 ? 'recent' : 'review',
          entered: Promise.withResolvers(),
          release: Promise.withResolvers(),
        };
        return route.continue();
      }
      if (lost.length >= 2 || action !== ['prepare', 'confirm'][lost.length]) return route.continue();
      const cut = { action, key: body.key };
      lost.push(cut);
      try {
        const lock = await locked();
        const reply = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
        try {
          const data = await reply.json();
          assert(data.ok && data.request === request);
          assert.equal(data.result.state, action === 'prepare' ? 'pending' : 'applied');
          assert.equal(data.result.kind, 'apply');
          if (action === 'prepare') cut.ticket = data.result.id;
          else assert.equal(data.result.id, lost[0].ticket);
        } finally {
          await reply.dispose();
        }
        await route.abort('connectionreset');
        observed.resolve(lock ? 'locked' : 'unlocked');
      } catch {
        failures.push('intercepted delivery failed');
        await route.abort().catch(() => {});
        observed.resolve('interrupted');
      }
    },
    async checkDispatch(action) {
      if (loseReplies && handled < 2) {
        const result = await bounded(observed.promise);
        assert.equal(result, 'locked', 'Delivery controls still active during ' + action);
        observed = Promise.withResolvers();
        const original = lost[handled];
        const intent = async () =>
          (await warning.getAttribute('data-intent')) ?? (await warning.locator('code').textContent());
        assert.equal(original.action, action);
        await inspect.waitFor();
        await focused(action, delivery);
        assert.equal(await intent(), original.key);
        const count = writes.length;
        if (action === 'prepare') {
          await key('Escape');
          await page.locator('.inspector').waitFor({ state: 'detached' });
          assert(await selectedControl(button('Inspector')));
          if (width === 320) await press(button('Menu'), 'Menu');
          await press(button(en ? 'Recovery' : '核查与恢复'), 'recovery');
          await inspect.waitFor();
          await button(en ? 'Confirm Apply' : '确认写回').waitFor();
          assert.equal(await intent(), original.key);
        }
        for (const probe of probes[handled]) {
          assert(await locked(), 'unlocked before ' + probe);
          const [reply] = await Promise.all([
            page.waitForResponse(
              (r) => r.request().method() === 'POST' && r.request().postDataJSON().body.action === 'lookup',
            ),
            press(inspect, probe),
          ]);
          assert.equal(reply.request().postDataJSON().body.intent, original.key);
          await warning
            .locator('button:enabled')
            .or(warning.getByText(en ? /Request (accepted|declined)/ : /原交付请求已/))
            .waitFor();
          assert.equal(await inspect.count(), 1, 'unexpected unlock for ' + probe);
          await warning.getByText(en ? /Still unconfirmed/ : /仍待核查/).waitFor();
          assert.equal(await intent(), original.key);
          assert(await locked(), 'unlocked after ' + probe);
        }
        try {
          await press(inspect, 'check');
          await warning.getByText(en ? /Request accepted/ : /原交付请求已受理/).waitFor();
          const reference = await warning.getAttribute('data-reference');
          if (reference === null)
            assert.equal(await warning.locator('code').textContent(), lost[0].ticket.slice(0, 10));
          else assert.equal(reference, lost[0].ticket);
          assert.equal(await bounded(hold.entered.promise), 'refresh');
          assert(await locked(), 'old projection unlocked before refresh');
          await focused('checked', delivery);
        } finally {
          hold?.release.resolve('resume');
          hold = undefined;
        }
        assert.equal(writes.length, count);
        handled++;
        attempt = 0;
        if (action === 'prepare') {
          await page.locator('article.record footer > button.primary:enabled').waitFor();
          await press(button('Chat'), 'Chat');
          await press(button('Inspector'), 'reopen');
        }
      } else {
        await focused(action, delivery);
      }
    },
    async type(editor, text) {
      await reach('compose', editor);
      assert.equal(await editor.inputValue(), '');
      await page.keyboard.type(text);
      assert.equal(await editor.inputValue(), text);
    },
    async confirm(trigger, label) {
      const dialog = page.locator('dialog[open]');
      const before = writes.length;
      await press(trigger, label);
      await dialog.waitFor();
      assert(
        await selectedControl(dialog.getByRole('button', { name: 'Close', exact: true })),
        'Unsafe default for ' + label,
      );
      await key('Escape');
      await dialog.waitFor({ state: 'detached' });
      assert(await selectedControl(trigger), label + ' lost focus after Escape');
      assert.equal(writes.length, before, 'Cancellation dispatched an action');
      cancels++;
      await press(trigger, label);
      await press(dialog.getByRole('button', { name: label, exact: true }), 'confirm ' + label);
      await dialog.waitFor({ state: 'detached' });
    },
    async check({ p, root, pkg, project }) {
      const actions = writes.map((w) => w.action);
      assert.deepEqual(actions, [
        'create',
        'submit',
        'create',
        'submit',
        'decide',
        'feedback',
        'verify',
        'decide',
        'prepare',
        'confirm',
        'prepare',
        'confirm',
        'prepare',
        'confirm',
        'prepare',
        'confirm',
      ]);
      assert.equal(new Set(writes.map((w) => w.key)).size, actions.length);
      assert.equal(cancels, 7);
      assert.deepEqual(failures, []);
      assert.equal(handled, loseReplies ? 2 : 0);
      assert.equal(lookups, loseReplies ? probes.flat().length + 2 : 0);
      const { workbench } = await pkg('product-sdk', 'workbench-v1');
      const trust = (await p.status()).revision;
      const request = (generation, body) => workbench({ project, trust, generation, body }, root);
      const { generation } = await request(0, { action: 'open' });
      for (const w of writes) {
        const { intent } = await request(generation, { action: 'lookup', intent: w.key });
        assert.equal(intent.key, w.key);
        assert.equal(intent.action, w.action);
        assert.equal(intent.state, 'accepted');
        if (w.action === 'decide') assert(w.approval && intent.reference === w.approval);
        const cut = lost.find((l) => l.key === w.key);
        if (cut) assert.equal(intent.reference, lost[0].ticket);
      }
      return {
        width,
        language: en ? 'en' : 'zh',
        cancels,
        actions,
        accepted: actions.length,
        steps,
        lost: lost.map((r) => r.action),
        lookups,
        blocked: loseReplies ? [...probes.flat(), 'stale-recent', 'stale-review'] : [],
      };
    },
  };
}

// An isolated project with no provider key. The gateway receives only
// rejections. A second pending request must never inherit button focus.
export async function approvalKeys({ browser, engine, web, getCode, p, client, width, en }) {
  const page = await browser.newPage({
    viewport: { width, height: width === 320 ? 480 : 940 },
    locale: 'zh-CN',
    serviceWorkers: 'block',
  });
  const steps = [],
    denied = [],
    keys = [];
  const { press, key, focused, selectedControl } = keyboardSteps(page, engine, steps, 64);
  const button = (name) => page.getByRole('button', { name, exact: true });
  page.setDefaultTimeout(6000);
  try {
    await page.route('**/*', (route) => {
      const request = route.request();
      if (new URL(request.url()).origin !== web.origin) {
        denied.push('external');
        return route.abort();
      }
      if (request.method() === 'POST') {
        const { body } = request.postDataJSON();
        if (body?.key) {
          if (body.action !== 'decide' || body.decision !== 'reject') {
            denied.push('unexpected command');
            return route.abort();
          }
          keys.push(body.key);
        }
      }
      return route.continue();
    });
    await page.goto(web.origin);
    const pair = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pair.waitFor();
    assert((await pair.textContent()) === getCode());
    if (en) {
      await press(button('EN'), 'language');
      await button('中文').waitFor();
    }
    web.allow(getCode(), 'work', [p.id]);
    const jobs = [];
    for (let n = 0; n < 2; n++) {
      const c = await p.conversations.create({ title: 'Keyboard approval ' + n });
      const run = await c.submit({
        mode: 'plan',
        text: 'Offline keyboard request ' + n,
        requestKey: randomUUID(),
      });
      assert.equal((await run.result(AbortSignal.timeout(5000))).state, 'approval');
      jobs.push(run);
    }
    // The rail precedes the page heading. Traversing backwards avoids
    // depending on a browser wrapping focus from its last stop to its first.
    if (width === 320) await press(button('Menu'), 'menu', true);
    const inbox = page
      .locator('.rail button')
      .filter({ hasText: en ? /My inbox|Approvals/ : /待我处理|审批中心/ });
    await inbox.locator('.badge').filter({ hasText: /^2$/ }).waitFor();
    await press(inbox, 'inbox', width !== 320);
    const reject = en ? 'Reject' : '拒绝';
    for (let n = 0; n < 2; n++) {
      await page
        .locator('.contents pre')
        .filter({ hasText: 'Offline keyboard request ' + n })
        .waitFor();
      const trigger = button(reject);
      await press(trigger, 'reject');
      const dialog = page.locator('dialog[open]');
      await dialog.waitFor();
      await focused('safe default', dialog.getByRole('button', { name: 'Close', exact: true }));
      await key('Escape');
      await dialog.waitFor({ state: 'detached' });
      assert(await selectedControl(trigger));
      assert.equal(keys.length, n);
      await press(trigger, 'reopen');
      await press(dialog.getByRole('button', { name: reject, exact: true }), 'confirm rejection');
      if (n === 0) {
        await page.locator('.contents pre').filter({ hasText: 'Offline keyboard request 1' }).waitFor();
        await focused('next request', page.locator('.contents h2'));
        await key('Enter');
        assert.equal(await page.locator('dialog[open]').count(), 0);
      } else {
        await page
          .getByText(
            en
              ? /No pending decisions\.|No requests awaiting approval/
              : /当前没有需要你处理的操作。|暂无待审批操作/,
          )
          .waitFor();
        await focused(
          'return to chat',
          page.locator('.top').getByRole('button', { name: 'Chat', exact: true }),
        );
        await key('Enter');
        await page.locator('.composer textarea').waitFor();
      }
      assert.equal(keys.length, n + 1);
      assert.equal((await jobs[n].status()).state, 'cancelled');
    }
    assert.equal(new Set(keys).size, 2);
    assert.deepEqual(denied, []);
    assert.equal((await p.approvals()).length, 0);
    assert.equal((await client.call('usage.get', { project: p.id })).requests, 0);
    return { width, language: en ? 'en' : 'zh', steps, rejections: 2, requests: 0 };
  } finally {
    await page.close();
  }
}

// N175/N193–195/N209. Only keyboard events drive the paired page. The
// trusted side prepares the test project, grants access and checks outcomes.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { keyboardSteps } from './web-key-driver.mjs';
import { trialBuild } from './web-trial-build.mjs';

for (const name of [
  'OPENCODE_GO_API_KEY',
  'OMNI_GIT_PROFILE',
  'OMNI_CONTAINER_FIXTURE',
  'OMNICODE_HOME',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[name];
const args = process.argv.slice(2);
const follow = args.includes('--stream-focus');
const composition = args.includes('--composition-keys');
const searchReturn = args.includes('--search-return');
const moz = args.includes('--moz-firefox');
const observe = args.includes('--observe');
const directory = args.find((a) => !a.startsWith('--'));
const trial = [follow, composition, searchReturn].filter(Boolean).length;
assert(trial <= 1, 'Choose one keyboard trial');
assert(!observe || (trial && directory), 'Observation requires a packaged keyboard trial');
const kit = directory && realpathSync(directory);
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
if (moz)
  assert(engine === 'firefox' && process.env.OMNI_WEB_EXECUTABLE, 'Select the verified Firefox executable');
const browser = await { chromium, firefox, webkit }[engine].launch({
  ...(moz && { channel: 'moz-firefox', args: ['--no-remote'] }),
  headless: true,
  executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
});
const results = [];
try {
  const sizes = follow
    ? [
        [320, 480],
        [320, 760],
        [1400, 810],
      ]
    : [
        [320, 480],
        [1400, 810],
      ];
  for (const [width, height] of sizes)
    for (const en of [false, true]) results.push(await journey(width, height, en));
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      engine,
      browser: browser.version(),
      ...(moz && { channel: 'moz-firefox', keysFrom: 'recent' }),
      build: manifest.build,
      packaged: !!kit,
      ...(trial ? { observe } : {}),
      results,
      externalModel: false,
    }),
  );
} finally {
  await browser.close();
}

async function journey(width, height, en) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oc-keys-')));
  const root = join(dir, 'state'),
    path = join(dir, 'demo');
  const received = [],
    writes = [],
    keys = [],
    errors = [],
    steps = [];
  const answer = 'Selected line received.';
  const release = Promise.withResolvers();
  const suffix = '\n' + 'More of the same answer.\n'.repeat(44);
  const selected = 'export const subtotal = 42;';
  const hidden = 'PRIVATE_UNSELECTED_LINE';
  const model = createServer(async (req, res) => {
    assert.equal(req.url, '/v1/chat/completions');
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    received.push(raw);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const data of [
      { choices: [{ index: 0, delta: { content: answer }, finish_reason: null }] },
      ...(follow ? [{ choices: [{ index: 0, delta: { content: suffix }, finish_reason: null }] }] : []),
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } },
    ]) {
      res.write('data: ' + JSON.stringify(data) + '\n\n');
      if (follow && data.choices[0]?.delta.content === answer) await release.promise;
    }
    res.end('data: [DONE]\n\n');
  });
  let daemon, client, web, context, code;
  try {
    mkdirSync(join(path, 'src'), { recursive: true });
    writeFileSync(join(path, 'src/math.ts'), '// ' + hidden + '\n' + selected + '\n');
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    daemon = await startDaemon(root);
    client = await connect({ root, start: false });
    const p = await client.projects.open({ path });
    const project = p.id;
    await p.trust(true);
    await client.call('model.set', {
      project,
      provider: 'local',
      endpoint: 'http://127.0.0.1:' + model.address().port + '/v1',
      model: 'local',
      key: 'local',
      revision: 0,
      tokens: 100000,
      cost: 100000,
      rate: 1000000,
    });
    web = await startWeb({
      root,
      assets,
      notice: (v) => {
        code = v;
      },
    });
    await web.register(path);
    context = await browser.newContext({
      viewport: { width, height },
      locale: 'zh-CN',
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    });
    await context.route('**/*', (r) => {
      if (new URL(r.request().url()).origin === web.origin) return r.continue();
      errors.push('external');
      return r.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5500);
    page.on('pageerror', (e) => errors.push(e.name));
    // Firefox BiDi does not expose request bodies. For this fresh project,
    // enumerate the entire intent journal and check every key independently.
    const trust = (await p.status()).revision;
    const read = (body, generation) => workbench({ project, trust, generation, body }, root);
    const { generation } = await read({ action: 'open' }, 0);
    async function readWrites() {
      if (!moz) return;
      const recent = await read({ action: 'recent', after: 0 }, generation);
      assert.equal(recent.next, null);
      assert.equal(recent.items.length, recent.total);
      for (const row of recent.items.reverse()) {
        assert.equal(row.state, 'accepted');
        writes.push(row.action);
        keys.push(row.key);
      }
    }
    if (!moz)
      page.on('request', (r) => {
        if (r.method() !== 'POST') return;
        const { body } = r.postDataJSON();
        if (body.key) {
          writes.push(body.action);
          keys.push(body.key);
        }
      });
    const { key, tab, selectedControl, reach } = keyboardSteps(page, engine, steps);
    const button = (name) => page.getByRole('button', { name, exact: true });
    await page.goto(web.origin);
    const pairing = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pairing.waitFor();
    assert.equal(await pairing.textContent(), code);
    if (en) {
      await reach('language', button('EN'));
      await key('Enter');
      await button('中文').waitFor();
    }
    web.allow(code, 'chat', [project]);
    if (!archived) {
      if (width === 320) {
        await reach('menu', button('Menu'));
        await key('Enter');
      }
      await reach('new conversation', page.locator('.rail .new'), width === 320);
      await key('Enter');
    }
    const editor = page.locator('.composer textarea');
    const reference = archived
      ? button(en ? 'Reference source' : '引用源码')
      : page.locator('.composer .context-trigger');
    const completed = page.locator(
      archived ? '.turn .status[data-state=completed]' : '.turn .response-actions',
    );
    await reach('compose', editor);
    // This read-only quote journey uses a chat-only grant and no build environment.
    if (!archived) {
      const chat = page.locator('.composer .seg').getByRole('button', { name: 'Chat', exact: true });
      await reach('chat mode', chat);
      await key('Enter');
      await reach('return to editor', editor, true);
    }
    await page.keyboard.type('Explain');
    await key('Shift+Enter');
    await page.keyboard.type('subtotal');
    const text = 'Explain\nsubtotal';
    assert.equal(await editor.inputValue(), text);
    if (searchReturn) {
      const state = () =>
        editor.evaluate((el) => ({
          active: document.activeElement === el,
          start: el.selectionStart,
          end: el.selectionEnd,
          direction: el.selectionDirection,
        }));
      const dialog = page.locator('dialog[open]');
      const before = await state();
      assert.equal(before.start, text.length);
      await key('Control+k');
      await dialog.locator('input[data-search]').waitFor();
      await key('Escape');
      await dialog.waitFor({ state: 'detached' });
      const after = await state();
      await page.keyboard.type('reply');
      const appended = (await editor.inputValue()) === text + 'reply';
      await reach('leave draft', reference);
      await reach('resume draft', editor, true);
      await page.keyboard.type('after');
      const edited = await editor.inputValue();
      assert(edited.includes('after'));
      for (let i = 0; i < 5; i++) await key('Shift+ArrowLeft');
      const selection = await state();
      assert.equal(edited.slice(selection.start, selection.end), 'after');
      await key('Control+k');
      await dialog.locator('input[data-search]').waitFor();
      await page.keyboard.type('filter');
      await reach('close search', dialog.getByRole('button', { name: 'Close', exact: true }), true);
      await key('Enter');
      await dialog.waitFor({ state: 'detached' });
      const restored = await state();
      await page.keyboard.type('new');
      const replaced = (await editor.inputValue()) === edited.replace('after', 'new');
      await readWrites();
      assert.deepEqual(writes, []);
      assert.equal(received.length, 0);
      assert.equal((await p.conversations.list()).length, 0);
      assert.deepEqual(errors, []);
      web.revoke();
      await page.getByText(en ? 'Connection locked' : '连接已锁定', { exact: true }).waitFor();
      if (!observe) {
        assert.deepEqual(after, before);
        assert.deepEqual(restored, selection);
        assert(appended && replaced);
      }
      return {
        width,
        language: en ? 'en' : 'zh',
        before,
        after,
        appended,
        selection,
        restored,
        replaced,
        writes,
        requests: received.length,
        revoked: true,
      };
    }
    if (composition) {
      // Synthetic event sequences only. No system input method is selected.
      const shortcuts = [];
      for (const [signal, modifier] of [
        ['flag', 'ctrlKey'],
        ['legacy', 'ctrlKey'],
        ['legacy', 'metaKey'],
        ['interval', 'ctrlKey'],
        ['interval', 'metaKey'],
      ]) {
        assert(await selectedControl(editor));
        if (signal === 'interval') await editor.dispatchEvent('compositionstart');
        const prevented = await editor.evaluate(
          (el, [signal, modifier]) => {
            const event = new KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              key: 'k',
              [modifier]: true,
              isComposing: signal === 'flag',
              keyCode: signal === 'legacy' ? 229 : 75,
            });
            if (event.isComposing !== (signal === 'flag') || (signal === 'legacy' && event.keyCode !== 229))
              throw Error('Keyboard event not represented by this engine');
            return !el.dispatchEvent(event);
          },
          [signal, modifier],
        );
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
        const opened = (await page.locator('dialog[open] input[data-search]').count()) === 1;
        shortcuts.push({ signal, modifier, prevented, opened, focused: await selectedControl(editor) });
        if (signal === 'interval') await editor.dispatchEvent('compositionend');
        if (opened) {
          await key('Escape');
          await page.locator('dialog[open]').waitFor({ state: 'detached' });
        }
      }
      assert.equal(await editor.inputValue(), text);
      await editor.dispatchEvent('compositionstart');
      await key('Enter');
      await editor.dispatchEvent('compositionend');
      assert.equal((await editor.inputValue()).trim(), text);
      assert.deepEqual(writes, []);
      assert.equal(received.length, 0);
      await key('Control+k');
      await page.locator('input[data-search]').waitFor();
      await key('Escape');
      await page.locator('dialog[open]').waitFor({ state: 'detached' });
      assert(await selectedControl(editor));
      // Interrupt composition with a real focus change and no compositionend.
      await editor.dispatchEvent('compositionstart');
      await reach('leave draft', reference);
      await reach('resume draft', editor, true);
      await key('Control+k');
      await page.locator('input[data-search]').waitFor();
      await key('Escape');
      await page.locator('dialog[open]').waitFor({ state: 'detached' });
      assert(await selectedControl(editor));
      // Re-enter with Tab so the interrupted composition is measured
      // independently of a browser losing its caret on dialog close.
      await reach('leave search trigger', reference);
      await reach('return to editing', editor, true);
      await page.keyboard.type('ready');
      const { ready, newline } = await editor.evaluate((el) => ({
        ready: el.value,
        newline: el.value.slice(0, el.selectionStart) + '\n' + el.value.slice(el.selectionEnd),
      }));
      assert(ready.includes('ready'));
      await key('Enter');
      const insertedLine = (await editor.inputValue()) === newline;
      if (!insertedLine) await completed.waitFor();
      await readWrites();
      const sessions = await p.conversations.list();
      assert.deepEqual(writes, insertedLine ? [] : ['create', 'submit']);
      assert.equal(received.length, insertedLine ? 0 : 1);
      assert.equal(sessions.length, received.length);
      if (received.length) {
        const { history } = await client.call('conversations.get', { project, session: sessions[0].id });
        assert(history.length === 1 && history[0].input === ready, 'Edited draft differs from history');
        assert(received[0].includes('ready'));
      }
      web.revoke();
      await page.getByText(en ? 'Connection locked' : '连接已锁定', { exact: true }).waitFor();
      assert.deepEqual(errors, []);
      if (!observe) {
        assert(shortcuts.every((x) => !x.opened && !x.prevented && x.focused));
        assert(!insertedLine, 'Interrupted composition blocked a later send');
      }
      return {
        width,
        language: en ? 'en' : 'zh',
        shortcuts,
        searchAfterEnd: true,
        searchAfterBlur: true,
        insertedLine,
        exactHistory: received.length ? true : null,
        writes,
        requests: received.length,
        revoked: true,
      };
    }
    await key('Control+k');
    await page.locator('input[data-search]').waitFor();
    await key('Escape');
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    assert(await selectedControl(editor));
    await reach('reference', reference);
    await key('Enter');
    if (!archived) {
      await reach('source', page.getByRole('menuitem', { name: en ? /^Reference source/ : /^引用源码/ }));
      await key('Enter');
    }
    await reach('scan', button(en ? 'Scan' : '扫描'));
    await key('Enter');
    await reach('folder', page.locator('summary[title="src/"]'));
    await key('Enter');
    await reach('file', page.getByTitle('src/math.ts', { exact: true }));
    await key('Enter');
    await reach('first', button('L1'));
    await key('ArrowDown');
    assert(await selectedControl(button('L2')));
    await reach('second', button('L2'));
    await key('Enter');
    const chip = page.locator('.composer .chip');
    await chip.waitFor();
    assert((await chip.textContent()).includes('src/math.ts · L2'));
    assert(await selectedControl(chip));
    await reach('quoted', chip);
    await reach('return', editor);
    await reach('reverse', chip, true);
    await reach('prompt', editor);
    assert.equal(await editor.inputValue(), text);
    assert.equal(received.length, 0);
    await key('Enter');
    const clear = archived ? button(en ? 'Clear' : '清除') : page.locator('.session-trigger');
    const readyToReview = archived
      ? clear.and(page.locator(':enabled'))
      : page.locator('.composer[data-draft-ready=true]');
    let stream;
    if (follow) {
      const running = page.locator('.turn .status[data-state=running]');
      await running.waitFor();
      // The first draft read and the running event are independent. Keep the
      // stream open while waiting for the control to enter the tab order.
      const initiallyDisabled = await clear.isDisabled();
      await readyToReview.waitFor();
      await reach('clear during stream', clear, !archived);
      assert(await running.isVisible());
      const read = () =>
        clear.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          const pane = el.closest('.scroll') ?? document.querySelector('.thread .scroll');
          return {
            active: el === document.activeElement,
            visible: !!hit && el.contains(hit),
            top: box.top,
            scroll: pane.scrollTop,
            remaining: pane.scrollHeight - pane.scrollTop - pane.clientHeight,
          };
        });
      const before = await read();
      release.resolve();
      await completed.waitFor();
      await page
        .locator('.turn')
        .getByText(/More of the same answer/)
        .first()
        .waitFor();
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      const after = await read();
      stream = { height, initiallyDisabled, before, after };
      assert(before.active && before.visible && after.active && after.remaining + after.scroll > 400);
      if (observe && !after.visible) {
        await readWrites();
        assert.deepEqual(writes, ['scan', 'create', 'submit']);
        assert.equal(received.length, 1);
        return { width, language: en ? 'en' : 'zh', stream, writes, requests: received.length };
      }
      assert(after.visible, 'Streaming pushed a focused action out of view');
      // The menu trigger is pinned in the header, so a focused trigger can
      // follow the reply all the way down without requiring a jump button.
      if (archived || after.remaining >= 72) await page.locator('.latest').waitFor();
      else assert(after.scroll > 0);
    } else {
      await page.locator('.turn').getByText(answer, { exact: true }).waitFor();
      await completed.waitFor();
    }
    const disabledAtCompletion = await clear.isDisabled();
    await readyToReview.waitFor();
    await reach(archived ? 'clear' : 'actions', clear, !archived && !stream);
    if (!archived) {
      await key('ArrowDown');
      await key('End');
      await reach('clear', page.getByRole('menuitem', { name: en ? 'Clear' : '清除', exact: true }));
    }
    await key('Enter');
    await page.getByRole('dialog').waitFor();
    await reach('cancel', button('取消 / Cancel'));
    await key('Enter');
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    assert(await selectedControl(clear), 'Clear confirmation lost focus');
    if (stream) {
      await reach('after cancel', clear);
      // Tabbing to the last turn can itself reach the bottom and hide Latest.
      await reach('timeline', page.locator(archived ? '.turn .timeline summary' : '.turn .history-trigger'));
      const gap = await page
        .locator('.scroll')
        .evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
      assert(
        stream.after.remaining >= 72 ? gap < stream.after.remaining : gap < 72,
        'Keyboard did not reach the end of the reply',
      );
      stream.timelineGap = gap;
    }
    await reach('draft', editor);
    const draft = 'Keep this draft';
    await page.keyboard.type(draft);
    await reach('save', button(en ? 'Save draft' : '保存草稿'));
    const saved = page.waitForResponse(async (r) => {
      if (r.request().method() !== 'POST' || r.url() !== web.origin + '/workbench/v1') return false;
      if (!moz) return r.request().postDataJSON().body.action === 'save';
      const { ok, result } = await r.json();
      return ok && result?.revision === 1 && Object.keys(result).length === 1;
    });
    await key('Enter');
    assert((await saved).ok());
    const list = await p.conversations.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].state, 'open');
    await readWrites();
    assert.deepEqual(writes, ['scan', 'create', 'submit', 'save']);
    assert.equal(new Set(keys).size, writes.length);
    for (const [index, key] of keys.entries()) {
      const { intent } = await read({ action: 'lookup', intent: key }, generation);
      assert.equal(intent.action, writes[index]);
      assert.equal(intent.state, 'accepted');
    }
    const stored = await read({ action: 'draft', session: list[0].id }, generation);
    assert.equal(stored.text, draft);
    assert.equal(stored.revision, 1);
    assert.equal(received.length, 1);
    assert(received[0].includes(selected) && !received[0].includes(hidden));
    assert.equal((await client.call('usage.get', { project })).requests, 1);
    assert.equal((await client.call('runs.list', { project })).length, 1);
    web.revoke();
    await page.getByText(en ? 'Connection locked' : '连接已锁定', { exact: true }).waitFor();
    assert.equal(await page.locator('.composer,.rail,dialog[open]').count(), 0);
    assert.deepEqual(errors, []);
    return {
      width,
      language: en ? 'en' : 'zh',
      tab,
      steps,
      writes,
      accepted: keys.length,
      draftRevision: stored.revision,
      disabledAtCompletion,
      requests: received.length,
      onlyQuotedLine: true,
      revoked: true,
      ...(stream ? { stream } : {}),
    };
  } catch (err) {
    console.error(JSON.stringify({ width, en, steps, writes, requests: received.length, errors }));
    throw err;
  } finally {
    release.resolve();
    await context?.close();
    await web?.close();
    client?.close();
    await daemon?.close();
    model.closeAllConnections();
    model.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

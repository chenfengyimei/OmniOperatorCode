// WB05, WB08. Branch creation uses the real local project host. Interrupt
// only the reply to the page, then compare its lookups with the host record.
import { sessionAction, sessionActionEnabled } from './web-session-actions.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';

for (const name of [
  'OPENCODE_GO_API_KEY',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNICODE_HOME',
])
  delete process.env[name];
const navigation = process.argv.includes('--navigation');
const earlyInput = process.argv.includes('--early-input');
assert(!earlyInput || navigation, '--early-input requires --navigation');
const draftRead = process.argv.includes('--draft-read');
const observe = process.argv.includes('--observe');
assert(!draftRead || !navigation, 'Choose either --draft-read or --navigation');
assert(!observe || draftRead, '--observe requires --draft-read');
const directory = process.argv
  .slice(2)
  .find((s) => !['--navigation', '--draft-read', '--observe', '--early-input'].includes(s));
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
const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
const browser = await { chromium, firefox, webkit }[engine].launch({
  headless: true,
  executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
});
const results = [];
try {
  for (const width of [320, 1420]) for (const en of [false, true]) await journey(width, en);
  assert.equal(results.length, 4, 'Branch receipt check failed');
  const passed = draftRead && results.every((r) => r.passed);
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      engine,
      browser: browser.version(),
      packaged: !!kit,
      build: JSON.parse(readFileSync(join(assets, 'manifest.json'))).build,
      ...(draftRead && { draftRead, observe, passed }),
      results,
      externalModel: false,
    }),
  );
  if (draftRead && !observe && !passed) process.exitCode = 1;
} finally {
  await browser.close();
}

async function journey(width, en) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wb-branch-')));
  const root = join(dir, 'state'),
    path = join(dir, 'project');
  const hold = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  let gate;
  const attempts = [],
    lookups = [],
    errors = [];
  const saves = [];
  const probes = ['empty', 'wrong-key', 'wrong-action', 'checking', 'missing-reference', 'wrong-decline'];
  const info = { width, language: en ? 'en' : 'zh' };
  let daemon, client, web, code, context, project, parent;
  let diagnostic;
  let stage = 'setup';
  try {
    mkdirSync(path);
    daemon = await startDaemon(root);
    client = await connect({ root, start: false });
    project = await client.projects.open({ path });
    await project.trust(true);
    parent = await project.conversations.create({ title: 'Parent' });
    const other = navigation && (await project.conversations.create({ title: 'Other' }));
    const trust = (await project.status()).revision;
    const read = (body, generation) => workbench({ project: project.id, trust, generation, body }, root);
    const { generation } = await read({ action: 'open' }, 0);
    const children = async () => (await project.conversations.list()).filter((c) => c.parent === parent.id);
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
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => {
      const events = [];
      for (const type of ['focusin', 'focusout', 'beforeinput', 'input', 'change'])
        document.addEventListener(
          type,
          (e) => {
            if (e.target.matches?.('.composer textarea') && events.length < 16)
              events.push([e.type, e.target.value.length]);
          },
          true,
        );
      window.editorEvents = events;
    });
    page.on('pageerror', () => errors.push('page error'));
    page.on('popup', () => errors.push('unexpected window'));
    async function handle(route) {
      const req = route.request();
      if (new URL(req.url()).origin !== web.origin) throw Error('external');
      if (req.method() !== 'POST') return route.continue();
      const { body, request } = req.postDataJSON();
      if (draftRead || (earlyInput && gate?.initial && body.action === 'draft')) {
        if (draftRead && body.key) {
          assert(body.action === 'save' && body.session === parent.id);
          attempts.push(body.key);
          saves.push(body.revision);
        }
        if (body.action !== 'draft' || !gate) return route.continue();
        assert(body.session === parent.id && !gate.used);
        gate.used = true;
        const reply = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 8000 });
        try {
          const { ok, result } = await reply.json();
          assert(ok);
          gate.received.resolve(result);
          await gate.release.promise;
          return await route.fulfill({ response: reply });
        } finally {
          await reply.dispose();
        }
      }
      if (navigation && (body.key || body.action === 'lookup')) {
        const step = gate;
        assert(step && !step.used);
        step.used = true;
        if (body.action === 'lookup') {
          assert.equal(body.intent, step.original);
          lookups.push(body.intent);
        } else {
          assert.equal(body.action, 'create');
          assert.equal(body.parent, step.parent);
          attempts.push(body.key);
        }
        const reply = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
        try {
          const { ok, result } = await reply.json();
          assert(ok);
          if (body.action === 'lookup') {
            assert.equal(result.intent.key, step.original);
            assert.equal(result.intent.reference, step.child);
            assert.equal(result.intent.state, 'accepted');
          } else {
            assert(result.id && result.parent === step.parent);
          }
          step.received.resolve(result);
          await step.release.promise;
          if (step.lose) return await route.abort('connectionreset');
          return await route.fulfill({ response: reply });
        } finally {
          await reply.dispose();
        }
      }
      if (body.action === 'lookup') {
        assert.equal(body.intent, attempts.at(-1));
        const probe = probes[lookups.length];
        lookups.push(body.intent);
        if (!probe) return route.continue();
        const intent =
          probe === 'empty'
            ? null
            : {
                key: probe === 'wrong-key' || probe === 'wrong-decline' ? randomUUID() : body.intent,
                action: probe === 'wrong-action' ? 'submit' : 'create',
                state:
                  probe === 'checking' ? 'checking' : probe === 'wrong-decline' ? 'declined' : 'accepted',
                ...(probe !== 'missing-reference' && { reference: (await children())[0].id }),
              };
        return route.fulfill({ json: { ok: true, request, result: { intent } } });
      }
      if (!body.key) return route.continue();
      assert.equal(body.action, 'create');
      assert.equal(body.parent, parent.id);
      attempts.push(body.key);
      if (stage === 'direct') return route.continue();
      if (stage === 'not-sent')
        return route.fulfill({ json: { ok: false, request, accepted: 'no', error: 'BUDGET' } });
      // Keep the page on the parent until both clicks have landed. Each
      // request it actually sent goes through the local gateway exactly once.
      await hold.promise;
      const reply = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
      try {
        const value = await reply.json();
        assert(value.ok && value.result.id && value.result.parent === parent.id);
        if (stage === 'late') await delayed.promise;
      } finally {
        await reply.dispose();
      }
      return route.abort('connectionreset');
    }
    await context.route('**/*', (route) =>
      handle(route).catch(async () => {
        gate?.received.resolve(null);
        errors.push('route failed');
        await route.abort().catch(() => {});
      }),
    );
    const button = (name) => page.getByRole('button', { name, exact: true });
    const branch = en ? 'Branch' : '分支';
    const inspect = page.getByTestId('branch-lookup');
    const input = page.getByRole('textbox', { name: en ? 'Message' : '消息', exact: true });
    const draftMode = page.locator('.composer .seg').getByRole('button', { name: /^(?:Chat|规划|Plan)$/ });
    const text = 'Unsaved parent draft';
    diagnostic = () =>
      page
        .evaluate(
          ({ session, text }) => {
            const editor = document.querySelector('.composer textarea');
            return {
              onParent: location.hash.endsWith('/c/' + session),
              parentSelected: document.querySelector('.sessions [aria-current]')?.title === 'Parent',
              dialog: !!document.querySelector('dialog[open]'),
              inert: !!document.querySelector('main[inert]'),
              editor: !!editor,
              focused: document.activeElement === editor,
              events: window.editorEvents,
              length: editor?.value.length,
              matches: editor?.value === text,
            };
          },
          { session: parent.id, text },
        )
        .catch(() => undefined);
    async function select(name) {
      if (width === 320) await button('Menu').click();
      await button(name).click();
      // Wait for this editor, without waiting for its WB08 draft read.
      const id =
        name === parent.info.title ? parent.id : other && name === other.info.title ? other.id : 'new';
      await page.waitForURL((url) => url.hash.endsWith('/c/' + id));
      if (id !== 'new')
        await page.locator('.sessions [aria-current][title="' + name + '"]').waitFor({ state: 'attached' });
      await input.waitFor();
    }
    async function preserved() {
      assert.equal(await input.inputValue(), text);
      assert.equal(await draftMode.getAttribute('aria-pressed'), 'true');
    }
    async function locked() {
      await inspect.waitFor();
      assert(!(await sessionActionEnabled(page, branch)));
      await preserved();
    }
    stage = 'pair';
    await page.goto(web.origin);
    const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pin.waitFor();
    assert(code && (await pin.textContent()) === code);
    if (en) await button('EN').click();
    web.allow(code, 'chat', [project.id]);
    if (draftRead) {
      const save = button(en ? 'Save draft' : '保存草稿');
      const latest = () => read({ action: 'draft', session: parent.id }, generation);
      async function response(action, trigger) {
        const [reply] = await Promise.all([
          page.waitForResponse(
            (r) => r.request().method() === 'POST' && r.request().postDataJSON().body.action === action,
          ),
          trigger(),
        ]);
        const value = await reply.json();
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
        return value;
      }
      stage = 'first-save';
      const initial = await response('draft', () => select(parent.info.title));
      assert(initial.ok && initial.result.revision === 0);
      await input.fill('Draft A');
      const first = await response('save', () => save.click());
      assert(first.ok && first.result.revision === 1);
      await input.fill('Draft B');
      await select(en ? 'New conversation' : '新建会话');
      assert.equal(await input.inputValue(), '');
      stage = 'hold-draft';
      gate = { received: Promise.withResolvers(), release: Promise.withResolvers() };
      await select(parent.info.title);
      const old = await Promise.race([gate.received.promise, delay(8500, null, { ref: false })]);
      assert(old && old.revision === 1 && old.text === 'Draft A');
      assert.equal(await input.inputValue(), 'Draft B');
      stage = 'save-newer';
      const second = await response('save', () => save.click());
      assert(second.ok && second.result.revision === 2);
      const newer = await latest();
      assert(newer.revision === 2 && newer.text === 'Draft B');
      assert.equal(await input.inputValue(), 'Draft B');
      // Deliver the real, older read only after the second save has settled.
      // An enabled composer must preserve both the text and its revision.
      stage = 'release-draft';
      const late = await response('draft', () => gate.release.resolve());
      assert(late.ok && late.result.revision === 1 && late.result.text === old.text);
      gate = undefined;
      const visible = await input.inputValue();
      assert(visible === 'Draft A' || visible === 'Draft B');
      stage = 'third-save';
      await input.fill('Draft C');
      const third = await response('save', () => save.click());
      const final = await latest();
      assert.deepEqual(saves.slice(0, 2), [0, 1]);
      assert.equal(attempts.length, 3);
      assert.equal(new Set(attempts).size, 3);
      const intent = (await read({ action: 'lookup', intent: attempts[2] }, generation)).intent;
      assert(intent.key === attempts[2] && intent.action === 'save');
      const saved = saves[2] === 2;
      if (saved) {
        assert(third.ok && third.result.revision === 3 && intent.state === 'accepted');
        assert(final.revision === 3 && final.text === 'Draft C');
      } else {
        assert(saves[2] === 1 && third.error === 'CONFLICT' && intent.state === 'declined');
        assert(final.revision === 2 && final.text === 'Draft B');
      }
      assert.equal((await client.call('runs.list', { project: project.id })).length, 0);
      assert.equal((await client.call('usage.get', { project: project.id })).requests, 0);
      assert.equal((await project.approvals()).length, 0);
      assert.deepEqual(errors, []);
      results.push({
        ...info,
        delayedRevision: old.revision,
        saveBases: saves,
        keptNewer: visible === 'Draft B',
        finalSave: intent.state,
        hostRevision: final.revision,
        modelRequests: 0,
        approvals: 0,
        passed: visible === 'Draft B' && saved,
      });
      return;
    }
    stage = 'first-edit';
    if (earlyInput)
      gate = { initial: true, received: Promise.withResolvers(), release: Promise.withResolvers() };
    await select(parent.info.title);
    if (earlyInput) {
      const empty = await Promise.race([gate.received.promise, delay(8500, null, { ref: false })]);
      assert(empty?.revision === 0 && empty.text === '');
      const save = button(en ? 'Save draft' : '保存草稿');
      assert(await save.isDisabled());
      await input.pressSequentially(text);
      assert.equal(await input.inputValue(), text);
      stage = 'first-draft-reply';
      gate.release.resolve();
      await save.and(page.locator(':enabled')).waitFor();
      gate = undefined;
    } else await input.fill(text);
    assert.equal(await input.inputValue(), text);
    await draftMode.click();
    if (other) {
      async function intercept(target, lose = false, prior) {
        gate = {
          parent: target.id,
          original: prior?.key,
          child: prior?.child,
          received: Promise.withResolvers(),
          release: Promise.withResolvers(),
          lose,
        };
        await (prior ? inspect : await sessionAction(page, branch)).click();
        const result = await Promise.race([gate.received.promise, delay(8500, null, { ref: false })]);
        assert(result);
        return { child: result.id, key: attempts.at(-1) };
      }
      async function finish() {
        gate.release.resolve();
        await page
          .locator('.feed [role="status"]')
          .filter({ hasText: /Creating branch|正在创建分支/ })
          .waitFor({ state: 'detached' });
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
      }
      const origin = page.url();
      stage = 'late-create-search';
      await intercept(parent);
      await page.keyboard.press('Control+k');
      const search = page.locator('dialog [data-search]');
      await search.fill('Parent');
      await finish();
      assert.equal(page.url(), origin);
      assert(await search.evaluate((n) => n === document.activeElement && n.value === 'Parent'));
      await page.keyboard.press('Escape');
      await page.locator('dialog[open]').waitFor({ state: 'detached' });
      await page.locator('main[inert]').waitFor({ state: 'detached' });
      await preserved();
      stage = 'two-parents';
      const a = await intercept(parent, true);
      gate.release.resolve();
      await locked();
      await select(other.info.title);
      await input.fill('Second draft');
      const b = await intercept(other, true);
      gate.release.resolve();
      await inspect.waitFor();
      assert(!(await sessionActionEnabled(page, branch)));
      await select(parent.info.title);
      await locked();
      stage = 'late-lookup-return';
      await intercept(parent, false, a);
      await button('Inspector').click();
      await page.locator('#inspector').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#inspector').waitFor({ state: 'hidden' });
      await finish();
      assert.equal(page.url(), origin);
      await preserved();
      await select(other.info.title);
      assert.equal(await input.inputValue(), 'Second draft');
      stage = 'independent-lookup';
      await intercept(other, false, b);
      gate.release.resolve();
      await page.waitForURL((url) => url.hash.endsWith('/c/' + b.child));
      assert.deepEqual(lookups, [a.key, b.key]);
      assert.equal(attempts.length, 3);
      assert.equal(new Set(attempts).size, 3);
      const rows = await project.conversations.list();
      assert.equal(rows.length, 5);
      assert.equal((await children()).length, 2);
      assert(rows.some((c) => c.id === b.child && c.parent === other.id));
      assert.equal((await client.call('runs.list', { project: project.id })).length, 0);
      assert.equal((await client.call('usage.get', { project: project.id })).requests, 0);
      assert.equal((await project.approvals()).length, 0);
      assert.deepEqual(errors, []);
      results.push({
        ...info,
        ...(earlyInput && { editedBeforeDraft: true }),
        searchKept: true,
        inspectorReturnKept: true,
        parents: 2,
        drafts: 2,
        children: 3,
        lookups: lookups.length,
        lostReplies: 2,
        modelRequests: 0,
        approvals: 0,
      });
      return;
    }
    stage = 'double-click';
    const lost = page.waitForEvent(
      'requestfailed',
      (r) => r.method() === 'POST' && r.postDataJSON().body.parent === parent.id,
    );
    await Promise.all([lost, (await sessionAction(page, branch)).dblclick().finally(() => hold.resolve())]);
    stage = 'lost-reply';
    await locked();
    assert.equal(attempts.length, 1);
    const first = await children();
    assert.equal(first.length, 1);
    const { intent } = await read({ action: 'lookup', intent: attempts[0] }, generation);
    assert(intent.key === attempts[0] && intent.action === 'create' && intent.state === 'accepted');
    assert.equal(intent.reference, first[0].id);
    stage = 'remount';
    await select(en ? 'New conversation' : '新建会话');
    assert.equal(await input.inputValue(), '');
    await select(parent.info.title);
    await locked();
    const check = async () => {
      const [reply] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().method() === 'POST' && r.request().postDataJSON().body.action === 'lookup',
        ),
        inspect.click(),
      ]);
      return (await reply.json()).result.intent;
    };
    for (const probe of probes) {
      stage = probe;
      await check();
      await locked();
    }
    stage = 'confirmed';
    const accepted = await check();
    assert(accepted.key === intent.key && accepted.action === 'create' && accepted.state === 'accepted');
    assert.equal(accepted.reference, first[0].id);
    await inspect.waitFor({ state: 'hidden' });
    assert.equal(lookups.length, probes.length + 1);
    assert.equal(attempts.length, 1);
    assert.equal((await children()).length, 1);
    await select(parent.info.title);
    await preserved();
    stage = 'not-sent';
    await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.request().postDataJSON().body.parent === parent.id,
      ),
      (await sessionAction(page, branch)).click(),
    ]);
    await (await sessionAction(page, branch)).and(page.locator(':enabled')).waitFor();
    assert.equal((await read({ action: 'lookup', intent: attempts.at(-1) }, generation)).intent, null);
    assert.equal((await children()).length, 1);
    await preserved();
    stage = 'direct';
    const [reply] = await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.request().postDataJSON().body.parent === parent.id,
      ),
      (await sessionAction(page, branch)).click(),
    ]);
    const second = (await reply.json()).result;
    assert(second.id && second.id !== first[0].id && second.parent === parent.id);
    await page.waitForURL((url) => url.hash.endsWith('/c/' + second.id));
    assert.equal(await input.inputValue(), '');
    await select(parent.info.title);
    await preserved();
    // A second client archives the parent while the accepted reply is in
    // flight. The draft in the unrelated editor must remain in the foreground.
    stage = 'late';
    const late = page.waitForEvent(
      'requestfailed',
      (r) => r.method() === 'POST' && r.postDataJSON().body.parent === parent.id,
    );
    await Promise.all([
      page.waitForRequest((r) => r.method() === 'POST' && r.postDataJSON().body.parent === parent.id),
      (await sessionAction(page, branch)).click(),
    ]);
    await select(en ? 'New conversation' : '新建会话');
    await input.fill('Unrelated draft');
    await parent.change('archive');
    delayed.resolve();
    await late;
    assert.equal(await input.inputValue(), 'Unrelated draft');
    assert.equal(await inspect.count(), 0);
    stage = 'archived';
    if (width === 320) await button('Menu').click();
    await button(en ? 'Archive' : '归档').click();
    await button(parent.info.title).click();
    await inspect.waitFor();
    assert(!(await sessionActionEnabled(page, branch)));
    assert(!(await sessionActionEnabled(page, en ? 'Restore' : '恢复')));
    const archived = await check();
    assert(archived.key === attempts.at(-1) && archived.state === 'accepted');
    await page.waitForURL((url) => url.hash.endsWith('/c/' + archived.reference));
    assert((await children()).some((c) => c.id === archived.reference));
    stage = 'host';
    const rows = await project.conversations.list();
    assert.equal(rows.length, 4);
    assert.equal((await children()).length, 3);
    assert.equal(attempts.length, 4);
    assert.equal(new Set(attempts).size, 4);
    assert.equal(lookups.length, probes.length + 2);
    assert.equal((await client.call('runs.list', { project: project.id })).length, 0);
    assert.equal((await client.call('usage.get', { project: project.id })).requests, 0);
    assert.equal((await project.approvals()).length, 0);
    assert.deepEqual(errors, []);
    results.push({
      ...info,
      doubleClickCreates: 1,
      lostReplies: 2,
      remounted: true,
      probes,
      lookups: lookups.length,
      draftKept: true,
      directCreates: 1,
      notSent: 1,
      unrelatedDraftKept: true,
      archivedRecovery: true,
      children: 3,
      modelRequests: 0,
      approvals: 0,
    });
  } catch (error) {
    // Keep signed requests, temporary paths, page contents and identifiers out of logs.
    const line = Number(error.stack?.match(/web-branch\.mjs:(\d+):/)?.[1]) || null;
    const rows = await project?.conversations.list().catch(() => undefined);
    const children = rows?.filter((c) => c.parent === parent?.id).length;
    console.error(
      JSON.stringify({
        ...info,
        stage,
        line,
        failure: error.name,
        view: await diagnostic?.(),
        attempts: attempts.length,
        keys: new Set(attempts).size,
        children,
        lookups: lookups.length,
        errors,
      }),
    );
  } finally {
    gate?.release.resolve();
    hold.resolve();
    delayed.resolve();
    await context?.close();
    await web?.close();
    client?.close();
    await daemon?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

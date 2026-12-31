// Keyboard- and viewport-specific checks. All state is isolated, no model request.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { trialBuild } from './web-trial-build.mjs';

for (const name of [
  'OPENCODE_GO_API_KEY',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNI_CONTAINER_FIXTURE',
  'OMNICODE_HOME',
])
  delete process.env[name];
const args = process.argv.slice(2);
const frames = args.includes('--theme-frames');
const observe = args.includes('--observe');
const audit = frames || args.includes('--contrast') ? await import('../tests/web/contrast.ts') : undefined;
const moz = args.includes('--moz-firefox');
const input = args.find((arg) => !arg.startsWith('--'));
assert(!observe || (frames && input), 'Observe only a packaged theme trial');
assert(!frames || !args.includes('--contrast'));
const kit = input && realpathSync(input);
const base = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (name) =>
  import(kit ? pathToFileURL(join(base, name, 'dist/index.js')).href : '@omnioperator/' + name);
const { startDaemon } = await pkg('product-daemon'),
  { connect } = await pkg('product-sdk'),
  { startWeb } = await pkg('web-gateway');
const assets = join(base, kit ? 'omnicode' : 'cli', 'dist/web');
const { manifest, archived } = trialBuild(assets, kit);
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oc-focus-')));
const root = join(dir, 'state'),
  source = join(dir, '演示项目');
let daemon,
  client,
  browser,
  web,
  code,
  hints = 0;
const errors = [],
  checks = [];
const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
if (moz)
  assert(engine === 'firefox' && process.env.OMNI_WEB_EXECUTABLE, 'Select the verified Firefox executable');
try {
  mkdirSync(source);
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const p = await client.projects.open({ path: source });
  await p.trust(true);
  if (audit) {
    mkdirSync(join(source, 'src'));
    writeFileSync(join(source, 'src', audit.filename), audit.contents);
    assert.equal((await client.call('workspace.scan', { project: p.id })).files, 1);
  }
  web = await startWeb({
    root,
    assets,
    notice: (c) => {
      code = c;
    },
    requestDirectory: () => {
      hints++;
    },
  });
  await web.register(source);
  browser = await { chromium, firefox, webkit }[engine].launch({
    ...(moz && { channel: 'moz-firefox', args: ['--no-remote'] }),
    headless: true,
    executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
  });
  const viewports = audit ? [320, 1400] : [320, 640, 1024, 1400];
  const cases = (audit ? viewports : [320]).flatMap((width) => [false, true].map((en) => ({ width, en })));
  for (const { width, en } of cases) {
    const ctx = await browser.newContext({
      viewport: { width, height: width === 320 ? 480 : 810 },
      locale: 'zh-CN',
      serviceWorkers: 'block',
      reducedMotion: frames ? 'no-preference' : 'reduce',
      colorScheme: en ? 'dark' : 'light',
      ...(!audit && en && engine === 'chromium' ? { forcedColors: 'active' } : {}),
    });
    await ctx.route('**/*', (r) =>
      new URL(r.request().url()).origin === web.origin ? r.continue() : r.abort(),
    );
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.name));
    page.setDefaultTimeout(6000);
    const key = (k) => page.keyboard.press(k);
    const focus = async (selector) =>
      page.waitForFunction((s) => document.activeElement?.matches(s), selector);
    const activate = async (selector) => {
      await page.locator(selector).focus();
      await key('Enter');
    };
    const tabTo = async (selector, way) => {
      for (let i = 0; i < 45; i++) {
        if (await page.evaluate((s) => document.activeElement?.matches(s), selector)) return;
        await key(way);
      }
      assert.fail(way + ' did not reach ' + selector);
    };
    const openInspector = async () => {
      await activate('button[aria-label="Inspector"]');
      // Split layouts restore focus to the last active pane, including Main.
      await focus('.primary-strip .active, .inspector .active');
      await tabTo('.inspector .active', 'Tab');
    };
    const fits = async (selector) =>
      assert.deepEqual(
        await page
          .locator(selector)
          .evaluate((el) => [
            el.scrollWidth <= el.clientWidth + 1,
            el.getBoundingClientRect().right <= innerWidth + 1,
          ]),
        [true, true],
        selector + ' overflows',
      );
    const cycle = async (selector) => {
      for (const way of ['Tab', 'Shift+Tab']) {
        const active = await page.evaluateHandle(() => document.activeElement);
        let loop = false;
        let moves = 0;
        for (let i = 0; i < 45; i++) {
          await key(way);
          assert(
            await page.evaluate((s) => Boolean(document.activeElement?.closest(s)), selector),
            way + ' escaped ' + selector,
          );
          if (await page.evaluate((start) => start === document.activeElement, active)) {
            assert(moves > 0, way + ' stuck on the first control in ' + selector);
            loop = true;
            break;
          }
          moves++;
        }
        await active.dispose();
        assert(loop, way + ' never cycled in ' + selector);
      }
    };
    await page.goto(web.origin);
    await page
      .getByTestId('pairing')
      .filter({ hasText: /^\d{6}$/ })
      .waitFor();
    if (en) await page.getByRole('button', { name: 'EN', exact: true }).click();
    await fits('.pair');
    assert.equal(await page.getByTestId('pairing').textContent(), code);
    web.allow(code, audit ? 'chat' : 'read');
    await page.locator('.top').waitFor();
    if (!archived) {
      if (width === 320) await activate('.toggle');
      await activate('.rail .new');
      await page.locator('.conversation-view').waitFor();
    }
    await fits('.top');
    if (audit) {
      checks.push(...(frames ? await audit.themeFrames(page, en) : await audit.contrast(page, en)));
      await ctx.close();
      web.revoke();
      continue;
    }
    await activate('.toggle');
    await focus('.rail .project');
    assert(await page.locator('main').evaluate((el) => el.inert));
    assert.equal(await page.getByRole('dialog', { name: en ? 'Project navigation' : '项目导航' }).count(), 1);
    await cycle('.rail');
    await key('Enter');
    await page.locator('dialog[open]').waitFor();
    if (!en) {
      await page.getByRole('button', { name: '添加本机项目' }).click();
      await page.getByText(/已通知本机终端/).waitFor();
      assert.equal(hints, 1);
    }
    await key('Escape');
    await focus('.rail .project');
    await key('Escape');
    await focus('.toggle');
    await openInspector();
    assert.equal(await page.getByRole('complementary', { name: en ? 'Inspector' : '会话侧栏' }).count(), 1);
    assert.equal(await page.getByRole('dialog').count(), 0);
    await fits('.inspector header');
    assert(!(await page.locator('main').evaluate((el) => el.inert)));
    if (await page.locator('.primary-strip:visible').count()) {
      // The divider follows both tab groups. Traverse back through the same controls.
      await tabTo('.inspector-divider', 'Tab');
      await tabTo('.inspector .active', 'Shift+Tab');
      await tabTo('.primary-strip .active', 'Shift+Tab');
    } else {
      await key('Shift+Tab');
      await focus('.inspector-divider');
    }
    await key('Shift+Tab');
    await focus('main *');
    await key('Escape');
    await focus('button[aria-label="Inspector"]');
    await key('Control+k');
    await focus('input[data-search]');
    await key('Escape');
    await focus('button[aria-label="Inspector"]');
    await activate('.toggle');
    await focus('.rail .project');
    await page.setViewportSize({ width: 1400, height: 810 });
    await page.locator('.drawer').waitFor({ state: 'detached' });
    await openInspector();
    assert(!(await page.locator('main').evaluate((el) => el.inert)));
    await page.locator('.rail .project').focus();
    await page.setViewportSize({ width: 1024, height: 680 });
    await focus('.rail .project');
    assert(!(await page.locator('main').evaluate((el) => el.inert)));
    assert.equal(await page.locator('.inspector-divider').getAttribute('aria-orientation'), 'vertical');
    await key('Escape');
    await focus('button[aria-label="Inspector"]');
    await activate('button[aria-label="Collapse"]');
    await focus('.toggle');
    await key('Enter');
    await focus('.rail .project');
    await page.setViewportSize({ width: 640, height: 480 });
    await focus('.toggle');
    assert(!(await page.locator('main').evaluate((el) => el.inert)));
    await fits('.top');
    checks.push({
      language: en ? 'en' : 'zh',
      forcedColors: await page.evaluate(() => matchMedia('(forced-colors:active)').matches),
      reducedMotion: await page.evaluate(() => matchMedia('(prefers-reduced-motion:reduce)').matches),
    });
    await ctx.close();
    web.revoke();
  }
  assert.deepEqual(errors, []);
  assert.equal((await (await fetch(web.origin + '/info')).json()).build, manifest.build);
  if (audit) {
    assert.equal((await client.call('usage.get', { project: p.id })).requests, 0);
    assert.deepEqual(await p.conversations.list(), []);
  }
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      build: manifest.build,
      packaged: !!kit,
      version: browser.version(),
      ...(moz && { channel: 'moz-firefox' }),
      ...(frames && { frames, observe }),
      engine,
      viewports,
      checks,
      hints,
      externalModel: false,
    }),
  );
  if (frames) {
    assert.equal(checks.length, viewports.length * 4);
    if (!observe)
      assert(
        checks.every((c) => c.failed === 0),
        'Theme switch contrast failed',
      );
  } else if (audit) {
    const failures = checks.flatMap((row) =>
      Object.entries(audit.limits)
        .filter(([k, min]) => !(row[k] >= min))
        .map(([k]) => [row.language, row.theme, row.width, k, row[k]]),
    );
    assert.equal(checks.length, viewports.length * 4);
    assert.deepEqual(failures, [], 'Workbench contrast, navigation or target size failed');
  }
} finally {
  await browser?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

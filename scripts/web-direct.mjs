// The same private document used by the local launcher, in an isolated browser.
// No OS associations, real project, existing browser profile or model.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startDaemon } from '@omnioperator/product-daemon';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium, firefox, webkit } from 'playwright-core';
import { launchDocument } from '../services/web/dist/desktop.js';

for (const name of [
  'OPENCODE_GO_API_KEY',
  'OMNICODE_HOME',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[name];
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omni-direct-')));
const root = join(dir, 'profile'),
  source = join(dir, '项目 A'),
  other = join(dir, '项目 B');
const file = join(root, 'launch.html');
let daemon, web, browser;
try {
  mkdirSync(source);
  mkdirSync(other);
  daemon = await startDaemon(root);
  // Only the isolated gateway's page clock advances. Leave the journal and
  // browser on real time and restore the process clock before any test actions.
  const now = Date.now;
  let offset = 0;
  let native;
  let prompts = 0;
  try {
    Date.now = () => now() + offset;
    web = await startWeb({
      root,
      assets: resolve('interfaces/cli/dist/web'),
      async confirmBrowser(address, code, paths, signal) {
        prompts++;
        assert.equal(address, web.origin);
        assert.deepEqual(paths, [source, other]);
        assert(!signal.aborted);
        assert.match(code, /^[0-9A-F]{8}$/);
        assert(native);
        native.shown.resolve(code);
        return native.choice.promise;
      },
    });
  } finally {
    Date.now = now;
  }
  const a = await web.register(source, true);
  await web.register(other, true);
  const origin = web.origin;
  const grant = web.prepareLaunch(a.id, () => rmSync(file, { force: true }));
  writeFileSync(file, launchDocument(origin, grant.token), { flag: 'wx', mode: 0o600 });
  const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
  const app = process.argv.includes('--app');
  const options = {
    headless: true,
    ...(process.env.OMNI_WEB_EXECUTABLE ? { executablePath: process.env.OMNI_WEB_EXECUTABLE } : {}),
  };
  let context;
  if (app) {
    assert.equal(engine, 'chromium');
    browser = context = await chromium.launchPersistentContext(join(dir, 'browser'), {
      ...options,
      ...(!options.executablePath && { channel: 'chromium' }),
      ignoreDefaultArgs: ['about:blank'],
      args: ['--app=' + pathToFileURL(file).href],
    });
  } else {
    browser = await { chromium, webkit, firefox }[engine].launch(options);
    context = await browser.newContext();
  }
  context.setDefaultTimeout(6000);
  const page = app ? (context.pages()[0] ?? (await context.waitForEvent('page'))) : await context.newPage();
  const requests = [];
  const reloads = new Set();
  const sequenced = new Set();
  const errors = [];
  page.on('request', (r) => {
    if (r.url().startsWith(origin)) {
      const cmd = r.url().endsWith('/workbench/v1') ? r.postDataJSON().body.action : r.method();
      const reload = r.headers()['x-omni-reload'];
      if (cmd === 'pair' && reload) reloads.add(reload);
      if (cmd === 'open' && r.headers()['x-omni-sequence']) sequenced.add(r.postDataJSON().connection);
      requests.push([cmd, !!reload]);
    }
    if (
      !(r.url().startsWith(origin + '/') || r.url() === pathToFileURL(file).href) ||
      r.url().includes(grant.token)
    )
      errors.push('unexpected location');
  });
  page.on('pageerror', () => errors.push('page error'));
  const ready = async (tab = page) => {
    await tab.locator('main .composer textarea').waitFor();
    await tab.locator('main .welcome h1').waitFor();
    assert.match(tab.url(), /\/c\/new$/);
    assert.equal(await tab.getByTestId('workbench-overview').count(), 0);
    assert.equal(
      await tab.getByRole('button', { name: 'Super', exact: true }).getAttribute('aria-pressed'),
      'true',
    );
  };
  // pagehide sends a signed keepalive. Advance the simulated gateway clock
  // only after the gateway has actually seen the closing tab leave.
  const expireHandoff = async (remaining) => {
    const claimed = () => web.list().filter((row) => row.claimed).length;
    for (let i = 0; i < 100 && claimed() > remaining; i++) await new Promise((done) => setTimeout(done, 20));
    assert.equal(claimed(), remaining);
    offset += 11000;
  };
  const closed = async (tab) => {
    await tab.getByRole('heading', { name: '连接本机工作台', exact: true }).waitFor();
    assert.equal(await tab.locator('[data-testid=pairing],.rail,.composer').count(), 0);
    assert(!/连接已锁定|配对|allow |等待本机授权/.test(await tab.locator('body').textContent()));
  };
  try {
    if (!app) {
      // Open the public link before the launcher tab is even created.
      // It must start empty, then enter the same project without a reload.
      const early = await context.newPage();
      await early.goto(origin);
      await closed(early);
      assert.equal(web.list().length, 0);
      await page.goto(pathToFileURL(file).href, { waitUntil: 'commit' });
      await ready(early);
      assert(early.url().startsWith(origin + '/#/p/' + a.id + '/'));
      assert.equal(
        await early.evaluate(() => performance.getEntriesByType('navigation')[0].type),
        'navigate',
      );
      assert.equal(prompts, 0);
      await ready();
      assert.equal(web.list().filter((row) => row.claimed).length, 2);
      await early.goto('about:blank');
      await early.close();
      await page.bringToFront();
      await expireHandoff(1);
    }
    await ready();
    const field = page.locator('main .composer textarea');
    await page.locator('.model-picker-trigger').filter({ hasText: '连接模型' }).waitFor();
    assert.equal(await page.locator('.build-preflight,.turn-preview').count(), 0);
    if (!app) assert(await field.evaluate((el) => document.activeElement === el));
    if (process.env.OMNI_WEB_SCREENSHOTS) {
      mkdirSync(process.env.OMNI_WEB_SCREENSHOTS, { recursive: true });
      await page.screenshot({ path: join(process.env.OMNI_WEB_SCREENSHOTS, 'start.png') });
    }
    await field.fill('请做个主页');
    await page.getByText(/请先在输入框右下角连接模型/).waitFor();
    await field.press('Enter');
    assert.equal(await field.inputValue(), '请做个主页');
    await field.fill('');
    assert(!existsSync(file));
    assert.equal(await page.getByTestId('pairing').count(), 0);
    assert(page.url().startsWith(origin + '/#/p/' + a.id + '/'));
    assert.deepEqual(
      web.list().map(({ mode, claimed }) => [mode, claimed]),
      [['work', true]],
    );
    const id = web.list()[0].id;
    assert(sequenced.has(id));
    const original = page.url();
    assert.match(original, /\/c\/new$/);
    for (const removed of ['owa', 'settings']) {
      await page.goto(original.replace('/c/', '/' + removed + '/'));
      await page.getByText('此链接不可用', { exact: true }).waitFor();
      assert.equal(await page.locator('.shell').count(), 0);
      await page.getByRole('button', { name: '打开授权项目' }).click();
      await ready(page);
      assert.equal(page.url(), original);
      assert.equal(web.list()[0]?.id, id);
    }
    // A browser may place the tab in the back/forward cache. This pagehide
    // must not revoke a direct grant that will return to the same window.
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await ready();
    assert.equal(web.list()[0]?.id, id);
    offset += 31 * 60000;
    assert.equal(web.list()[0]?.id, id);
    await page.locator('.rail .project').click();
    await page.locator('dialog[open]').waitFor();
    assert.equal(await page.getByText(/锁定页面|断开此窗口/).count(), 0);
    await page.keyboard.press('Escape');
    await context.setOffline(true);
    await page.locator('.reconnect').waitFor();
    offset += 9 * 3600000;
    if (process.env.OMNI_WEB_SCREENSHOTS)
      await page.screenshot({ path: join(process.env.OMNI_WEB_SCREENSHOTS, 'reconnecting.png') });
    await context.setOffline(false);
    await page.locator('.curtain').waitFor({ state: 'hidden' });
    await ready();
    assert.equal(web.list()[0]?.id, id);
    assert.equal(requests.filter(([name]) => name === 'pair').length, 1);
    // The local address itself confers no access. Only this browser profile
    // has the new gateway's non-exportable key, including after all tabs close.
    if (!app) {
      const foreign = await browser.newPage();
      await foreign.goto(page.url());
      await closed(foreign);
      await foreign.reload();
      await closed(foreign);
      assert.deepEqual(
        web.list().map((row) => row.id),
        [id],
      );
      await foreign.close();
    }
    const copy = await context.newPage();
    await copy.goto(page.url());
    await ready(copy);
    assert.equal(copy.url(), page.url());
    assert.equal(web.list().filter((row) => row.claimed).length, 2);
    // Simulate an actual lost pagehide, with a second live tab in the same
    // browser. A plain reload must replace only the orphaned page grant.
    const lostRelease =
      engine === 'chromium' && (await copy.evaluate(() => !!window.navigation?.currentEntry?.key));
    if (lostRelease) {
      const prior = web.list().find((row) => row.id !== id && row.claimed);
      assert(prior);
      let dropped = 0;
      let replacements = 0;
      const drop = async (route) => {
        const req = route.request();
        const { body, connection } = req.postDataJSON();
        if (connection === prior.id && body.action === 'lock') {
          dropped++;
          return route.abort('connectionreset');
        }
        if (body.action === 'pair' && req.headers()['x-omni-reconnect']) replacements++;
        return route.continue();
      };
      await context.route(origin + '/workbench/v1', drop);
      try {
        await copy.reload();
        await ready(copy);
      } finally {
        await context.unroute(origin + '/workbench/v1', drop);
      }
      assert.equal(dropped, 1);
      assert.equal(replacements, 1);
      const live = web.list();
      assert(live.some((p) => p.id === id && p.claimed));
      assert(!live.some((p) => p.id === prior.id), 'Lost release left an orphaned direct page');
      assert.equal(live.filter((p) => p.claimed).length, 2);
    }
    await copy.goto('about:blank');
    await copy.close();
    await page.bringToFront();
    await expireHandoff(1);
    assert.equal(prompts, 0);
    // Leave the browser with no workbench tabs, expire all navigation
    // transfers, then enter through the plain address and a fresh page key.
    await page.goto(origin + '/info');
    await expireHandoff(0);
    await page.goto(origin);
    await ready();
    assert.equal(web.list().filter((p) => p.claimed).length, 1);
    assert(!web.list().some((p) => p.id === id && p.claimed));
    assert.equal(prompts, 0);
    const repeat = await context.request.post(origin + '/launch', {
      headers: {
        Origin: 'null',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Dest': 'document',
      },
      data: 'launch=' + grant.token,
    });
    assert.equal(repeat.status(), 401);
    assert(!(await repeat.text()).includes('name="omni-launch"'));
    const before = page.url();
    const navigation = await page.evaluate(() => !!window.navigation?.currentEntry?.id);
    for (let n = 0; n < 14; n++) {
      await page.reload();
      await ready();
      assert.equal(page.url(), before);
    }
    if (navigation) assert.equal(reloads.size, 14);
    let fallback = 0;
    const late = async (route) => {
      const r = route.request();
      if (r.postDataJSON().body.action === 'pair') {
        if (r.headers()['x-omni-reload']) offset += 11000;
        if (r.headers()['x-omni-reconnect']) fallback++;
      }
      return route.continue();
    };
    await page.route(origin + '/workbench/v1', late);
    await page.reload();
    await ready();
    await page.unroute(origin + '/workbench/v1', late);
    assert.equal(page.url(), before);
    assert.equal(fallback, 1);
    offset += 11000;
    const [fresh] = web.list();
    assert(fresh.claimed && fresh.id !== id && fresh.mode === 'work');
    assert(sequenced.has(fresh.id));
    offset += 48 * 3600000;
    assert.equal(web.list()[0]?.id, fresh.id);
    assert.equal(web.list().length, 1);
    assert.deepEqual(
      await page.evaluate(() => [
        localStorage.length,
        sessionStorage.length,
        document.cookie,
        document.querySelector('meta[name=omni-launch]'),
      ]),
      [0, 0, '', null],
    );
    assert.deepEqual(errors, []);
    assert(!requests.some(([name]) => ['create', 'submit', 'prepare', 'confirm', 'decide'].includes(name)));
    web.revoke(fresh.id);
    await page.reload();
    await closed(page);
    assert.equal(web.list().length, 0);
    // An explicit lock must revoke immediately, even on a browser that
    // supports refresh. A later reload cannot recover that direct grant.
    const again = web.prepareLaunch(a.id, () => rmSync(file, { force: true }));
    writeFileSync(file, launchDocument(origin, again.token), { flag: 'wx', mode: 0o600 });
    let opening = 0;
    const dropOpen = async (route) => {
      if (route.request().postDataJSON().body.action === 'open' && ++opening === 1)
        return route.abort('connectionreset');
      return route.continue();
    };
    await page.route(origin + '/workbench/v1', dropOpen);
    await page.goto(pathToFileURL(file).href, { waitUntil: 'commit' });
    await page.locator('.reconnect').waitFor();
    await ready();
    assert.equal(opening, 2);
    await page.unroute(origin + '/workbench/v1', dropOpen);
    const connected = web.list().find((row) => row.claimed);
    assert(connected?.mode === 'work');
    await page.getByRole('button', { name: '打开设置', exact: true }).click();
    await page.getByRole('button', { name: '当前项目', exact: true }).click();
    await page.locator('.connection-summary[data-scope=work]').waitFor();
    assert(!(await page.locator('main').textContent()).includes(connected.id));
    const disconnect = (target) => target.getByRole('button', { name: '断开此窗口', exact: true });
    assert.equal(await disconnect(page).count(), 0);
    await page.getByText('连接管理', { exact: true }).click();
    await disconnect(page).click();
    const confirmation = page.getByRole('dialog', { name: '要断开此窗口吗？' });
    await confirmation.waitFor();
    await page.keyboard.press('Escape');
    await confirmation.waitFor({ state: 'detached' });
    assert(web.list().some((row) => row.id === connected.id && row.claimed));
    await disconnect(page).click();
    await disconnect(confirmation).click();
    await page.getByRole('heading', { name: '已断开此窗口', exact: true }).waitFor();
    assert(!web.list().some((row) => row.id === connected.id));
    await page.reload();
    await closed(page);
    assert.equal(web.list().length, 0);
    assert.equal(prompts, 0);
    // The first connection from another profile needs a local confirmation.
    // The browser never chooses paths or gains access when it is cancelled.
    for (const approved of [false, true]) {
      native = { shown: Promise.withResolvers(), choice: Promise.withResolvers() };
      const connect = page.getByRole('button', { name: '连接此浏览器', exact: true });
      await connect.click();
      await page.locator('.browser-confirm .digits').waitFor();
      const code = await Promise.race([
        native.shown.promise,
        new Promise((_, reject) =>
          setTimeout(() => reject(Error('Local confirmation timed out')), 4000).unref(),
        ),
      ]);
      assert.equal(await page.locator('.browser-confirm .digits').textContent(), code);
      assert.equal(web.list().length, 0);
      native.choice.resolve(approved);
      if (approved) {
        await ready();
        assert.equal(web.list().filter((row) => row.claimed).length, 1);
        await page.goto(origin + '/info');
        await page.goto(origin);
        await ready();
      } else {
        await page.getByText('已取消连接，未授予访问权限。').waitFor();
        assert.equal(web.list().length, 0);
        await new Promise((done) => setTimeout(done, 5100));
      }
    }
    assert.equal(prompts, 2);
    if (!app) {
      // Without navigation entries even a normal reload needs a browser
      // signature. A fresh profile with no IndexedDB may still use the
      // launcher, but sharing the URL must not transfer its page grant.
      const noNavigation = await context.newPage();
      await noNavigation.addInitScript(() =>
        Object.defineProperty(window, 'navigation', { value: undefined }),
      );
      await noNavigation.goto(origin);
      await ready(noNavigation);
      await noNavigation.reload();
      await ready(noNavigation);
      await noNavigation.close();
      const isolated = await browser.newContext();
      await isolated.addInitScript(() => Object.defineProperty(window, 'indexedDB', { value: undefined }));
      const blocked = await isolated.newPage();
      const once = web.prepareLaunch(a.id, () => rmSync(file, { force: true }));
      writeFileSync(file, launchDocument(origin, once.token), { flag: 'wx', mode: 0o600 });
      await blocked.goto(pathToFileURL(file).href, { waitUntil: 'commit' });
      await ready(blocked);
      const empty = await isolated.newPage();
      await empty.goto(origin);
      await closed(empty);
      assert.equal(prompts, 2);
      await isolated.close();
    }
    assert(!requests.some(([name]) => ['create', 'submit', 'prepare', 'confirm', 'decide'].includes(name)));
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        engine,
        version: context.browser().version(),
        app,
        direct: 'work',
        landing: 'Super, no conversation created',
        copy: 'same browser only',
        reopen: 'plain address after last tab',
        expiredHandoff: 'recovered',
        lostRelease: lostRelease ? 'recovered, peer retained' : 'not tested',
        native: 'simulated cancel, accept and reconnect',
        earlyLink: app ? 'not tested' : 'auto-connected',
        noNavigation: app ? 'not tested' : 'reloaded',
        noStorage: app ? 'not tested' : 'launcher only',
        replay: 'denied',
        reload: '14 consecutive',
        idle: '31m+9h+48h simulated',
        reconnect: 'same page and open retry',
        revoked: 'denied',
        locked: 'denied',
        externalModel: false,
      }),
    );
  } catch (error) {
    console.error({
      requests: requests.slice(0, 24),
      errors,
      pages: web.list().map(({ claimed, mode }) => ({ claimed, mode })),
    });
    throw error;
  }
} finally {
  await browser?.close();
  await web?.close();
  await daemon?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

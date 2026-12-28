// Isolated WB04 journey. Only the native dialog responses are simulated.
// Page grants, SDK registration, project hosts, file index and browser are real.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startDaemon } from '@omnioperator/product-daemon';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium } from 'playwright-core';
import { launchDocument } from '../services/web/dist/desktop.js';
import { pendingDirectory } from '../services/web/dist/directory.js';

for (const key of [
  'OPENCODE_GO_API_KEY',
  'OMNICODE_HOME',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[key];
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omni-folders-')));
const root = join(dir, 'profile'),
  first = join(dir, '星河工作室'),
  second = join(dir, '春日 · 工程'),
  third = join(dir, '新目录');
const file = join(root, 'launch.html');
const shot = process.env.OMNI_WEB_FOLDER_SHOTS;
let daemon, web, browser;
try {
  for (const path of [first, second, third]) mkdirSync(path);
  writeFileSync(join(second, 'example.ts'), 'export const preview = 123;\n');
  daemon = await startDaemon(root);
  let choice = 'cancel';
  const shown = [],
    started = Promise.withResolvers(),
    aborted = Promise.withResolvers();
  const directories = {
    async show(current) {
      shown.push(current);
    },
    async choose(current, signal) {
      assert([first, second].includes(current));
      if (choice === 'cancel') return;
      if (choice === 'unavailable') throw Error('UNAVAILABLE');
      if (choice === 'wait') {
        started.resolve();
        await new Promise((ok) => signal.addEventListener('abort', ok, { once: true }));
        aborted.resolve();
      }
      const next = choice === 'second' ? second : third;
      const selection = pendingDirectory(next, Date.now());
      const check = selection.confirm(selection.code, Date.now());
      if (choice === 'replace') {
        renameSync(next, join(dir, 'old'));
        mkdirSync(next);
      }
      return { path: next, check };
    },
  };
  web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web'), directories });
  const a = await web.register(first, true);
  const grant = web.prepareLaunch(a.id, () => rmSync(file, { force: true }));
  writeFileSync(file, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
  const executablePath = process.env.OMNI_WEB_EXECUTABLE;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 }, colorScheme: 'light' });
  page.setDefaultTimeout(6500);
  const errors = [],
    tasks = [];
  page.on('pageerror', (e) => errors.push(e.name));
  page.on('request', (r) => {
    if (r.url() === pathToFileURL(file).href) return;
    if (!r.url().startsWith(web.origin + '/') || r.postData()?.includes(dir))
      errors.push('unexpected location');
    if (r.url().endsWith('/workbench/v1')) {
      const { body } = r.postDataJSON();
      if (['chooseProject', 'create', 'submit', 'prepare', 'confirm', 'decide'].includes(body.action))
        errors.push(body.action);
      if (['addLocalProject', 'showDirectory'].includes(body.action) && Object.keys(body).length !== 1)
        errors.push('unexpected fields');
    }
  });
  page.on('response', (r) => {
    if (
      r.url().endsWith('/workbench/v1') &&
      ['showDirectory', 'addLocalProject', 'projects', 'claim'].includes(
        r.request().postDataJSON().body.action,
      )
    )
      tasks.push(
        r
          .text()
          .then((text) => {
            if (text.includes(dir)) errors.push('leaked path');
          })
          .catch(() => errors.push('interrupted response')),
      );
  });
  const panel = page.locator('dialog[open]');
  const button = (name) => panel.getByRole('button', { name });
  const add = () => button('添加本机项目').click();
  const show = async () => {
    await page.locator('.rail .project').click();
    await panel.locator('.project-manager').waitFor();
  };
  const ready = async (name, tabs = false) => {
    await page.locator('.project b').filter({ hasText: name }).waitFor();
    await page.locator('main .composer textarea').waitFor();
    assert.match(page.url(), tabs ? /\/c\/new\/tabs\/none$/ : /\/c\/new$/);
  };
  const fits = async () => {
    assert(
      await panel.evaluate(
        (d) => d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().width <= innerWidth,
      ),
    );
  };
  const capture = async (name) => {
    await fits();
    if (shot) await page.screenshot({ path: join(shot, name + '.png') });
  };
  await page.goto(pathToFileURL(file).href, { waitUntil: 'commit' });
  await ready('星河工作室');
  if (shot) await page.screenshot({ path: join(shot, 'folders-home.png') });
  await page.locator('.welcome .working-folder').click();
  await panel.getByText('完整工作台').waitFor();
  await capture('folders-start');
  await button('查看目录').click();
  await add();
  await panel.getByText(/已取消/).waitFor();
  assert.deepEqual(shown, [first]);
  choice = 'unavailable';
  await add();
  await panel.getByText(/系统目录窗口不可用/).waitFor();
  choice = 'replace';
  await add();
  await panel.getByText(/目录是否已移动/).waitFor();
  assert.equal(web.localProjects().size, 1);
  choice = 'second';
  await add();
  await ready('春日 · 工程');
  await page.getByLabel('视图范围').selectOption('team');
  await page
    .locator('.wb-grid .wb-card')
    .filter({ hasText: '星河工作室' })
    .getByText(/分工记录 0/)
    .waitFor();
  await page
    .locator('.wb-grid .wb-card')
    .filter({ hasText: '春日 · 工程' })
    .getByText(/分工记录 0/)
    .waitFor();
  await page.getByLabel('视图范围').selectOption('project');
  await page.getByTestId('workbench-overview').waitFor();
  assert(!(await page.locator('.wb-home').textContent()).includes('星河工作室'));
  assert.equal(web.localProjects().size, 2);
  assert(!page.url().includes(a.id));
  await show();
  await capture('folders-two');
  await button('查看目录').click();
  await button('项目源码').click();
  assert.deepEqual(shown, [first, second]);
  await page.getByRole('button', { name: '扫描', exact: true }).click();
  await page.getByRole('button', { name: 'example.ts', exact: true }).click();
  await page.getByText(/export const preview/).waitFor();
  await page.locator('.files .working-folder').click();
  await button('星河工作室').click();
  await ready('星河工作室');
  const input = page.locator('.composer textarea');
  await input.fill('未保存的内容');
  await show();
  await add();
  await button('留在当前项目').click();
  assert.equal(await input.inputValue(), '未保存的内容');
  await show();
  await button('春日 · 工程').click();
  await button('仍然切换').click();
  await ready('春日 · 工程');
  assert.equal(await input.inputValue(), '');
  // The write reaches the real host. Only its response is held. Leaving
  // and returning during that gap must not restore the intermediate state.
  const sent = Promise.withResolvers();
  const release = Promise.withResolvers();
  let held = false,
    returning = false;
  const returningActions = [];
  await page.route('**/workbench/v1', async (route) => {
    const { body } = route.request().postDataJSON();
    if (returning && ['layout', 'setLayout'].includes(body.action)) returningActions.push(body.action);
    if (body.action !== 'setLayout' || !body.layout.visible || held) return route.continue();
    held = true;
    const response = await route.fetch();
    assert((await response.json()).ok);
    sent.resolve();
    await release.promise;
    await route.fulfill({ response });
  });
  await page.getByRole('button', { name: '浏览文件' }).click();
  const example = page.getByRole('button', { name: 'example.ts', exact: true });
  await example.waitFor();
  await Promise.race([
    sent.promise,
    new Promise((_, reject) => setTimeout(() => reject(Error('no layout write')), 5000).unref()),
  ]);
  const inspector = page.getByRole('button', { name: 'Inspector', exact: true });
  await inspector.click();
  await show();
  await button('星河工作室').click();
  await ready('星河工作室');
  await show();
  returning = true;
  await button('春日 · 工程').click();
  await ready('春日 · 工程');
  const closed = page.waitForResponse((r) => {
    if (!r.url().endsWith('/workbench/v1')) return false;
    const { body } = r.request().postDataJSON();
    return body.action === 'setLayout' && !body.layout.visible;
  });
  const restored = page.waitForResponse(
    (r) => r.url().endsWith('/workbench/v1') && r.request().postDataJSON().body.action === 'layout',
  );
  release.resolve();
  assert((await (await closed).json()).ok);
  assert((await (await restored).json()).ok);
  await ready('春日 · 工程');
  assert.deepEqual(returningActions.slice(0, 2), ['setLayout', 'layout']);
  const saved = page.waitForResponse((r) => {
    if (!r.url().endsWith('/workbench/v1')) return false;
    const { body } = r.request().postDataJSON();
    return body.action === 'setLayout' && body.layout.visible;
  });
  await inspector.click();
  await example.waitFor();
  await page.getByRole('button', { name: '新建会话', exact: true }).click();
  await page.locator('main .composer textarea:focus').waitFor();
  await ready('春日 · 工程', true);
  assert((await (await saved).json()).ok);
  await page.reload();
  await ready('春日 · 工程', true);
  await example.waitFor();
  await show();
  assert.equal(await panel.locator('.folder-row').count(), 2);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '打开设置', exact: true }).click();
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  await page.getByRole('button', { name: 'Theme' }).click();
  await page.setViewportSize({ width: 320, height: 640 });
  await page.locator('.toggle').click();
  await show();
  await button('Add local project').waitFor();
  await capture('folders-narrow');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1320, height: 820 });
  await show();
  choice = 'wait';
  await button('Add local project').click();
  await Promise.race([
    started.promise,
    new Promise((_, fail) => setTimeout(() => fail(Error('no dialog')), 5000).unref()),
  ]);
  assert(await button('Show path').isDisabled());
  await page.keyboard.press('Escape');
  await Promise.race([
    aborted.promise,
    new Promise((_, fail) => setTimeout(() => fail(Error('dialog retained')), 3200).unref()),
  ]);
  await show();
  assert.equal(await panel.locator('.folder-row').count(), 2);
  assert.equal(web.localProjects().size, 2);
  await Promise.all(tasks);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      browser: browser.version(),
      build: web.build,
      folders:
        'cancel, unavailable, replaced, open, reveal, scan, switch, delayed save, draft, focus, tabs, reload, abort',
      native: 'simulated',
      externalModel: false,
    }),
  );
} finally {
  await browser?.close();
  await web?.close();
  await daemon?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

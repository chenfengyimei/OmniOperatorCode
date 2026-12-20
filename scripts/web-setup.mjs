// Real gateway and product hosts, disposable profile and synthetic directory
// dialog. Stop before any isolated or external model execution.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startDaemon } from '@omnioperator/product-daemon';
import { connect } from '@omnioperator/product-sdk';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium } from 'playwright-core';
import { launchDocument } from '../services/web/dist/desktop.js';
import { engineRegistration } from '../services/web/dist/directory.js';

for (const name of [
  'OPENCODE_GO_API_KEY',
  'OMNICODE_HOME',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNI_GIT_PROFILE',
])
  delete process.env[name];
const base = realpathSync(mkdtempSync(join(tmpdir(), 'omni-setup-')));
const root = join(base, 'profile'),
  first = join(base, '星河工作室'),
  second = join(base, '岛屿笔记'),
  guest = join(base, 'engine');
const save = (path, value) => writeFileSync(path, value, { mode: 0o600 });
const shot = process.env.OMNI_WEB_SETUP_SHOTS;
const errors = [],
  writes = [];
let daemon, web, client, browser, page;
let stage = 'start';
try {
  for (const dir of [first, second, guest]) mkdirSync(dir, { mode: 0o700 });
  save(join(first, 'main.js'), 'export const a = 2;');
  save(join(first, 'check.mjs'), 'import "./main.js";');
  const hash = 'a'.repeat(64);
  save(join(guest, 'fixture.json'), JSON.stringify({ image: 'sha256:' + hash, executableDigest: hash }));
  save(
    join(guest, 'bridge.json'),
    JSON.stringify({
      instance: 'omnicode-123456789012',
      boot: randomUUID(),
      launcher: hash,
      program: join(guest, 'missing'),
      machine: hash,
      packageDigest: hash,
    }),
  );
  save(join(guest, 'bridge.key'), 'x'.repeat(32));
  const opts = {
    root,
    assets: resolve('interfaces/cli/dist/web'),
    directories: {
      async choose() {
        throw Error('INVALID');
      },
      async show() {},
    },
    async selectEngine() {
      return {
        path: guest,
        commit() {
          save(join(root, 'build-engine.json'), JSON.stringify(engineRegistration(guest)));
        },
      };
    },
  };
  daemon = await startDaemon(root);
  web = await startWeb(opts);
  const a = await web.register(first, true);
  const b = await web.register(second, true);
  client = await connect({ root, start: false });
  await client.call('model.set', {
    project: a.id,
    provider: 'local',
    model: 'offline',
    endpoint: 'http://127.0.0.1:11434/v1',
    revision: 0,
    key: 'initial',
    tokens: 1000000,
    cost: 1000000,
    rate: 1000000,
  });
  browser = await chromium.launch();
  page = await browser.newPage({
    viewport: { width: 1280, height: 860 },
    colorScheme: 'light',
    locale: 'zh-CN',
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('request', (r) => {
    if (!r.url().endsWith('/workbench/v1')) return;
    const { body } = r.postDataJSON();
    if ('key' in body) writes.push(body.action);
    if (['submit', 'decide', 'confirm', 'prepare'].includes(body.action) || r.postData()?.includes(base))
      errors.push(body.action);
    if (body.action === 'chooseEngine') assert.deepEqual(Object.keys(body), ['action']);
  });
  const capture = async (name) => {
    if (shot) {
      mkdirSync(shot, { recursive: true });
      await page.screenshot({ path: join(shot, name + '.png') });
    }
  };
  const button = (name) => page.getByRole('button', { name, exact: true });
  const dialog = page.locator('dialog.settings-dialog');
  const section = (name) =>
    dialog.locator('.settings-nav').getByRole('button', { name, exact: true }).click();
  const field = page.locator('.composer textarea');
  const open = async (project) => {
    const file = join(root, 'launch.html');
    const grant = web.prepareLaunch(project.id, () => rmSync(file, { force: true }));
    save(file, launchDocument(web.origin, grant.token));
    await page.goto(pathToFileURL(file).href, { waitUntil: 'commit' });
    await page.locator('.rail .project b').filter({ hasText: project.name }).waitFor();
    await button('开始会话').click();
    await field.waitFor();
    await page.locator('.model-picker-trigger').filter({ hasText: 'offline' }).waitFor();
  };
  await open(a);
  stage = 'build setup';
  await field.fill('请检查这个项目');
  await button('构建').click();
  await button('配置构建环境').click();
  await button('选择环境目录').waitFor();
  await capture('before');
  await button('扫描并推荐范围').click();
  await dialog.getByLabel('可写 main.js').waitFor();
  assert(await dialog.getByLabel('可写 main.js').isChecked());
  assert(await dialog.getByLabel('可写 check.mjs').isDisabled());
  await button('选择环境目录').click();
  await button('更换环境目录').waitFor();
  await capture('selection');
  await button('保存构建配置').scrollIntoViewIfNeeded();
  await capture('files');
  assert(await button('保存构建配置').isEnabled());
  await button('保存构建配置').click();
  await button('确认并续期').waitFor();
  await dialog.getByText(/配置已保存/).waitFor();
  assert.deepEqual(
    JSON.parse(readFileSync(join(root, 'projects', a.id, 'environment.json'), 'utf8')).writable,
    ['main.js'],
  );
  stage = 'chat preferences';
  await section('会话与权限');
  await dialog.locator('.mode-help-grid button').filter({ hasText: '规划' }).click();
  await dialog.locator('.mode-help-grid button[aria-pressed=true]').filter({ hasText: '规划' }).waitFor();
  await dialog.locator('select').selectOption('modifier');
  await dialog.locator('select:enabled').waitFor();
  await capture('modes');
  stage = 'budget';
  await section('当前项目');
  await dialog.locator('input[name=cost]').fill('2.75');
  // Lose both the write reply and the first lookup. Changing sections must
  // preserve the receipt without dispatching the budget command a second time.
  let lost,
    blocked = false;
  await page.route('**/workbench/v1', async (route) => {
    const { body } = route.request().postDataJSON();
    if (body.action === 'setBudget' && !lost) {
      lost = body.key;
      const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
      assert((await response.json()).ok);
      await response.dispose();
      return route.abort();
    }
    if (body.action === 'lookup' && body.intent === lost && !blocked) {
      blocked = true;
      return route.abort();
    }
    return route.continue();
  });
  await button('保存预算').click();
  await button('核查上次保存').waitFor();
  assert(await button('保存预算').isDisabled());
  await section('用量与费用');
  await button('核查上次保存').click();
  await button('核查上次保存').waitFor({ state: 'hidden' });
  await page.unroute('**/workbench/v1');
  await section('当前项目');
  assert.equal(await dialog.locator('input[name=cost]').inputValue(), '2.75');
  assert.equal(writes.filter((name) => name === 'setBudget').length, 1);
  await capture('project');
  stage = 'appearance';
  await section('外观与无障碍');
  await dialog.locator('select').first().selectOption('dark');
  await page.locator('html[data-theme=dark]').waitFor();
  await dialog.locator('select').last().selectOption('compact');
  await page.locator('.compact').first().waitFor();
  await section('构建环境');
  await button('确认并续期').waitFor();
  for (const width of [1280, 820, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1280 ? 860 : 690 });
    assert(
      await dialog.locator('.settings-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      'horizontal overflow at ' + width,
    );
    await capture('build-' + width);
  }
  await page.setViewportSize({ width: 1280, height: 860 });
  await button('关闭设置').click();
  await page.locator('.composer .send:enabled').waitFor();
  assert.equal(await field.inputValue(), '请检查这个项目');
  assert.equal(await button('构建').getAttribute('aria-pressed'), 'true');
  await field.fill('');
  stage = 'restart';
  await page.goto('about:blank');
  client.close();
  client = undefined;
  await web.close();
  await daemon.close();
  daemon = await startDaemon(root);
  web = await startWeb(opts);
  await open(b);
  await page.locator('html[data-theme=dark]').waitFor();
  await page.locator('.seg [aria-pressed=true]').filter({ hasText: '规划' }).waitFor();
  await field.fill('仅换行');
  await field.press('Enter');
  assert.equal(await field.inputValue(), '仅换行\n');
  await field.fill('');
  await page.locator('.rail .project').click();
  await page.locator('.folder-row.current').filter({ hasText: '岛屿笔记' }).waitFor();
  assert.equal(await page.locator('.folder-row').count(), 2);
  await capture('restored');
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, [
    'scan',
    'configureBuild',
    'setPreferences',
    'setPreferences',
    'setBudget',
    'setPreferences',
    'setPreferences',
  ]);
  console.log({
    browser: browser.version(),
    build: web.build,
    steps: stage,
    writes,
    modelCalls: 0,
    execution: false,
  });
} catch (error) {
  console.error(stage, error);
  if (page) await page.screenshot({ path: join(tmpdir(), 'omni-setup-error.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser?.close();
  client?.close();
  await web?.close();
  await daemon?.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}

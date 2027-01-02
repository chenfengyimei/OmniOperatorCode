// Real gateway and product hosts, disposable profile and synthetic directory
// dialog. Stop before any isolated or external model execution.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startDaemon } from '@omnioperator/product-daemon';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium } from 'playwright-core';
import { launchDocument } from '../services/web/dist/desktop.js';
import { engineRegistration } from '../services/web/dist/directory.js';
import { loseSetupReply } from './web-setup-receipt.mjs';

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
const windows = process.platform === 'win32';
const empty = process.argv.includes('--empty');
const errors = [],
  requestLimits = [],
  writes = [];
let daemon, web, browser, page;
let stage = 'start';
try {
  for (const dir of [first, second, guest]) mkdirSync(dir, { mode: 0o700 });
  // The settings picker and the host must both admit a real source over 20 KiB.
  save(join(first, 'main.js'), 'export const a = 2;\n' + '// 功能模块🌲\n'.repeat(1250));
  if (!empty) save(join(second, 'index.js'), 'export const b = 3;');
  save(join(first, 'check.mjs'), 'import "./main.js";');
  save(join(first, 'blank.js'), '');
  save(join(first, 'blank.test.js'), '');
  save(join(first, 'widget.tsx'), 'export const Widget = () => <div/>;');
  save(join(first, 'widget.spec.jsx'), 'export const sample = <div/>;');
  save(join(first, 'orders.bash'), 'echo 42');
  save(join(first, 'orders.zsh'), 'print 42');
  save(join(first, 'orders.ps1'), 'Write-Output 42');
  save(join(first, 'orders.test.sh'), 'exit 7');
  save(
    join(first, 'preview.html'),
    [
      '<html><head><style>body{background:#f4f4ff} h1{color:#224488;background-image:url(/forbidden-css)}</style>',
      '<meta http-equiv="refresh" content="0;url=/forbidden-navigation"></head>',
      '<body><h1 onclick="parent.location.hash=123">星河工作室</h1>',
      '<script>parent.location.hash=123</script><img src="/forbidden-img"><iframe src="/forbidden-frame"></iframe>',
      '<form action="/forbidden-form"><input></form><a href="/forbidden-link">链接</a>',
      ...Array(200).fill(''),
      '<p style="font-weight:700">第二页正文</p></body></html>',
    ].join('\n'),
  );
  save(join(first, 'toolong.htm'), 'row\n'.repeat(2001));
  save(join(first, 'oversized.html'), '文'.repeat(90_000));
  save(
    join(first, 'site.js'),
    [
      "const theme = 'main{color:#234567}';",
      'fetch("/forbidden-runtime");',
      'function render() {',
      `  return \`<!doctype html><html><head><style>\${theme}</style></head>`,
      '    <body><main>静态模板</main><script>parent.location.hash=123</script></body></html>`;',
      '}',
    ].join('\n'),
  );
  save(join(first, 'view.ts'), `export const view = \`<html><body>\${getData()}</body></html>\`;`);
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
    async selectEngine(_signal, target) {
      assert.equal(target, windows ? 'wsl2' : undefined);
      return {
        path: guest,
        commit() {
          const sha = (name) =>
            createHash('sha256')
              .update(readFileSync(join(guest, name)))
              .digest('hex');
          // A synthetic WSL manifest is only for setup. Never launch a guest.
          const registration = windows
            ? { path: guest, manifest: sha('fixture.json'), bridge: sha('bridge.json') }
            : engineRegistration(guest);
          save(join(root, 'build-engine.json'), JSON.stringify(registration));
        },
      };
    },
  };
  daemon = await startDaemon(root);
  web = await startWeb(opts);
  const a = await web.register(first, true);
  const b = await web.register(second, true);
  // A policy saved by another client must survive both form saves and resets.
  const scope = { project: a.id, trust: a.trust };
  const { generation } = await workbench({ ...scope, generation: 0, body: { action: 'open' } }, root);
  const call = (body) => workbench({ ...scope, generation, body }, root);
  // Configure through the current Workbench protocol so this journey uses
  // the same zero/unlimited defaults as a newly installed product. The
  // legacy PD model.set endpoint intentionally remains positive-only.
  await call({
    action: 'modelConfigure',
    key: randomUUID(),
    revision: 0,
    name: 'Local',
    provider: 'local',
    model: 'offline',
    port: 11434,
  });
  const { policy, maxTeamSize } = await call({ action: 'budgetCenter' });
  await call({ action: 'setBudgetPolicy', key: randomUUID(), ...policy, requests: 20 });
  const executablePath = process.env.OMNI_WEB_EXECUTABLE;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  page = await browser.newPage({
    viewport: { width: 1280, height: 860 },
    colorScheme: 'light',
    locale: 'zh-CN',
  });
  page.setDefaultTimeout(6000);
  await page.route('**/forbidden-*', (route) => {
    errors.push('preview requested a resource');
    return route.abort();
  });
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('request', (r) => {
    if (!r.url().endsWith('/workbench/v1')) return;
    const { body } = r.postDataJSON();
    if ('key' in body) writes.push(body.action);
    if (body.action === 'setBudgetPolicy') requestLimits.push(body.requests);
    if (
      ['confirm', 'prepare'].includes(body.action) ||
      (body.action === 'submit' && (!empty || body.mode !== 'build')) ||
      (body.action === 'decide' && (!empty || body.decision !== 'reject')) ||
      r.postData()?.includes(base)
    )
      errors.push(body.action);
    if (body.action === 'chooseEngine')
      assert.deepEqual(
        body,
        windows ? { action: 'chooseEngine', target: 'wsl2' } : { action: 'chooseEngine' },
      );
    if (body.action === 'configureBuild') assert.equal(body.terminal, true);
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
  const field = page.locator('main .composer textarea');
  const open = async (project) => {
    const file = join(root, 'launch.html');
    const grant = web.prepareLaunch(project.id, () => rmSync(file, { force: true }));
    save(file, launchDocument(web.origin, grant.token));
    await page.goto(pathToFileURL(file).href, { waitUntil: 'commit' });
    await page.locator('.rail .project b').filter({ hasText: project.name }).waitFor();
    await field.waitFor();
    await page.locator('main .model-picker-trigger').filter({ hasText: 'offline' }).waitFor();
  };
  await open(a);
  stage = 'build setup';
  await field.fill('请检查这个项目');
  await button('Super').click();
  await button('配置构建环境').click();
  await button(windows ? 'WSL2 · Bash' : '选择环境目录').waitFor();
  await capture('before');
  await button('扫描并推荐范围').click();
  await dialog.getByLabel('可写 main.js').waitFor();
  assert(await dialog.getByLabel('可写 main.js').isChecked());
  assert(await dialog.getByLabel('可写 check.mjs').isDisabled());
  assert(await dialog.getByLabel('可写 widget.spec.jsx').isDisabled());
  await dialog.getByLabel('读取 widget.spec.jsx').check();
  await dialog.getByLabel('可写 widget.tsx').check();
  const verification = dialog.getByRole('combobox', { name: /验证入口/ });
  assert(await dialog.getByLabel('读取 blank.test.js').isDisabled());
  assert(await dialog.getByLabel('可写 blank.test.js').isDisabled());
  await dialog.getByLabel('可写 blank.js').check();
  assert(await dialog.getByLabel('读取 blank.js').isChecked());
  await verification.selectOption({ label: '检查 · blank.js' });
  await dialog.getByLabel('读取 blank.js').uncheck();
  await verification.selectOption({ label: '检查语法 · widget.tsx' });
  assert.equal(await verification.locator('option').filter({ hasText: 'widget.spec.jsx' }).count(), 0);
  await verification.selectOption({ label: '运行测试 · check.mjs' });
  await dialog.getByLabel('读取 widget.tsx').uncheck();
  await dialog.getByLabel('读取 widget.spec.jsx').uncheck();
  await button(windows ? 'WSL2 · Bash' : '选择环境目录').click();
  if (windows) {
    await dialog.getByText('Windows · WSL2 / Bash', { exact: true }).waitFor();
    assert(await button('PowerShell · 内置').isEnabled());
  } else await button('更换环境目录').waitFor();
  assert(await dialog.getByLabel('可写 orders.test.sh').isDisabled());
  assert(await dialog.getByLabel('可写 orders.ps1').isDisabled());
  await dialog.getByLabel('可写 orders.zsh').check();
  await verification.selectOption({ label: '检查语法 · orders.zsh' });
  await dialog.getByLabel('读取 orders.zsh').uncheck();
  await dialog.getByLabel('可写 orders.bash').check();
  await verification.selectOption({ label: '检查语法 · orders.bash' });
  await verification.selectOption({ label: '运行测试 · check.mjs' });
  await dialog.getByLabel('读取 orders.bash').uncheck();
  const shellAccess = dialog.getByRole('checkbox', { name: /允许 Worker 在所选文件/ });
  assert(!(await shellAccess.isChecked()));
  await shellAccess.check();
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
  const defaultModes = dialog.locator('.mode-help-grid button');
  assert.deepEqual(await defaultModes.locator('b').allTextContents(), ['Super', 'Work', 'Chat']);
  assert.equal(await defaultModes.first().getAttribute('aria-pressed'), 'true');
  await defaultModes.filter({ hasText: 'Work' }).click();
  await dialog.locator('.mode-help-grid button[aria-pressed=true]').filter({ hasText: 'Work' }).waitFor();
  const permissions = dialog.locator('.permission-help-grid button');
  assert.deepEqual(await permissions.locator('b').allTextContents(), [
    '请求批准权限',
    '帮我批准权限',
    '完全权限',
  ]);
  assert.equal(await permissions.first().getAttribute('aria-pressed'), 'true');
  assert.match(await permissions.last().textContent(), /只读分析也会发送选中文件/);
  await permissions.filter({ hasText: '帮我批准权限' }).click();
  await dialog
    .locator('.permission-help-grid button[aria-pressed=true]:enabled')
    .filter({ hasText: '帮我批准权限' })
    .waitFor();
  const delivery = dialog.locator('select:has(option[value="steer"])');
  assert.equal(await delivery.inputValue(), 'queue');
  await delivery.selectOption('steer');
  await dialog.locator('select:enabled:has(option[value="steer"]:checked)').waitFor();
  await dialog.locator('select:has(option[value="modifier"])').selectOption('modifier');
  await dialog.locator('select:enabled:has(option[value="modifier"]:checked)').waitFor();
  assert.equal(await delivery.inputValue(), 'steer');
  await capture('modes');
  stage = 'budget';
  await section('预算中心');
  const limit = (name) => dialog.locator('input[name=' + name + ']');
  const checkDefaultBudget = async () => {
    await dialog.getByLabel('Token 上限', { exact: true }).waitFor();
    assert.equal(await limit('tokens').inputValue(), '0');
    assert.equal(await limit('cost').inputValue(), '0');
    assert.equal(await limit('rate').inputValue(), '1');
    assert.deepEqual(await dialog.locator('.budget-balances b').allTextContents(), ['不限', '不限']);
    assert.equal(await dialog.locator('.budget-balances progress').count(), 0);
  };
  await limit('workers').waitFor();
  await checkDefaultBudget();
  assert.equal(await limit('workers').inputValue(), '5');
  assert.equal(await limit('subagents').inputValue(), '5');
  assert.equal(await limit('requests').count(), 0);
  assert(await limit('ask').isChecked());
  await capture('budget-center');
  assert.equal(await limit('workers').getAttribute('max'), String(maxTeamSize));
  await limit('workers').fill(String(maxTeamSize + 1));
  assert.equal(await limit('workers').evaluate((el) => el.checkValidity()), false);
  await limit('workers').fill('2');
  await limit('subagents').fill('0');
  await limit('ask').uncheck();
  await button('保存调度预算').click();
  await dialog.getByText('已保存调度预算').waitFor();
  await section('当前项目');
  await button('调整预算').click();
  assert.equal(await limit('workers').inputValue(), '2');
  assert.equal(await limit('subagents').inputValue(), '0');
  assert.deepEqual(requestLimits, [20]);
  assert(!(await limit('ask').isChecked()));
  await button('恢复默认值').click();
  assert.equal(await limit('workers').inputValue(), '5');
  assert.equal(await limit('subagents').inputValue(), '5');
  assert.equal(await limit('requests').count(), 0);
  assert(await limit('ask').isChecked());
  await button('保存调度预算').click();
  await dialog.getByText('已保存调度预算').waitFor();
  assert.deepEqual(requestLimits, [20, 20]);
  await limit('tokens').fill('1000000');
  await dialog.locator('input[name=cost]').fill('2.75');
  // Lose both the write reply and all automatic lookups. Changing sections must
  // preserve the receipt without dispatching the budget command a second time.
  let lost,
    blocked = 0;
  await page.route('**/workbench/v1', async (route) => {
    const { body } = route.request().postDataJSON();
    if (body.action === 'setBudget' && !lost) {
      lost = body.key;
      const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
      assert((await response.json()).ok);
      await response.dispose();
      return route.abort();
    }
    if (body.action === 'lookup' && body.intent === lost && blocked < 3) {
      blocked++;
      return route.abort();
    }
    return route.continue();
  });
  await button('保存预算').click();
  await button('核查上次保存').waitFor();
  assert.equal(blocked, 3);
  assert(await button('保存预算').isDisabled());
  await section('用量与费用');
  await button('核查上次保存').click();
  await button('核查上次保存').waitFor({ state: 'hidden' });
  await page.unroute('**/workbench/v1');
  await section('预算中心');
  assert.equal(await dialog.locator('input[name=cost]').inputValue(), '2.75');
  assert.equal(writes.filter((name) => name === 'setBudget').length, 1);
  await capture('project');
  assert.equal(await limit('tokens').inputValue(), '1000000');
  const priorRate = await limit('rate').inputValue();
  await button('两项设为不限').click();
  assert.equal(await limit('tokens').inputValue(), '0');
  assert.equal(await limit('cost').inputValue(), '0');
  assert.equal(await limit('rate').inputValue(), priorRate);
  assert.equal(writes.filter((name) => name === 'setBudget').length, 1);
  await limit('tokens').fill('-1');
  assert.equal(await limit('tokens').evaluate((el) => el.checkValidity()), false);
  await limit('tokens').fill('0');
  await button('保存预算').click();
  await dialog.getByText('已保存项目预算').waitFor();
  assert.equal(await dialog.locator('.budget-balances progress').count(), 0);
  assert.deepEqual(await dialog.locator('.budget-balances b').allTextContents(), ['不限', '不限']);
  await section('用量与费用');
  await dialog
    .getByText(/· 不限/)
    .first()
    .waitFor();
  await section('预算中心');
  assert.equal(await limit('tokens').inputValue(), '0');
  assert.equal(await limit('cost').inputValue(), '0');
  await capture('unlimited');
  stage = 'appearance';
  await section('外观与无障碍');
  await dialog.locator('select').first().selectOption('dark');
  await page.locator('html[data-theme=dark]').waitFor();
  await dialog.locator('select').last().selectOption('compact');
  await page.locator('.compact').first().waitFor();
  await section('预算中心');
  await limit('workers').waitFor();
  for (const width of [1280, 820, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1280 ? 860 : 690 });
    assert(
      await dialog.locator('.settings-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      'budget overflow at ' + width,
    );
    await capture('budget-dark-' + width);
  }
  await section('构建环境');
  await button('确认并续期').waitFor();
  assert(await shellAccess.isChecked());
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
  assert.equal(await button('Super').getAttribute('aria-pressed'), 'true');
  stage = 'side tabs';
  const editor = await field.elementHandle();
  await button('Inspector').click();
  const original = page.url();
  const right = page.locator('#inspector');
  const current = right.locator('.inspector-page:visible');
  const shortcut = (name) => right.locator('.inspector-quick-card').filter({ hasText: name }).click();
  const tabAction = (name) => right.getByRole('button', { name, exact: true }).click();
  const strip = right.locator('.inspector-tab-list');
  const tabs = strip.locator('button[aria-pressed]');
  const divider = page.getByRole('separator', { name: '调整侧栏大小' });
  const main = page.locator('main');
  for (const width of [1120, 960, 820, 720, 390, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    const chat = await main.boundingBox();
    const side = await right.boundingBox();
    assert(!(await main.evaluate((el) => el.inert)));
    assert.equal(await page.locator('.shade,.scrim,[aria-modal=true]').count(), 0);
    if (width >= 720) {
      assert(chat.width >= 390 && side.width >= 310);
      assert(Math.abs(chat.x + chat.width - side.x) < 1);
    } else assert(Math.abs(chat.y + chat.height - side.y) < 1);
    assert(await main.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await field.click();
    assert(await field.evaluate((el) => el === document.activeElement));
    assert.equal(await field.inputValue(), '请检查这个项目');
    await capture('split-' + width);
  }
  await page.setViewportSize({ width: 1120, height: 820 });
  await page.waitForSelector('.inspector-divider[aria-orientation=vertical]');
  const initial = (await right.boundingBox()).width;
  await divider.press('ArrowLeft');
  assert.equal((await right.boundingBox()).width, initial + 24);
  const edge = await divider.boundingBox();
  await page.mouse.move(edge.x + 4, 350);
  await page.mouse.down();
  await page.mouse.move(edge.x - 44, 350, { steps: 5 });
  await page.mouse.up();
  assert.equal((await right.boundingBox()).width, initial + 72);
  await divider.dblclick();
  assert.equal((await right.boundingBox()).width, initial);
  assert.deepEqual(await tabs.allTextContents(), ['快捷入口']);
  await shortcut('文件');
  await current.getByLabel('搜索文件或内容').fill('main');
  await current.getByTitle('main.js', { exact: true }).click();
  await current.locator('.code').getByText('export const a = 2;').waitFor();
  await capture('inspector-file');
  await tabAction('新标签页');
  await shortcut('会话');
  await current.locator('.composer textarea').fill('右侧独立草稿');
  await capture('inspector-new-chat');
  await tabAction('关闭标签页 新对话');
  await page
    .getByRole('dialog', { name: '关闭此标签页？' })
    .getByRole('button', { name: '保留标签页' })
    .click();
  assert.equal(await current.locator('.composer textarea').inputValue(), '右侧独立草稿');
  await current.locator('.working-folder').click();
  await current.locator('.folder-row.current').filter({ hasText: '星河工作室' }).waitFor();
  assert.equal(page.url(), original);
  await tabAction('标签页后退');
  await tabAction('浏览文件');
  await tabAction('在新标签页打开 check.mjs');
  await current.getByRole('button', { name: 'L1', exact: true }).click();
  await current.locator('.composer .chip').filter({ hasText: 'check.mjs' }).waitFor();
  assert.equal(await page.locator('main .composer .chip').count(), 0);
  await tabAction('关闭标签页 check.mjs');
  await tabAction('标签页前进');
  await current.getByTitle('main.js', { exact: true }).click();
  await current.getByRole('button', { name: 'L1', exact: true }).click();
  await current.locator('.composer .chip').waitFor();
  assert.equal(await page.locator('main .composer .chip').count(), 0);
  assert.equal(await current.locator('.composer textarea').inputValue(), '右侧独立草稿');
  await tabAction('main.js');
  await current.locator('.code').getByText('export const a = 2;').waitFor();
  await tabAction('返回文件列表');
  assert.equal(await current.getByLabel('搜索文件或内容').inputValue(), 'main');
  await current.getByTitle('check.mjs', { exact: true }).click();
  await current.locator('.code').getByText('import "./main.js";').waitFor();
  await tabAction('新对话');
  assert.equal(await current.locator('.composer textarea').inputValue(), '右侧独立草稿');
  for (const width of [1280, 960, 390, 320]) {
    await page.setViewportSize({ width, height: 740 });
    assert(await current.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    assert(
      await right.locator('.inspector-tab:has(.active)').evaluate((el) => {
        const row = el.parentElement.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return box.left >= row.left - 1 && box.right <= row.right + 1;
      }),
      'current tab at ' + width,
    );
    await capture('inspector-chat-' + width);
  }
  await page.setViewportSize({ width: 1280, height: 860 });
  await button('Inspector').click();
  await button('Inspector').click();
  assert.equal(await current.locator('.composer textarea').inputValue(), '右侧独立草稿');
  await right.getByLabel('所有标签页').selectOption({ label: 'check.mjs' });
  await current.getByRole('button', { name: 'L1', exact: true }).click();
  assert.equal(page.url(), original);
  await current.locator('.code').waitFor();
  assert.equal(await editor.evaluate((el) => el.isConnected && el.value), '请检查这个项目');
  assert.equal(await page.locator('main .seg [aria-pressed=true]').textContent(), 'Super');
  await capture('inspector-quote');
  stage = 'independent source and HTML tabs';
  await tabAction('新标签页');
  await shortcut('文件');
  await tabAction('在新标签页打开 main.js');
  await current.locator('.code').getByText('export const a = 2;').waitFor();
  const before = await tabs.count();
  await tabAction('文件');
  await tabAction('在新标签页打开 main.js');
  assert.equal(await tabs.count(), before);
  await tabAction('关闭标签页 main.js');
  await tabAction('新标签页');
  await shortcut('网页预览');
  assert.equal(await current.getByTitle('main.js', { exact: true }).count(), 0);
  await current.getByTitle('preview.html', { exact: true }).click();
  const preview = current.frameLocator('iframe');
  const headline = preview.locator('h1');
  await headline.waitFor();
  assert.equal(await headline.evaluate((el) => getComputedStyle(el).color), 'rgb(34, 68, 136)');
  assert.equal(
    await preview.getByText('第二页正文').evaluate((el) => getComputedStyle(el).fontWeight),
    '700',
  );
  assert.equal(await preview.locator('script, iframe, img, form, input, [href], [onclick]').count(), 0);
  await headline.click();
  await capture('inspector-web');
  await tabAction('查看源码');
  await current.locator('.code').waitFor();
  const withSource = await tabs.count();
  await tabAction('预览网页');
  await headline.waitFor();
  assert.equal(await tabs.count(), withSource);
  await tabAction('返回文件列表');
  await current.getByTitle('toolong.htm', { exact: true }).click();
  await current.getByRole('alert').filter({ hasText: '2000 行' }).waitFor();
  assert.equal(await current.locator('iframe').count(), 0);
  await tabAction('返回文件列表');
  await current.getByTitle('oversized.html', { exact: true }).click();
  await current.getByRole('alert').filter({ hasText: '256 KiB' }).waitFor();
  assert.equal(await current.locator('iframe').count(), 0);
  await tabAction('返回文件列表');
  await tabAction('JS / TS 模板');
  await current.getByTitle('site.js', { exact: true }).click();
  const content = preview.getByText('静态模板', { exact: true });
  await content.waitFor();
  assert.equal(await content.evaluate((el) => getComputedStyle(el).color), 'rgb(35, 69, 103)');
  assert.equal(await preview.locator('script').count(), 0);
  await capture('inspector-template');
  await tabAction('查看源码');
  await tabAction('预览网页');
  await content.waitFor();
  await tabAction('返回文件列表');
  await current.getByTitle('view.ts', { exact: true }).click();
  await current.getByRole('alert').filter({ hasText: '动态表达式' }).waitFor();
  assert.equal(await current.locator('iframe').count(), 0);
  await tabAction('新对话');
  await tabAction('标签页前进');
  await tabAction('返回文件列表');
  await tabAction('在新标签页打开 main.js');
  await strip.getByRole('button', { name: '关闭标签页 文件', exact: true }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: '仍然关闭' }).click();
  await current.getByRole('button', { name: 'L1', exact: true }).click();
  await current.getByRole('alert').filter({ hasText: '原对话已关闭' }).waitFor();
  await main.locator('.composer .chip').filter({ hasText: 'check.mjs' }).waitFor();
  assert.equal(page.url(), original);
  assert.equal(await editor.evaluate((el) => el.isConnected && el.value), '请检查这个项目');
  stage = 'workspace splits and moving tabs';
  const panes = page.locator('.inspector-group:visible');
  const paneMenu = async (i, label) => {
    const pane = panes.nth(i);
    await pane.getByRole('button', { name: '分屏与布局' }).click();
    if (label === '向左拆分') {
      assert.equal(await pane.locator('.pane-directions button').count(), 4);
      await capture('directions');
    }
    await pane.locator('.pane-options-list button').filter({ hasText: label }).click();
  };
  await paneMenu(0, '向左拆分');
  const left = await panes.nth(2).boundingBox();
  const originalMain = await panes.nth(0).boundingBox();
  assert.equal(left.x + left.width, originalMain.x);
  await paneMenu(2, '向上拆分');
  const topPane = await panes.nth(3).boundingBox();
  assert.equal(topPane.y + topPane.height, (await panes.nth(2).boundingBox()).y);
  assert.equal(topPane.x, left.x);
  await capture('left-up');
  await page.setViewportSize({ width: 320, height: 820 });
  // Four full panes cannot fit here. The switcher must keep each reachable
  // and restore the original split tree when the frame has room again.
  const selector = page.getByRole('navigation', { name: '切换分屏' });
  await selector.waitFor();
  const choices = selector.getByRole('button');
  assert.equal(await choices.count(), 4);
  assert.equal(await page.locator('.inspector-divider').count(), 0);
  for (let i = 0; i < 4; ++i) {
    await choices.nth(i).click();
    assert.equal(await choices.nth(i).getAttribute('aria-pressed'), 'true');
    assert.equal(await panes.count(), 1);
  }
  assert(await page.locator('.workspace-frame').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await capture('nested-narrow');
  await page.setViewportSize({ width: 1120, height: 820 });
  await selector.waitFor({ state: 'hidden' });
  await page.waitForFunction(
    () => document.querySelectorAll('.inspector-divider[aria-orientation="vertical"]').length === 2,
  );
  await paneMenu(3, '关闭面板');
  await paneMenu(2, '关闭面板');
  assert.equal(await panes.count(), 2);
  assert.equal(await editor.evaluate((el) => el.isConnected && el.value), '请检查这个项目');
  await paneMenu(1, '向下拆分');
  await panes.nth(2).locator('.inspector-quick-card').filter({ hasText: '会话' }).click();
  const draft = panes.nth(2).locator('.composer textarea');
  await draft.fill('分屏草稿只在当前窗口');
  const originalDraft = await draft.elementHandle();
  await paneMenu(0, '向右拆分');
  await panes.nth(2).locator('button.active').dragTo(panes.nth(3).locator('.inspector-tab-list'));
  await page.waitForFunction(() => document.querySelectorAll('.inspector-group:not([hidden])').length === 3);
  assert.equal(await originalDraft.evaluate((el) => el.isConnected && el.value), '分屏草稿只在当前窗口');
  await paneMenu(2, '关闭面板');
  await button('保留标签页').click();
  await paneMenu(2, '放大面板');
  await main.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await main.waitFor();
  await paneMenu(0, /移到 3/);
  assert.equal(await panes.count(), 2);
  await panes.nth(1).getByRole('button', { name: '新对话', exact: true }).click();
  await main.waitFor({ state: 'hidden' });
  assert.equal(await originalDraft.evaluate((el) => el.isConnected && el.value), '分屏草稿只在当前窗口');
  await panes.nth(1).getByRole('button', { name: '主会话', exact: true }).click();
  assert.equal(await editor.evaluate((el) => el.isConnected && el.value), '请检查这个项目');
  await paneMenu(0, '向上拆分');
  await panes.nth(2).locator('.inspector-quick-card').filter({ hasText: '文件' }).click();
  await panes.nth(2).getByTitle('main.js', { exact: true }).waitFor();
  await capture('workspace');
  stage = 'source reading position';
  const reader = panes.nth(2);
  await reader.getByTitle('toolong.htm', { exact: true }).click();
  await reader.getByRole('button', { name: '下一页源码' }).click();
  const code = reader.locator('.code');
  await code.getByRole('button', { name: 'L201', exact: true }).waitFor();
  await code.evaluate((node) => {
    node.scrollTop = 723;
  });
  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith('/workbench/v1') &&
      r.request().postDataJSON().body.action === 'setLayout' &&
      r.request().postDataJSON().body.layout.groups.length === 3 &&
      r.request().postDataJSON().body.layout.splits[1].ratio !== 50 &&
      r
        .request()
        .postDataJSON()
        .body.layout.groups.some((g) => g.tabs.some((t) => t.line === 201 && t.scroll === 723)),
  );
  await page.getByRole('separator', { name: '调整分屏比例' }).press('ArrowUp');
  const final = await saved;
  const write = final.request().postDataJSON().body;
  assert(!JSON.stringify(write).includes('分屏草稿只在当前窗口'));
  assert.equal(final.status(), 200);
  const names = () => panes.locator('header.tabs button.active').allTextContents();
  const selected = await names();
  const restorable = async () => {
    await code.getByRole('button', { name: 'L201', exact: true }).waitFor();
    assert.equal(await code.evaluate((el) => el.scrollTop), 723);
    const above = await reader.boundingBox();
    assert.equal(above.y + above.height, (await panes.nth(0).boundingBox()).y);
    assert.deepEqual(await names(), selected);
    assert.equal(await panes.nth(1).getByRole('button', { name: '新对话', exact: true }).count(), 1);
  };
  stage = 'restore after reload';
  await page.reload();
  await restorable();
  stage = 'restart';
  await page.goto('about:blank');
  await web.close();
  await daemon.close();
  daemon = await startDaemon(root);
  web = await startWeb(opts);
  stage = 'restore after host restart';
  await open(a);
  await restorable();
  await page.goto('about:blank');
  stage = 'automatic installation and project defaults';
  const engine = JSON.parse(readFileSync(join(root, 'build-engine.json'), 'utf8'));
  save(join(root, 'build-engine.json'), JSON.stringify({ ...engine, automatic: hash }));
  const progress = (state) =>
    save(join(root, 'build-default.json'), JSON.stringify({ path: guest, state, at: Date.now() }));
  progress('installing');
  await open(b);
  assert.equal(await panes.count(), 0);
  await page.locator('html[data-theme=dark]').waitFor();
  await page.locator('.seg [aria-pressed=true]').filter({ hasText: 'Work' }).waitFor();
  await page.locator('.composer .permission-trigger[data-mode=assist]:enabled').waitFor();
  await button('Super').click();
  await field.fill('保持输入并等待自动配置');
  await page.locator('.composer .send[data-preparing=true]:enabled').waitFor();
  assert.equal(await page.locator('.build-preflight,.turn-preview').count(), 0);
  assert(!writes.includes('submit'));
  assert.equal(await button('配置构建环境').count(), 0);
  assert(!writes.includes('prepareBuild'));
  // Exercise only the queued-send deadline. Browser time and gateway
  // signatures continue to use the real clock.
  await page.evaluate(() => {
    const original = window.setTimeout;
    window.setTimeout = (fn, ms, ...args) => {
      if (ms > 115000 && ms <= 120000) {
        window.setTimeout = original;
        return original(fn, 20, ...args);
      }
      return original(fn, ms, ...args);
    };
  });
  await page.locator('.composer .send').click();
  await page.getByText(/等待时间太长/).waitFor();
  assert.equal(await field.inputValue(), '保持输入并等待自动配置');
  stage = 'lost first setup response';
  const recovered = await loseSetupReply(page, !empty);
  progress('ready');
  if (!empty) {
    await page.locator('.build-preflight').filter({ hasText: '消息已保留' }).waitFor();
    assert(await page.locator('.composer .send').isDisabled());
    assert.equal(await button('配置构建环境').count(), 0);
    await page.locator('.build-preflight').getByRole('button', { name: '重新核对' }).click();
  }
  await page.locator('.composer .send[data-preparing=false]:enabled').waitFor({ timeout: 10000 });
  await recovered();
  assert.equal(writes.filter((name) => name === 'prepareBuild').length, 1);
  assert.equal(await field.inputValue(), '保持输入并等待自动配置');
  assert(!writes.includes('submit') && !writes.includes('create'));
  assert.equal(await button('Super').getAttribute('aria-pressed'), 'true');
  await page.getByText(/现在可以发送了/).waitFor();
  await field.fill('准备完毕后继续编辑');
  assert.equal(await page.locator('.build-preflight').count(), 0);
  const config = () => JSON.parse(readFileSync(join(root, 'projects', b.id, 'environment.json'), 'utf8'));
  if (empty) {
    stage = 'new project';
    await page.getByText('想创建什么项目？').waitFor();
    assert.equal(config().starter, 'single-v1');
    assert.deepEqual(readdirSync(second), []);
    assert.match(await field.getAttribute('placeholder'), /新项目/);
  } else assert.deepEqual(config().writable, ['index.js']);
  await capture('automatic');
  await button('Chat').click();
  await field.fill('仅换行');
  await field.press('Enter');
  assert.equal(await field.inputValue(), '仅换行\n');
  await field.fill('');
  await page.locator('.rail .project').click();
  await page.locator('.folder-row.current').filter({ hasText: '岛屿笔记' }).waitFor();
  assert.equal(await page.locator('.folder-row').count(), 2);
  await capture('restored');
  if (!empty) {
    stage = 'workspace project switch';
    await page.locator('button.folder-row').filter({ hasText: a.name }).click();
    await restorable();
    await page.locator('.rail .project').click();
    await page.locator('button.folder-row').filter({ hasText: b.name }).click();
    await page.locator('.rail .project b').filter({ hasText: b.name }).waitFor();
    await field.waitFor();
    assert.equal(await panes.count(), 0);
    stage = 'new project default allowances';
    await page.locator('.profile-trigger').click();
    await page.getByRole('menuitem', { name: '预算中心' }).click();
    await checkDefaultBudget();
    await capture('default-budget');
    await button('关闭设置').click();
  }
  if (empty) {
    stage = 'first build request';
    await page.keyboard.press('Escape');
    await field.fill('');
    await button('创建个人主页').click();
    assert.match(await field.inputValue(), /个人主页/);
    await page.locator('.composer .send:enabled').click();
    const approval = page.locator('.turn-approval');
    await approval.locator('.approval-body > p > code').filter({ hasText: 'index.html' }).waitFor();
    await capture('first-approval');
    await approval.getByRole('button', { name: '拒绝' }).click();
    await approval.waitFor({ state: 'hidden' });
    assert.deepEqual(readdirSync(second), []);
    stage = 'new project settings and rescan';
    await page.locator('.profile-trigger').click();
    await page.getByRole('menuitem', { name: '个人信息' }).click();
    await section('构建环境');
    await dialog.getByText('新项目首个文件').waitFor();
    assert.equal(await dialog.getByText(/请至少勾选/).count(), 0);
    assert.equal(await dialog.getByLabel('筛选文件').count(), 0);
    assert.equal(await button('确认并续期').count(), 0);
    await capture('new-project-settings');
    save(join(second, 'index.html'), '<html><body>hello</body></html>');
    await button('重新扫描').click();
    await dialog.locator('[aria-label="可写 index.html"]:checked').waitFor();
    assert.deepEqual(config().writable, ['index.html']);
    await button('关闭设置').click();
    await page.locator('.composer textarea[placeholder^=描述任务]').waitFor();
  }
  assert.deepEqual(errors, []);
  assert(writes.includes('setLayout'));
  assert.deepEqual(
    writes.filter((name) => name !== 'setLayout'),
    [
      'scan',
      'configureBuild',
      'setPreferences',
      'setPreferences',
      'setPreferences',
      'setPreferences',
      'setBudgetPolicy',
      'setBudgetPolicy',
      'setBudget',
      'setBudget',
      'setPreferences',
      'setPreferences',
      'prepareBuild',
      ...(empty ? ['create', 'submit', 'decide', 'scan', 'prepareBuild'] : []),
    ],
  );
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
  await web?.close();
  await daemon?.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}

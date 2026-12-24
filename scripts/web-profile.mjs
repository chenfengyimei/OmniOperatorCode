// Isolated desktop fixture. Images are generated on the test page from
// colored rectangles. No host photos, user settings or model calls.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startDaemon } from '@omnioperator/product-daemon';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium } from 'playwright-core';
import { launchDocument } from '../services/web/dist/desktop.js';

delete process.env.OPENCODE_GO_API_KEY;
delete process.env.OMNICODE_HOME;
const base = realpathSync(mkdtempSync(join(tmpdir(), 'omni-profile-')));
const root = join(base, 'user');
const messages = [],
  errors = [];
let browser, daemon, page, web;
const shots = process.env.OMNI_WEB_SETUP_SHOTS;
const capture = async (name) => {
  if (!shots || !page) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, name + '.png') });
};
async function open(name) {
  const path = join(base, name);
  mkdirSync(path);
  web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web') });
  const target = await web.register(path, true);
  page = await browser.newPage({ viewport: { width: 1280, height: 844 }, locale: 'zh-CN' });
  page.setDefaultTimeout(5500);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (!r.url().endsWith('/workbench/v1')) return;
    const { body } = r.postDataJSON();
    if (
      body.action === 'submit' ||
      r.postData().includes('private-photo') ||
      r.postData().includes('data:image/')
    )
      errors.push(body.action);
    if ('key' in body) messages.push(body.action);
  });
  const file = join(root, 'launch.html');
  const grant = web.prepareLaunch(target.id, () => rmSync(file, { force: true }));
  writeFileSync(file, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
  await page.goto(pathToFileURL(file).href, { waitUntil: 'commit' });
  await page.locator('.rail .profile-trigger').waitFor();
}
const button = (name) => page.getByRole('button', { name, exact: true });
const profile = async () => {
  await page.locator('.profile-trigger').click();
  await page.getByRole('menuitem', { name: '个人信息' }).click();
  await page.locator('.personal-settings input[type=file]').waitFor({ state: 'attached' });
  await page.locator('.personal-settings input:not([type=file]):enabled').waitFor();
};
const dismiss = async () => {
  await page.mouse.click(10, 80);
  await page.locator('dialog[open]').waitFor({ state: 'detached' });
};
const stored = () => JSON.parse(readFileSync(join(root, 'personal-profile.json'), 'utf8'));
const saved = () =>
  page.locator('.personal-settings [role=status]').filter({ hasText: '仅保存在本机' }).waitFor();
async function example(color, mimeType) {
  const data = await page.evaluate(
    ({ color, mimeType }) => {
      const canvas = document.createElement('canvas');
      canvas.width = 384;
      canvas.height = 128;
      const context = canvas.getContext('2d');
      context.fillStyle = '#000';
      context.fillRect(0, 0, 384, 128);
      context.fillStyle = color;
      context.fillRect(128, 0, 128, 128);
      return canvas.toDataURL(mimeType).split(',')[1];
    },
    { color, mimeType },
  );
  return { name: 'private-photo.' + mimeType.split('/')[1], mimeType, buffer: Buffer.from(data, 'base64') };
}
try {
  daemon = await startDaemon(root);
  browser = await chromium.launch({ executablePath: process.env.OMNI_WEB_EXECUTABLE });
  await open('一号');
  assert.equal(await page.locator('.profile-trigger b').textContent(), 'OmniCode');
  assert.equal(await page.locator('.rail footer').getByText('本地已连接').count(), 0);
  await page.locator('main .composer textarea').waitFor();
  const editor = page.locator('.composer textarea');
  await editor.fill('原会话草稿');
  const original = page.url();
  await profile();
  await capture('profile-before');
  const photos = () => page.locator('.photo-editor canvas');
  const picker = () => page.locator('.photo-editor input[type=file]');
  const choose = page.waitForEvent('filechooser');
  await button('上传头像').click();
  await (await choose).setFiles(await example('#3377ee', 'image/png'));
  await photos().waitFor();
  await saved();
  for (const photo of await page.locator('.profile-avatar canvas').all()) {
    assert(await photo.evaluate((el) => el.clientWidth === el.parentElement.clientWidth));
  }
  assert.equal(stored().photo.length, 49152);
  assert.deepEqual(Array.from(Buffer.from(stored().photo, 'base64').slice(16, 20)), [51, 119, 238, 255]);
  await picker().setInputFiles({
    name: 'private-photo.png',
    mimeType: 'image/png',
    buffer: Buffer.from('bad'),
  });
  await page.locator('.personal-settings [role=alert]').filter({ hasText: '无法读取' }).waitFor();
  await picker().setInputFiles({
    name: 'private-photo.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
  });
  await page.locator('.personal-settings [role=alert]').filter({ hasText: '不超过 5 MB' }).waitFor();
  assert.equal(stored().revision, 1);
  await picker().setInputFiles(await example('#ef4411', 'image/jpeg'));
  await page.waitForFunction(
    () =>
      document.querySelector('.photo-editor canvas').getContext('2d').getImageData(48, 48, 1, 1).data[0] >
      200,
  );
  await saved();
  assert.equal(stored().revision, 2);
  await picker().setInputFiles(await example('#33ee44', 'image/webp'));
  await page.waitForFunction(
    () =>
      document.querySelector('.photo-editor canvas').getContext('2d').getImageData(48, 48, 1, 1).data[1] >
      200,
  );
  await saved();
  assert.equal(stored().revision, 3);
  const name = page.getByLabel('昵称', { exact: true });
  await capture('profile-after');
  const dialog = page.locator('dialog.settings-dialog');
  const rect = await dialog.boundingBox();
  await page.mouse.move(rect.x + 96, rect.y + 27);
  await page.mouse.down();
  await page.mouse.move(8, 75);
  await page.mouse.up();
  assert(await dialog.isVisible());
  await page.mouse.click(10, 80, { button: 'right' });
  assert(await dialog.isVisible());
  await name.fill('清晨 Morning');
  await dismiss();
  assert(await page.locator('.profile-trigger').evaluate((el) => document.activeElement === el));
  assert.equal(await editor.inputValue(), '原会话草稿');
  assert.equal(page.url(), original);
  assert.equal(await page.locator('.profile-trigger canvas').count(), 1);
  await button('Search').click();
  const quick = page.locator('dialog[open]');
  await quick.waitFor();
  const box = await quick.boundingBox();
  await page.mouse.click(box.x + 9, box.y + 30);
  assert(await quick.isVisible());
  await dismiss();
  assert.equal(await editor.inputValue(), '原会话草稿');
  await profile();
  await saved();
  assert.equal(stored().nickname, '清晨 Morning');
  await page.close();
  await web.close();
  await daemon.close();
  daemon = await startDaemon(root);
  await open('二号');
  await page.locator('.profile-trigger canvas').waitFor();
  assert.equal(await page.locator('.profile-trigger b').textContent(), '清晨 Morning');
  await profile();
  await page.setViewportSize({ width: 350, height: 720 });
  await capture('profile-mobile');
  assert(await page.locator('.settings-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await button('移除头像').click();
  await saved();
  assert.equal(stored().photo, '');
  await button('蓝色').click();
  await saved();
  assert.equal(stored().avatar, 'blue');
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.getByLabel('昵称', { exact: true }).fill('Two ');
  await saved();
  assert.equal(stored().nickname, 'Two');
  assert.equal(await page.getByLabel('昵称', { exact: true }).inputValue(), 'Two ');
  await page.keyboard.type('Words');
  await saved();
  assert.equal(stored().nickname, 'Two Words');
  await page.getByLabel('昵称', { exact: true }).fill('');
  await saved();
  assert.equal(stored().nickname, 'OmniCode');
  await page.locator('.settings-nav-foot').getByText('English').click();
  await button('Upload photo').waitFor();
  assert.equal(await page.locator('.profile-trigger b').textContent(), 'OmniCode');
  assert.equal(await page.locator('.rail footer').getByText('Local connection').count(), 0);
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.profile-trigger canvas').count(), 0);
  assert.deepEqual(messages, [...Array(9).fill('setPersonalProfile'), 'setPreferences']);
  assert.deepEqual(errors, []);
  console.log({
    build: web.build,
    browser: browser.version(),
    profileWrites: messages.filter((action) => action === 'setPersonalProfile').length,
    modelCalls: 0,
    backdrop: true,
    restart: true,
  });
} catch (e) {
  await capture('profile-error');
  console.error(e, errors, messages);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await web?.close();
  await daemon?.close();
  rmSync(base, { force: true, recursive: true, maxRetries: 4 });
}

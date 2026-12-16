// E09. Only the browser issues writes. Inspect original results through the SDK.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { amountFixture } from '../tests/web/amount-fixture.ts';
import { watchWorkbench } from '../tests/web/bidi.ts';
import { verifyKit } from './product-integrity.mjs';

const profile = process.env.OMNI_GIT_PROFILE;
assert(profile, 'Provide the verified synthetic repository profile');

for (const k of [
  'OPENCODE_GO_API_KEY',
  'OMNICODE_HOME',
  'OMNI_GIT_PROFILE',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[k];
const args = process.argv.slice(2);
const moz = args[0] === '--moz-firefox';
if (moz) args.shift();
const observe = args[0] === '--observe';
if (observe) args.shift();
const overlay = args[0] === '--workspace-ui';
if (overlay) args.shift();
const narrow = args[0] === '--narrow';
if (narrow) args.shift();
const [label, directory] = args;
assert(!args.length || (args.length === 2 && /^R\d+$/.test(label) && directory));
assert(!(overlay && observe));
assert(observe || overlay ? label === 'R32' : label !== 'R32');
const kit = directory && realpathSync(directory);
const platform = process.platform + '-' + process.arch;
const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
if (moz) assert(engine === 'firefox' && process.env.OMNI_WEB_EXECUTABLE);
if (kit) {
  const index = JSON.parse(readFileSync(new URL('../docs/acceptance/web-candidate.json', import.meta.url)));
  const pin = index.builds[label]?.[platform];
  assert(pin?.manifestSha256);
  verifyKit(kit, pin.manifestSha256);
}
const prefix = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (name, file = 'index') =>
  import(
    kit
      ? pathToFileURL(join(prefix, name, 'dist', file + '.js')).href
      : '@omnioperator/' + name + (file === 'index' ? '' : '/' + file)
  );
const { startDaemon } = await pkg('product-daemon');
const { startWeb } = await pkg('web-gateway');
const { connect } = await pkg('product-sdk');
const { workbench } = await pkg('product-sdk', 'workbench-v1');
// Read the unmodified host from the verified kit. The diagnostic page is
// outside the kit. Report both identities so it cannot pass as a new build.
const installed = join(prefix, kit ? 'omnicode' : 'cli', 'dist/web');
const assets = overlay ? resolve('interfaces/cli/dist/web') : installed;
const identify = (dir) => JSON.parse(readFileSync(join(dir, 'manifest.json'))).build;
if (overlay) assert.notEqual(identify(assets), identify(installed));
const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-source-')));
const root = join(base, 'profile'),
  path = join(base, 'project');

const question = 'Inspect the fee calculation';
const first = 'Local fixture review complete.';
let browser,
  client,
  daemon,
  web,
  watcher,
  code,
  stage = 'setup';
const messages = [],
  writes = [],
  errors = [],
  lookups = [];
let count = 0,
  trigger,
  late;
const model = createServer(async (req, res) => {
  let body = '';
  req.setEncoding('utf8');
  for await (const part of req) body += part;
  if (req.headers.authorization || req.method !== 'POST') errors.push('unexpected model call');
  messages.push(body);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const row of [
    {
      choices: [{ index: 0, delta: { content: first }, finish_reason: null }],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 15, completion_tokens: 6, total_tokens: 21 } },
  ])
    res.write('data: ' + JSON.stringify(row) + '\n\n');
  res.end('data: [DONE]\n\n');
});
const input = (page) => page.locator('.composer textarea');
const button = (page, name) => page.getByRole('button', { name, exact: true });
try {
  mkdirSync(path);
  const fixture = amountFixture(path, base, profile);
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const p = await client.projects.open({ path });
  const project = p.id,
    trust = (await p.trust(true)).revision;
  await client.call('model.set', {
    project,
    key: 'model',
    provider: 'local',
    model: 'local',
    endpoint: 'http://127.0.0.1:' + model.address().port + '/v1',
    revision: 0,
    tokens: 50000,
    cost: 100000,
    rate: 1000000,
  });
  const call = (body, generation) => workbench({ project, trust, generation, body }, root);
  const { generation } = await call({ action: 'open' }, 0);
  const read = (body) => call(body, generation);
  web = await startWeb({
    root,
    assets,
    notice: (v) => {
      code = v;
    },
  });
  await web.register(path);

  let probe;
  watcher = watchWorkbench(web.origin, ({ packet, response }) => {
    const { body } = packet;
    if ('key' in body) writes.push(body);
    if (body.action === 'lookup') lookups.push(body.intent);
    if (body.action === 'source') {
      count++;
      // Only delay or alter this read-only reply. No POST is re-signed or replayed.
      if (probe) {
        const edit = probe;
        probe = undefined;
        const end = response.end.bind(response);
        response.end = (data) => {
          const reply = JSON.parse(data);
          if (!reply.ok || reply.request !== packet.request) {
            errors.push('unexpected source response');
            return end(data);
          }
          edit(reply, (value) => end(JSON.stringify(value)));
          return response;
        };
      }
    }
    // Deliberate local editor race after the request left the browser.
    if (body.action === 'submit' && trigger) {
      trigger = false;
      late = fixture.change(4);
    }
  });
  browser = await { chromium, firefox, webkit }[engine].launch({
    headless: true,
    timeout: 15000,
    executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
    ...(moz && { channel: 'moz-firefox', args: ['--no-remote'] }),
  });
  const page = await browser.newPage({
    locale: 'zh-CN',
    serviceWorkers: 'block',
    viewport: narrow ? { width: 320, height: 480 } : { width: 1380, height: 810 },
  });
  page.setDefaultTimeout(8500);
  page.on('pageerror', () => errors.push('page error'));
  await page.route('**/*', (r) => {
    if (new URL(r.request().url()).origin === web.origin) return r.continue();
    errors.push('foreign origin');
    return r.abort();
  });
  await page.goto(web.origin);
  const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
  await pin.waitFor();
  assert.equal(await pin.textContent(), code);
  if (narrow) await button(page, 'EN').click();
  web.allow(code, 'chat', [project]);
  const editor = input(page),
    chip = page.locator('.composer .chip'),
    send = page.locator('.composer .send');
  const named = (zh, en) => button(page, narrow ? en : zh);
  const open = () => named('引用源码', 'Reference source').click();
  const stale = page.locator('.composer [role="status"]').filter({ hasText: /引用已失效|Reference expired/ });
  const snapshot = () => read({ action: 'snapshot', after: 0, watermark: 0 });
  async function scan(n) {
    await open();
    await (n === 1 ? named('扫描', 'Scan') : named('重新扫描', 'Rescan')).click();
    await page
      .locator('.files aside')
      .getByText(new RegExp('v' + n + ' ·'))
      .waitFor();
    assert.equal((await snapshot()).index, n);
  }
  async function select(row, query) {
    stage = 'search';
    const field = page.getByLabel(narrow ? 'Search files or text' : '搜索文件或内容');
    await field.fill(query);
    await field.press('Enter');
    await page.getByTitle(row.file, { exact: true }).click();
    stage = 'symbol';
    const select = page.getByLabel(narrow ? 'Local symbol hints' : '本地语法提示');
    await select.selectOption({ label: 'withFee · L' + row.line });
    const target = page
      .locator('.code .highlight')
      .getByRole('button', { name: 'L' + row.line, exact: true });
    await target.waitFor();
    assert.equal(await page.locator('.code .highlight code').textContent(), row.selected);
    assert(!page.url().includes(row.file) && !page.url().includes('withFee'));
    await target.press('Enter');
    await chip.waitFor();
    assert((await chip.textContent()).includes(row.file + ' · L' + row.line));
    assert.equal(await editor.inputValue(), question);
    assert.equal(await stale.count(), 0);
    await page.locator('.composer .send:enabled').waitFor();
  }
  const declined = [];
  async function inspect(row, index) {
    const lookup = named('按原请求核查', 'Inspect original request');
    await lookup.waitFor();
    const command = writes.at(-1);
    assert.equal(command.action, 'submit');
    assert.deepEqual(command.anchor, {
      index,
      file: row.file,
      line: row.line,
      end: row.line,
      digest: row.digest,
    });
    assert.equal(command.text, question);
    assert(!JSON.stringify(command).includes(row.selected));
    const { intent } = await read({ action: 'lookup', intent: command.key });
    assert.equal(intent.state, 'declined');
    assert.equal(intent.reason, 'CONFLICT');
    assert.equal(
      (await read({ action: 'thread', session: command.session, watermark: 0, after: 0 })).total,
      0,
    );
    await lookup.click();
    await lookup.waitFor({ state: 'detached' });
    await page.locator('.composer textarea:enabled').waitFor();
    assert.equal(lookups.at(-1), command.key);
    assert.equal(await editor.inputValue(), question);
    assert.equal(messages.length, 0);
    declined.push({
      index,
      line: row.line,
      original: true,
      kept: await chip.isVisible(),
      reason: intent.reason,
    });
  }
  async function blocked() {
    await stale.waitFor();
    assert(await send.isDisabled());
    assert(await chip.isVisible());
    assert.equal(await editor.inputValue(), question);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const before = writes.length;
    await editor.press('Enter');
    assert.equal((await snapshot()).usage.requests, 0);
    assert.equal(writes.length, before);
    assert.equal(messages.length, 0);
  }
  await editor.fill(question);
  stage = 'first scan';
  await scan(1);
  await select(fixture.first, 'withFee');
  stage = 'baseline';
  const second = fixture.advance();
  await scan(2);
  await page.locator('header.top button[title=Chat]').click();
  await chip.waitFor();
  stage = 'old index';
  if (observe) {
    assert(await send.isEnabled());
    await editor.press('Enter');
    await inspect(fixture.first, 1);
  } else await blocked();
  const beforeReselect = (await snapshot()).total;
  assert.equal(beforeReselect, observe ? 1 : 0);
  await open();
  await select(second, second.file);
  const checks = [];
  if (!observe) {
    stage = 'late preflight';
    const ready = Promise.withResolvers();
    probe = (reply, deliver) => ready.resolve(() => deliver(reply));
    await editor.press('Enter');
    const release = await Promise.race([ready.promise, delay(6000, null, { ref: false })]);
    assert(release);
    try {
      await open();
      await page.locator('header.top button[title=Chat]').click();
      await chip.waitFor();
    } finally {
      release();
    }
    await page.locator('.composer .send:enabled').waitFor();
    assert.equal((await snapshot()).total, 0);
    assert.equal(await editor.inputValue(), question);
    checks.push('left-and-returned');
    stage = 'mismatched preflight';
    probe = (reply, deliver) => deliver({ ...reply, result: { ...reply.result, index: 1 } });
    await send.click();
    await blocked();
    assert.equal(probe, undefined);
    assert.equal((await snapshot()).total, 0);
    assert.deepEqual(
      writes.map((w) => w.action),
      ['scan', 'scan'],
    );
    checks.push('wrong-index');
    await open();
    await select(second, second.file);
  }
  stage = 'changed bytes';
  const third = fixture.change(3);
  const before = count;
  await editor.press('Enter');
  if (observe) await inspect(second, 2);
  else await blocked();
  assert.equal(count - before, observe ? 0 : 1);
  assert.equal((await snapshot()).total, beforeReselect);
  if (!observe) {
    await chip.press('Enter');
    assert(await editor.evaluate((el) => el === document.activeElement));
    assert(await send.isEnabled());
  }
  await scan(3);
  await select(third, 'withFee');
  stage = 'race';
  trigger = true;
  await send.click();
  await inspect(third, 3);
  assert(late && !trigger);
  if (!observe) await blocked();
  assert.equal((await snapshot()).total, 1);
  await scan(4);
  await select(late, late.file);
  stage = 'fresh';
  await editor.press('Enter');
  await page.locator('.turn').getByText(first, { exact: true }).waitFor();
  await page.locator('.turn .status[data-state=completed]').waitFor();
  assert.equal(await editor.inputValue(), '');
  assert.equal(await chip.count(), 0);
  const final = writes.at(-1);
  assert.equal(final.action, 'submit');
  assert.deepEqual(final.anchor, {
    index: 4,
    file: late.file,
    line: late.line,
    end: late.line,
    digest: late.digest,
  });
  assert.equal(final.text, question);
  const thread = await read({ action: 'thread', session: final.session, watermark: 0, after: 0 });
  assert.equal(thread.total, 1);
  const { file, digest, line, end } = final.anchor;
  const row = thread.items[0];
  assert.equal(row.state, 'completed');
  assert.equal(
    row.input,
    question + '\n\n[Source reference ' + JSON.stringify({ file, digest, line, end }) + ']\n' + late.selected,
  );
  assert.equal(messages.length, 1);
  assert(messages[0].includes(late.selected));
  assert(
    !/UNSELECTED_|FIXTURE_PRIVATE_RULE|revision [123]|return cents - fee|refund \? cents/.test(messages[0]),
  );
  const { usage, total } = await snapshot();
  assert.equal(total, 1);
  assert.deepEqual([usage.requests, usage.tokens, usage.unknown, usage.reserved], [1, 21, 0, 0]);
  assert.equal(new Set(writes.map((w) => w.key)).size, writes.length);
  const receipts = [];
  for (const write of writes) {
    const { intent } = await read({ action: 'lookup', intent: write.key });
    assert.equal(intent.action, write.action);
    assert.equal(intent.state, write.action === 'submit' && write !== final ? 'declined' : 'accepted');
    receipts.push(write.action + '-' + intent.state);
  }
  assert.equal(receipts.length, observe ? 9 : 7);
  const journal = await read({ action: 'recent', after: 0 });
  assert.equal(journal.total, writes.length);
  assert.deepEqual(journal.items.map((r) => r.key).sort(), writes.map((r) => r.key).sort());
  assert.equal(lookups.length, declined.length);
  assert.deepEqual(
    declined.map((r) => r.kept),
    observe ? [false, true, true] : [true],
  );
  assert.equal(count, observe ? 8 : 15);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      platform,
      engine,
      browser: browser.version(),
      ...(moz && { channel: 'moz-firefox' }),
      build: identify(assets),
      ...(overlay && { host: label, originalBuild: identify(installed) }),
      packaged: !!kit && !overlay,
      overlay,
      observe,
      narrow,
      fixture: fixture.check(),
      beforeReselect,
      declined,
      receipts,
      checks,
      sourceReads: count,
      selected: late.line,
      onlySelected: true,
      requests: usage.requests,
      tokens: usage.tokens,
      unknown: usage.unknown,
      reserved: usage.reserved,
      externalModel: false,
    }),
  );
} catch (e) {
  console.error(
    'E09',
    stage,
    e.name,
    e.stack?.match(/(?:web-source-reference.mjs|amount-fixture.ts):\d+/g),
    writes.map((w) => w.action),
    messages.length,
  );
  process.exitCode = 1;
} finally {
  await browser?.close();
  watcher?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  model.closeAllConnections();
  model.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 4 });
}

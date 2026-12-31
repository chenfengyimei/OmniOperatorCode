// WF21–24. Browser commands only. The owner changes trust independently.
// No credentials, guest, test hooks in the product, or non-loopback services.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { trialBuild } from './web-trial-build.mjs';

for (const name of [
  'OPENCODE_GO_API_KEY',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
  'OMNICODE_HOME',
])
  delete process.env[name];
const kit = process.argv[2] ? realpathSync(process.argv[2]) : undefined;
const prefix = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const assets = join(prefix, kit ? 'omnicode' : 'cli', 'dist/web');
const { manifest, archived } = trialBuild(assets, kit);
const pkg = (name) =>
  import(kit ? pathToFileURL(join(prefix, name, 'dist/index.js')).href : '@omnioperator/' + name);
const { startDaemon } = await pkg('product-daemon');
const { connect } = await pkg('product-sdk');
const { startWeb } = await pkg('web-gateway');
const directory = realpathSync(mkdtempSync(join(tmpdir(), 'wb-disconnect-')));
const root = join(directory, 'state'),
  path = join(directory, 'project');
const origin = '127.0.0.1';
const unit = 16384;
const errors = [],
  observations = [],
  opened = [];
const frame = (delta, finish_reason = null) =>
  'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
const server = createServer(async (req, res) => {
  let text = '';
  for await (const part of req) text += part;
  const n = opened.length + 1;
  assert.equal(req.url, '/v1/chat/completions');
  assert(!req.headers.authorization);
  const body = JSON.parse(text);
  assert(!body.tools?.length && body.stream === true);
  assert(body.messages.at(-1).content.includes('probe-' + n), 'Unexpected replay or wrong input');
  assert(n <= 4, 'No request may escape the exhausted cap');
  const ended = once(res, 'close');
  opened.push({ res, ended });
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(frame({ content: 'fragment-' + n }));
  if (n === 1) {
    // A complete argument object and finish reason without [DONE] must
    // never turn into a usable model answer, tool, or replayable history.
    res.write(
      frame({
        tool_calls: [
          {
            index: 0,
            id: 'only',
            type: 'function',
            function: { name: 'test', arguments: '{"suite":"unit"}' },
          },
        ],
      }),
    );
    res.end(frame({}, 'tool_calls'));
  } else if (n === 2) {
    // Completion without the optional usage event still costs a full hold.
    res.end(frame({ content: '-complete' }, 'stop') + 'data: [DONE]\n\n');
  }
});
let daemon, client, web, browser, tab, project, code;
const button = (name) => tab.getByRole('button', { name, exact: true }).first();
const runs = () => client.call('runs.list', { project });
const meter = () => client.call('usage.get', { project });
async function until(read, predicate, label) {
  const start = performance.now();
  while (performance.now() - start < 12000) {
    const value = await read();
    if (predicate(value)) return value;
    await delay(35);
  }
  throw Error('Timed out awaiting ' + label);
}
async function bind() {
  web = await startWeb({
    root,
    assets,
    notice: (value) => {
      code = value;
    },
  });
  await web.register(path);
  tab = await browser.newPage({
    locale: 'zh-CN',
    serviceWorkers: 'block',
    viewport: { width: 1360, height: 840 },
  });
  tab.setDefaultTimeout(12000);
  tab.on('pageerror', (e) => errors.push(e.name));
  await tab.route('**/*', (r) =>
    new URL(r.request().url()).origin === web.origin ? r.continue() : r.abort(),
  );
  await tab.goto(web.origin);
  const digits = tab.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
  await digits.waitFor();
  assert.equal(await digits.textContent(), code);
  web.allow(code, 'work', [project]);
  if (!archived) await button('新建会话').click();
  await tab.locator('.composer').waitFor();
}
async function stop() {
  await tab?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  tab = web = client = daemon = undefined;
}
async function start() {
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const p = await client.projects.open({ path });
  if (!project) {
    project = p.id;
    await p.trust(true);
    await client.call('model.set', {
      project,
      provider: 'local',
      model: 'local',
      endpoint: 'http://' + origin + ':' + server.address().port + '/v1',
      key: 'local',
      revision: 0,
      tokens: unit * 4,
      cost: unit * 4,
      rate: 1000000,
    });
  }
  assert.equal(project, p.id);
  await bind();
}
async function submit(n) {
  if (!archived)
    await tab.locator('.composer .seg').getByRole('button', { name: 'Chat', exact: true }).click();
  await tab.locator('.composer textarea').fill('probe-' + n);
  await button('发送').click();
  const row = tab
    .locator('.turn')
    .filter({ has: tab.locator('.question').filter({ hasText: 'probe-' + n }) });
  await row.waitFor();
  return row;
}
async function check(n) {
  const count = Math.min(n, 4);
  const { requests, unknown, reserved, cost, tokens } = await until(
    meter,
    (m) => m.requests === count && m.reserved === 0,
    'usage',
  );
  assert.deepEqual([requests, unknown, reserved, cost, tokens], [count, unit * count, 0, unit * count, 0]);
  const rows = await runs();
  const states = rows.map((r) => r.state);
  assert.deepEqual(states, ['review', 'completed', 'cancelled', 'cancelled', 'failed'].slice(0, n));
  if (n === 5) assert.equal(rows[4].reason, 'BUDGET');
  assert.equal(opened.length, count);
  assert(!rows.some((r, i) => i !== 1 && r.answer !== undefined));
  const entries = await client.call('conversations.get', { project, session: rows[0].session });
  assert.deepEqual(entries.history, n > 1 ? [{ input: 'probe-2', answer: 'fragment-2-complete' }] : []);
  const p = await client.projects.open({ path });
  const info = await p.inspect();
  assert.equal(info.operations.length, 0);
  assert.equal(info.reviews.length, 0);
  observations.push({
    states,
    requests,
    unknown,
    reserved,
    cost,
    tokens,
    history: entries.history.length,
    operations: info.operations.length,
  });
  return rows;
}
try {
  mkdirSync(path);
  server.listen(0, origin);
  await once(server, 'listening');
  const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
  browser = await { chromium, firefox, webkit }[engine].launch({
    headless: true,
    ...(process.env.OMNI_WEB_EXECUTABLE ? { executablePath: process.env.OMNI_WEB_EXECUTABLE } : {}),
  });
  await start();
  for (const n of [1, 2, 3, 4]) {
    const row = await submit(n);
    if (n < 3) {
      await row
        .locator(n === 1 ? '[data-state=review]' : archived ? '[data-state=completed]' : '.response-actions')
        .waitFor();
    } else {
      await row.locator('[data-state=running]').waitFor();
      const { res, ended } = await until(() => opened.at(n - 1), Boolean, 'held stream');
      assert.equal((await meter()).reserved, unit);
      if (n === 3) {
        await row.getByRole('button', { name: '取消运行' }).click();
        await tab.getByRole('dialog').getByRole('button', { name: '取消运行', exact: true }).click();
        await row.locator('[data-state=cancelled]').waitFor();
      } else {
        await (await client.projects.open({ path })).trust(false);
        await tab.getByText('连接已锁定').waitFor();
        assert.equal(await tab.locator('.turn').count(), 0);
      }
      // A late server completion must not reach the terminal run. Confirm
      // the transport was actually aborted before attempting the late send.
      await until(() => res.destroyed, Boolean, 'upstream abort');
      await ended;
      res.end(frame({ content: 'late-result-' + n }, 'stop') + 'data: [DONE]\n\n');
      if (n === 4) {
        await (await client.projects.open({ path })).trust(true);
        assert.equal(await tab.locator('.turn').count(), 0);
        await tab.close();
        await web.close();
        await bind();
      }
    }
    await check(n);
  }
  const fifth = await submit(5);
  await fifth.locator('[data-state=failed]').waitFor();
  const locked = await check(5);
  for (let n = 0; n < 2; n++) {
    await stop();
    await start();
    assert.deepEqual(await check(5), locked);
    if (archived) {
      await button('环境与用量').click();
      await tab.getByText('未知用量仍占额度，请按原请求核查。').waitFor();
    } else {
      await button('打开设置').click();
      const dialog = tab.locator('.settings-dialog');
      await dialog.getByRole('button', { name: '用量与费用', exact: true }).click();
      const usage = await meter();
      for (const [label, value] of [
        ['请求次数', usage.requests],
        ['已结算 Token', usage.tokens],
        ['已预留 Token', usage.reserved],
        ['未确认 Token', usage.unknown],
      ]) {
        const card = dialog.locator('.metric').filter({ has: tab.getByText(label, { exact: true }) });
        await card.getByText(value.toLocaleString('zh-CN'), { exact: true }).waitFor();
      }
      await dialog.getByText(/合计包含预留和未确认用量/).waitFor();
      const total = dialog.getByRole('progressbar', { name: 'Token 合计' });
      assert.equal(await total.getAttribute('value'), String(usage.unknown));
      assert.equal(await total.getAttribute('max'), String(unit * 4));
    }
    assert(!/late-result-/.test((await tab.locator('body').textContent()) ?? ''));
  }
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      engine,
      browser: browser.version(),
      packaged: !!kit,
      build: manifest.build,
      checks: [
        'unfinished+no-tool',
        'complete+usage-missing',
        'abort+late-response',
        'trust-revoked+fresh-pair',
        'budget-refusal',
        'two-restarts+same-runs',
      ],
      observations,
      externalModel: false,
    }),
  );
} finally {
  server.closeAllConnections();
  server.close();
  await stop();
  await browser?.close();
  rmSync(directory, { force: true, recursive: true, maxRetries: 5 });
}

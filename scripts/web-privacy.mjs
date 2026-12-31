// Independent, temporary profile. Every Go request is refused before model dispatch.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { trialBuild } from './web-trial-build.mjs';

for (const key of [
  'OPENCODE_GO_API_KEY',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNICODE_HOME',
])
  delete process.env[key];
const args = process.argv.slice(2);
const mixed = args.includes('--mixed');
const keyboard = args.includes('--approval-keys');
const controls = args.includes('--approval-controls');
const receipts = controls || args.includes('--approval-receipts');
const pointer = args.includes('--approval-pointer');
assert(!pointer || !(receipts || keyboard || mixed), 'Run the pointer trials in a fresh profile');
const release = args.find(
  (a) =>
    ![
      '--mixed',
      '--approval-keys',
      '--approval-receipts',
      '--approval-controls',
      '--approval-pointer',
    ].includes(a),
);
const kit = release ? realpathSync(release) : null;
if (mixed) assert(kit, 'Pass the local package to the multi-client test');
const prefix = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (name) =>
  import(kit ? pathToFileURL(join(prefix, name, 'dist/index.js')).href : '@omnioperator/' + name);
const assets = join(prefix, kit ? 'omnicode' : 'cli', 'dist/web');
const { manifest, archived } = trialBuild(assets, kit);
const { startDaemon } = await pkg('product-daemon'),
  { startWeb } = await pkg('web-gateway'),
  { connect } = await pkg('product-sdk');
const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-private-')));
const root = join(base, 'state'),
  path = join(base, 'private-name');
const checks = [],
  unexpected = [];
let daemon, client, web, browser, code;
try {
  mkdirSync(path);
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const p = await client.projects.open({ path });
  await p.trust(true);
  await client.call('model.set', {
    project: p.id,
    provider: 'go',
    model: 'deepseek-v4.1-flash',
    endpoint: 'https://opencode.ai/inference/go/openai/v1',
    key: randomUUID(),
    tokens: 50000,
    cost: 100000,
    rate: 4,
    revision: 0,
  });
  const c = await p.conversations.create({ title: 'hidden-history-title' });
  web = await startWeb({
    root,
    assets,
    notice: (x) => {
      code = x;
    },
  });
  await web.register(path);
  const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
  const browserType = { chromium, webkit, firefox }[engine];
  assert(browserType);
  browser = await browserType.launch({
    headless: true,
    ...(process.env.OMNI_WEB_EXECUTABLE ? { executablePath: process.env.OMNI_WEB_EXECUTABLE } : {}),
  });
  if (pointer) {
    const { approvalPointer } = await import('./web-approval-pointer.mjs');
    const results = [];
    for (const width of [320, 1420])
      for (const en of [false, true])
        results.push(await approvalPointer({ browser, web, getCode: () => code, p, client, width, en }));
    if (results.some((r) => Math.abs(r.shift) > 1 || !r.hit || !r.opened)) {
      console.error(JSON.stringify(results));
      throw Error('Cancel moved or failed to open while the pointer was down');
    }
    checks.push({ approvalPointer: results });
  }
  if (keyboard) {
    const { approvalKeys } = await import('./web-key-driver.mjs');
    const results = [];
    for (const width of [320, 1420])
      for (const en of [true, false]) {
        results.push(await approvalKeys({ browser, engine, web, getCode: () => code, p, client, width, en }));
      }
    checks.push({ approvalKeys: results });
  }
  if (receipts) {
    const { approvalReceipts } = await import('./web-approval-receipts.mjs');
    const results = [];
    for (const width of [320, 1420])
      for (const en of [false, true])
        results.push(
          await approvalReceipts({ browser, web, getCode: () => code, p, client, width, en, controls }),
        );
    if (results.some((r) => r.failed)) {
      for (const result of results) console.error(JSON.stringify(result));
      throw Error('Approval receipt check failed');
    }
    checks.push({ approvalReceipts: results });
  }
  const tab = await browser.newPage({ locale: 'zh-CN', acceptDownloads: true, serviceWorkers: 'block' });
  tab.setDefaultTimeout(8000);
  await tab.clock.install({ time: new Date() });
  tab.on('pageerror', (e) => unexpected.push(e.name));
  let sent = 0;
  await tab.route('**/*', (r) => {
    const req = r.request();
    if (new URL(req.url()).origin !== web.origin) {
      unexpected.push('external');
      return r.abort();
    }
    if (req.method() === 'POST') {
      const b = req.postDataJSON().body;
      if (b.action === 'submit') sent++;
      if (b.action === 'decide' && b.decision !== 'reject') {
        unexpected.push('approval');
        return r.abort();
      }
    }
    return r.continue();
  });
  await tab.goto(web.origin);
  const pin = tab.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
  await pin.waitFor();
  assert((await pin.textContent()) === code);
  web.allow(code, 'work', [p.id]);
  const btn = (name, scope = tab) => scope.getByRole('button', { name, exact: true }).first();
  await tab.locator('.rail').getByText('hidden-history-title', { exact: true }).click();
  await tab.locator('.composer button:enabled').filter({ hasText: '保存草稿' }).waitFor();
  const text = tab.locator('.composer textarea');
  await btn(/^(?:Chat|规划)$/, tab.locator('.composer .seg')).click();
  const long = '长文'.repeat(archived ? 4000 : 16384) + '🌲末';
  await text.fill(long);
  assert.equal(await text.inputValue(), long);
  await text.press('Enter');
  await tab.getByText(/请缩短/).waitFor();
  assert((await btn('发送').isDisabled()) && (await btn('保存草稿').isDisabled()));
  assert.equal(sent, 0);
  if (archived) {
    const overBytes = '字'.repeat(5461) + 'ab';
    await text.fill(overBytes);
    await text.press('Enter');
    await tab.getByText(/请缩短 .*UTF-8/).waitFor();
    assert.equal(await text.inputValue(), overBytes);
    assert(await btn('发送').isDisabled());
    assert.equal(sent, 0);
    await text.fill('字'.repeat(5461) + 'a');
    assert(await btn('发送').isEnabled());
    await text.fill('a'.repeat(8000));
    assert(await btn('发送').isEnabled());
    assert(await btn('保存草稿').isDisabled());
    await text.fill('字'.repeat(4096));
    assert(await btn('保存草稿').isEnabled());
    checks.push('4096+8000+16384-utf8+overflow-preserved-no-submit');
  } else {
    const full = '🌲'.repeat(32768);
    await text.fill(full);
    assert(await btn('发送').isEnabled());
    assert(await btn('保存草稿').isEnabled());
    await text.fill(full + '字');
    assert(await btn('发送').isDisabled());
    assert(await btn('保存草稿').isDisabled());
    assert.equal(sent, 0);
    checks.push('unicode-32768+overflow-preserved-no-submit');
  }
  const secret = 'Synthetic-example-not-for-export';
  await text.fill(secret);
  if (archived) await tab.locator('.outbound summary').click();
  else await tab.locator('.context-meter .window-trigger').focus();
  await tab.getByText(archived ? /最近至多 12 轮/ : /上下文用量/).waitFor();
  await btn(/^(?:Chat|规划)$/, tab.locator('.composer .seg')).click();
  await btn('发送').click();
  if (archived) await btn('查看审批范围').click();
  else await tab.locator('.turn-approval details summary').click();
  await tab.locator('.model-scope code').filter({ hasText: 'https://opencode.ai' }).waitFor();
  await tab.locator('pre').filter({ hasText: secret }).waitFor();
  const inboxTab = tab
    .locator(archived ? '.rail button' : '.wb-metrics button')
    .filter({ hasText: archived ? '审批中心' : '待我处理' })
    .first();
  if (!archived) {
    const checkAmounts = async () => {
      const summary = await tab
        .locator('.model-scope:visible')
        .filter({ hasText: 'https://opencode.ai' })
        .textContent();
      assert.match(summary, /费用上限 \$0\.1\b/);
      assert.match(summary, /\$0\.000004 \/ 百万 Token/);
      assert.doesNotMatch(summary, /配置单位/);
    };
    await checkAmounts();
    await btn('工作台').click();
    await inboxTab.click();
    await tab.locator('.model-scope code').filter({ hasText: 'https://opencode.ai' }).waitFor();
    await tab.locator('pre').filter({ hasText: secret }).waitFor();
    await checkAmounts();
    checks.push('approval-and-inbox-usd-micro-precision');
  }
  await btn('拒绝').click();
  await btn('拒绝', tab.getByRole('dialog')).click();
  await tab.getByText(archived ? '暂无待审批操作' : '当前没有需要你处理的操作。', { exact: true }).waitFor();
  assert.equal((await p.approvals()).length, 0);
  checks.push('prompt+origin+disclosure-rejected');
  if (archived) await btn('环境与用量').click();
  else {
    await btn('打开设置').click();
    await btn('当前项目').click();
  }
  const envPanel = tab.locator('.environment');
  await envPanel.getByText(/Super 和 Work 需要隔离环境|尚未配置构建环境/).waitFor();
  const envFile = join(root, 'projects', p.id, 'environment.json');
  const digest = 'c'.repeat(64);
  const eid = 'example-private-service';
  const refreshConfig = async (patch) => {
    writeFileSync(
      envFile,
      JSON.stringify({
        project: p.id,
        image: 'sha256:' + digest,
        executableDigest: digest,
        files: ['run.sh', 'work.ts', 'services/' + eid + '.mjs'],
        writable: ['work.ts'],
        terminal: { entry: 'run.sh', port: 55021, body: digest },
        expires: Date.now() + 60000,
        extensions: [{ id: eid, project: p.id, kind: 'stdio', revision: 1, enabled: true, digest }],
        ...patch,
      }),
      { mode: 0o600 },
    );
    const captured = tab.waitForResponse(
      (r) => r.request().method() === 'POST' && r.request().postDataJSON()?.body?.action === 'readiness',
    );
    await btn('重新核对').click();
    const wire = await (await captured).text();
    for (const v of [eid, '55021', 'run.sh', 'work.ts', digest, 'opencode']) assert(!wire.includes(v));
  };
  await refreshConfig({ project: randomUUID() });
  await envPanel.getByText(/配置无效/).waitFor();
  await refreshConfig({});
  await envPanel.getByText('stdio', { exact: true }).waitFor();
  await envPanel.getByText(/模型不匹配/).waitFor();
  await envPanel.getByText('受控服务', { exact: true }).waitFor();
  await refreshConfig({ expires: Date.now() - 1 });
  await envPanel.getByText(/配置已失效/).waitFor();
  assert.equal(await envPanel.getByText('stdio', { exact: true }).count(), 0);
  unlinkSync(envFile);
  checks.push('declaration-absent-cross-project-rejected-incompatible-no-path-expired');
  await tab.locator('.support summary').click();
  await btn('预览摘要').click();
  const preview = await tab.locator('.support pre').textContent();
  const [download] = await Promise.all([tab.waitForEvent('download'), btn('保存诊断摘要').click()]);
  assert.equal(download.suggestedFilename(), 'omnicode-diagnostics.json');
  const json = readFileSync(await download.path(), 'utf8').trim();
  assert.equal(json, preview);
  const values = JSON.parse(json);
  assert.deepEqual(Object.keys(values).sort(), [
    'eventsBehind',
    'modelConfigured',
    'pending',
    'requests',
    'reserved',
    'sessions',
    'tokens',
    'unknown',
    'version',
  ]);
  assert(Object.values(values).every((x) => typeof x === 'boolean' || Number.isSafeInteger(x)));
  for (const s of [p.id, c.id, code, secret, path, 'deepseek', 'opencode', 'hidden-history-title'])
    assert(!json.includes(s));
  await download.delete();
  checks.push('local-download-exact-preview+allowlisted-counters-only');
  if (!archived) {
    await btn('关闭设置').click();
    await btn('工作台').click();
  }
  if (mixed) {
    const { compete } = await import('./web-clients.mjs');
    checks.push(await compete({ kit, root, path, p, c, client, tab, btn }));
  }
  const job = await c.submit({ mode: 'ask', text: secret, requestKey: randomUUID() });
  assert.equal((await job.result(AbortSignal.timeout(5000))).state, 'approval');
  const [a] = await p.approvals();
  // Wait for the independent native submission to reach the current page
  // before opening its dialog. The view may be showing an earlier snapshot.
  await (archived ? inboxTab.locator('.badge') : tab.locator('.rail .links .badge'))
    .filter({ hasText: /^1$/ })
    .waitFor();
  // Move only the wall clock, before loading the approval. Advancing the
  // entire scheduler also fires unrelated transport and lifecycle timers.
  await tab.clock.setSystemTime(a.expires - 3000);
  await inboxTab.click();
  await btn('仅批准本次').click();
  await tab.getByRole('dialog').waitFor();
  const approve = btn('仅批准本次', tab.getByRole('dialog'));
  assert(await approve.isEnabled());
  await tab.getByText('已过期，不能继续审批', { exact: true }).waitFor();
  assert(await approve.isDisabled());
  assert((await tab.evaluate(() => Date.now())) >= a.expires);
  // Only the client clock advanced. Explicitly settle the real pending request.
  await p.decide(a.id, a.revision, 'reject');
  assert.equal((await job.status()).state, 'cancelled');
  checks.push('open-dialog-client-expiry+native-reject');
  const u = await client.call('usage.get', { project: p.id });
  assert.deepEqual([u.requests, u.tokens, u.reserved, u.unknown, sent], [0, 0, 0, 0, 1]);
  assert.deepEqual(unexpected, []);
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      engine,
      browser: browser.version(),
      build: manifest.build,
      packaged: !!kit,
      checks,
      modelRequests: u.requests,
      externalModel: false,
    }),
  );
} finally {
  await browser?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}

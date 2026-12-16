// Offline, pinned N162 → two consecutive pinned Web candidates. Only the test's private state can be opened or restored.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

assert.equal(process.argv.length, 5, 'Expected N162 and the previous and candidate native archives');
for (const key of [
  'OPENCODE_GO_API_KEY',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNI_CONTAINER_FIXTURE',
  'OMNICODE_HOME',
  'NODE_OPTIONS',
  'NODE_PATH',
])
  delete process.env[key];
// Node's recursive copy creates directories under the process umask.
if (process.platform !== 'win32') process.umask(0o077);
const platform = process.platform + '-' + process.arch;
const records = (file) =>
  JSON.parse(readFileSync(new URL('../docs/acceptance/' + file, import.meta.url), 'utf8'));
const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-versions-')));
const root = join(base, 'state'),
  source = join(base, 'fixture'),
  revoked = join(base, 'revoked');
const checks = [];
const hash = (b) => createHash('sha256').update(b).digest('hex');
const { builds } = records('web-candidate.json');
const from = hash(readFileSync(process.argv[3]));
const chain = Object.keys(builds)
  .filter((name) => /^R[1-9]\d*$/.test(name))
  .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
const n = chain.findIndex((name) => builds[name]?.[platform]?.archiveSha256 === from);
assert(n >= 0 && n < chain.length - 1, 'Unknown predecessor');
const previous = chain[n],
  candidate = chain[n + 1];
assert.equal(Number(candidate.slice(1)), Number(previous.slice(1)) + 1, 'Missing adjacent candidate');
const pins = [
  records('N162-close/packages.json')[platform],
  builds[previous][platform],
  builds[candidate][platform],
];
async function loadKit(n) {
  const bytes = readFileSync(process.argv[n + 2]);
  assert.equal(hash(bytes), pins[n].archiveSha256, 'Unexpected archive or platform');
  const archive = join(base, n + (process.platform === 'win32' ? '.zip' : '.tar.gz'));
  writeFileSync(archive, bytes, { flag: 'wx' });
  const dir = join(base, 'kit' + n);
  mkdirSync(dir);
  execFileSync(
    process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar',
    ['-xf', archive, '-C', dir],
    { windowsHide: true, timeout: 45000 },
  );
  const pkgs = join(dir, 'lib', 'node_modules', '@omnioperator');
  if (pins[n].manifestSha256)
    assert.equal(hash(readFileSync(join(dir, 'manifest.json'))), pins[n].manifestSha256);
  const lib = (name) => import(pathToFileURL(join(pkgs, name, 'dist', 'index.js')).href);
  const assets = join(pkgs, 'omnicode', 'dist', 'web');
  if (n) assert.equal(JSON.parse(readFileSync(join(assets, 'manifest.json'))).build, pins[n].web);
  const { startDaemon } = await lib('product-daemon');
  const { connect } = await lib('product-sdk');
  const startWeb = n && (await lib('web-gateway')).startWeb;
  return {
    startDaemon,
    connect,
    startWeb,
    assets,
    generation: [previous, candidate][n - 1],
    scopedTitles: n > 0 && Number([previous, candidate][n - 1].slice(1)) >= 10,
  };
}

let daemon, browser, client;
const gateways = new Set();
async function boot(kit) {
  daemon = await kit.startDaemon(root);
  client = await kit.connect({ root, start: false });
}
async function stop() {
  client?.close();
  await daemon?.close();
  client = daemon = undefined;
}
const project = () => client.projects.open({ path: source });
const file = () => join(root, 'registry.sqlite');
const version = (path) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare('PRAGMA user_version').get().user_version;
  } finally {
    db.close();
  }
};
function cold(name) {
  assert(!daemon);
  const copy = join(base, name);
  renameSync(root, copy);
  cpSync(copy, root, { recursive: true });
  return copy;
}
async function serve(kit) {
  let code;
  const web = await kit.startWeb({
    root,
    assets: kit.assets,
    notice: (c) => {
      code = c;
    },
  });
  gateways.add(web);
  const scope = await web.register(source);
  await assert.rejects(web.register(revoked), /DENIED/);
  return {
    web,
    scope,
    scopedTitles: kit.scopedTitles,
    generation: kit.generation,
    allow(digits) {
      assert(code === digits && /^\d{6}$/.test(digits));
      web.allow(code, 'chat', [scope.id]);
    },
  };
}
async function pair(tab, site, sessionId) {
  await tab.goto(site.web.origin);
  const digits = tab.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
  await digits.waitFor();
  assert.equal(await tab.locator('.rail').count(), 0);
  site.allow(await digits.textContent());
  // N162 has no trust-bound title record. Never restore a retired label
  // just to reopen the session and recover its independently scoped draft.
  const label = site.scopedTitles ? '… ' + sessionId.slice(0, 8) : 'First conversation';
  await tab.locator('.rail').getByText(label, { exact: true }).click();
  if (site.scopedTitles) {
    assert.equal((await tab.locator('body').textContent()).includes('First conversation'), false);
    checks.push('legacy-title-hidden-by-' + site.generation);
  }
  await tab.locator('.composer button:enabled').filter({ hasText: '保存草稿' }).waitFor();
}
const draft = 'Synthetic saved draft';
async function restoreDraft(tab, site, id) {
  await pair(tab, site, id);
  await tab.waitForFunction(
    (expected) => document.querySelector('.composer textarea')?.value === expected,
    draft,
  );
}
async function checkedRefusal(kit, reason) {
  const before = hash(readFileSync(file()));
  await assert.rejects(async () => {
    const unexpected = await kit.startDaemon(root);
    await unexpected.close();
  }, reason);
  assert.equal(hash(readFileSync(file())), before, 'A rejected registry changed');
}
try {
  const old = await loadKit(0),
    prior = await loadKit(1),
    current = await loadKit(2);
  checks.push('three-pinned-packages');
  mkdirSync(source);
  mkdirSync(revoked);
  const marker = join(source, 'probe.txt');
  writeFileSync(marker, 'unchanged');
  await boot(old);
  const original = await project();
  await original.trust(true);
  const first = await original.conversations.create({ title: 'First conversation' });
  const denied = await client.projects.open({ path: revoked });
  await denied.trust(true);
  await (await client.projects.open({ path: revoked })).trust(false);
  await stop();
  const data = join('projects', original.id, 'product.sqlite');
  assert.equal(version(file()), 1);
  assert.equal(version(join(root, data)), 1);
  const six = cold('backup-six');
  checks.push('N162-fresh-cold-copy');

  await boot(prior);
  // Configure the disclosure gate without a credential. Stop at the gate and
  // reject the request. No external model or sandbox process is started.
  await client.call('model.set', {
    project: original.id,
    key: 'fixture-settings',
    provider: 'go',
    model: 'deepseek-v4.1-flash',
    endpoint: 'https://opencode.ai/inference/go/openai/v1',
    revision: 0,
    tokens: 50000,
    cost: 100000,
    rate: 1,
  });
  const owner = await project();
  const thread = await owner.conversations.open(first.id);
  async function ask(session, key) {
    const job = await session.submit({ mode: 'ask', text: 'Synthetic disclosure check', requestKey: key });
    const result = await job.result(AbortSignal.timeout(7000));
    assert.equal(result.state, 'approval');
    const [a] = await owner.approvals();
    assert.equal(a.run, result.id);
    return a;
  }
  const decided = await ask(thread, 'rejected-before-upgrade');
  await owner.decide(decided.id, decided.revision, 'reject');
  browser = await chromium.launch({
    headless: true,
    ...(process.env.OMNI_WEB_EXECUTABLE ? { executablePath: process.env.OMNI_WEB_EXECUTABLE } : {}),
  });
  const tab = await browser.newPage({ locale: 'zh-CN', serviceWorkers: 'block' });
  tab.setDefaultTimeout(10000);
  let previousRead;
  const allowed = new Set();
  await tab.route('**/*', (r) => (allowed.has(new URL(r.request().url()).origin) ? r.continue() : r.abort()));
  const initial = await serve(prior);
  allowed.add(initial.web.origin);
  tab.on('request', (r) => {
    if (
      r.method() === 'POST' &&
      r.url() === initial.web.origin + '/workbench/v1' &&
      r.postDataJSON().body.action === 'snapshot'
    )
      previousRead = { body: r.postData(), proof: r.headers()['x-omni-proof'] };
  });
  await pair(tab, initial, first.id);
  assert(previousRead?.body && previousRead.proof);
  await tab.locator('.composer textarea').fill(draft);
  const saved = tab.waitForResponse(
    (r) => r.request().method() === 'POST' && r.request().postDataJSON().body.action === 'save',
  );
  await tab.getByRole('button', { name: '保存草稿', exact: true }).click();
  assert.equal((await (await saved).json()).ok, true);
  await stop();
  const five = cold('backup-five');
  checks.push(previous + '-authorized-draft+revoked-project');

  // Leave the old gateway and tab up through the change of product host.
  await boot(current);
  await tab.getByText('连接已锁定', { exact: true }).waitFor();
  assert.equal(await tab.locator('.rail,.composer').count(), 0);
  await initial.web.close();
  gateways.delete(initial.web);
  await assert.rejects(prior.startDaemon(root), /CONFLICT/);
  const next = await serve(current);
  allowed.add(next.web.origin);
  assert.notEqual(initial.web.instance, next.web.instance);
  const received = await fetch(next.web.origin + '/workbench/v1', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: next.web.origin,
      'X-Omni-Proof': previousRead.proof,
    },
    body: previousRead.body,
    redirect: 'error',
  });
  const refused = await received.json();
  assert.deepEqual([received.status, refused.error, refused.accepted], [409, 'VERSION', 'no']);
  assert.equal(next.web.list().length, 0);
  await restoreDraft(tab, next, first.id);
  checks.push('old-gateway-locked+stale-read-rejected+fresh-pair', previous + '-writer-conflict');
  const p = await project();
  assert.equal(p.id, original.id);
  assert.equal((await p.conversations.list())[0].id, first.id);
  const fromSix = await old.connect({ root, start: false });
  try {
    const legacy = await fromSix.projects.open({ path: source });
    const [archived] = await legacy.conversations.list();
    assert.equal(archived.id, first.id);
    assert.equal(archived.title, 'First conversation');
    await p.conversations.create({ title: candidate + ' conversation' });
    assert.equal((await legacy.conversations.list()).length, 2);
    await tab
      .locator('.rail')
      .getByText(candidate + ' conversation', { exact: true })
      .waitFor();
    assert.equal((await legacy.approvals()).length, 0);
    await assert.rejects(legacy.decide(decided.id, decided.revision, 'reject'), /CONFLICT/);
    assert.equal((await p.run(decided.run).status()).state, 'cancelled');
    // Both clients target exactly the same revision. One must lose the race.
    const attempt = await (await legacy.conversations.open(first.id)).submit({
      mode: 'ask',
      text: 'Synthetic client race',
      requestKey: 'overlap',
    });
    assert.equal((await attempt.result(AbortSignal.timeout(7000))).state, 'approval');
    const [pending] = await p.approvals();
    assert.equal(pending.id, attempt.id);
    const results = await Promise.allSettled(
      [legacy, p].map((side) => side.decide(pending.id, pending.revision, 'reject')),
    );
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(results.find((r) => r.status === 'rejected')?.reason?.message, 'CONFLICT');
    assert.equal((await attempt.status()).state, 'cancelled');
    const usage = await client.call('usage.get', { project: p.id });
    assert.deepEqual([usage.requests, usage.tokens, usage.reserved, usage.unknown], [0, 0, 0, 0]);
    checks.push('prior-decision-final+dual-SDK-single-winner+zero-requests');
  } finally {
    fromSix.close();
  }
  checks.push('N162-SDK+' + candidate + '-web+' + candidate + '-host');
  await tab.goto('about:blank');
  await next.web.close();
  gateways.delete(next.web);
  await stop();
  assert.equal(version(file()), 1);
  assert.equal(version(join(root, data)), 1);
  cold('backup-sixth-web');
  checks.push('registry-and-project-stay-v1');

  // Each fault is confined to an expendable, stopped profile, never the backup.
  const future = new DatabaseSync(file());
  try {
    future.exec('PRAGMA user_version=100');
  } finally {
    future.close();
  }
  for (const kit of [old, prior, current]) await checkedRefusal(kit, /VERSION/);
  checks.push('three-refusals-unknown-version+unchanged-bytes');
  renameSync(root, join(base, 'future'));
  cpSync(five, root, { recursive: true });
  const broken = new DatabaseSync(file());
  try {
    assert.equal(
      broken.prepare("DELETE FROM records WHERE kind='system' AND id='identity'").run().changes,
      1,
    );
  } finally {
    broken.close();
  }
  await checkedRefusal(current, /DENIED/);
  checks.push('missing-registry-identity-rejected');
  renameSync(root, join(base, 'broken'));
  cpSync(five, root, { recursive: true });
  await boot(prior);
  const rollback = await serve(prior);
  allowed.add(rollback.web.origin);
  await restoreDraft(tab, rollback, first.id);
  assert.equal((await (await project()).approvals()).length, 0);
  await assert.rejects((await project()).decide(decided.id, decided.revision, 'reject'), /CONFLICT/);
  assert.equal((await (await project()).conversations.list()).length, 1);
  await tab.close();
  await rollback.web.close();
  gateways.delete(rollback.web);
  await stop();
  renameSync(root, join(base, 'rolled-back'));
  cpSync(six, root, { recursive: true });
  await boot(old);
  assert.equal((await (await project()).conversations.list())[0].id, first.id);
  assert.equal((await client.projects.open({ path: revoked })).info.trusted, false);
  assert.equal(readFileSync(marker, 'utf8'), 'unchanged');
  await stop();
  checks.push(previous + '-re-paired-page+matching-cold-copy', 'N162-cold-rollback+workspace-intact');
  console.log(
    JSON.stringify({
      platform,
      browser: browser.version(),
      archives: pins.map((p) => p.archiveSha256),
      checks,
      externalModel: false,
    }),
  );
} finally {
  await browser?.close();
  for (const web of gateways) await web.close();
  await stop();
  rmSync(base, { force: true, recursive: true, maxRetries: 4, retryDelay: 100 });
}

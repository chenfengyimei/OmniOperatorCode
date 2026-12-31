// Real CLI processes in an isolated profile. No OS picker, user daemon or external model.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { trialBuild } from './web-trial-build.mjs';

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
const args = process.argv.slice(2);
const scope = args[0] === '--scope';
if (scope) args.shift();
const revoke = args[0] === '--revoke';
if (revoke) args.shift();
const browserCheck = revoke && args[0] === '--browser';
if (browserCheck) args.shift();
const observe = revoke && args[0] === '--observe';
if (observe) args.shift();
assert(args.length <= 1 && !args[0]?.startsWith('--') && (!observe || args.length === 1));
const kit = args[0] && realpathSync(args[0]);
const node = kit ? join(kit, 'bin', process.platform === 'win32' ? 'node.exe' : 'node') : process.execPath;
const base = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (name) =>
  import(kit ? pathToFileURL(join(base, name, 'dist/index.js')).href : '@omnioperator/' + name);
const { startDaemon } = await pkg('product-daemon'),
  { connect } = await pkg('product-sdk');
const cli = join(base, kit ? 'omnicode' : 'cli', 'dist/index.js');
const { manifest, archived } = trialBuild(join(base, kit ? 'omnicode' : 'cli', 'dist/web'), kit);
// This fixture exercises the manual approver, including older kits which
// predate the explicit switch. Never ask the default launcher to open a UI.
const manual = !kit || existsSync(join(base, 'web-gateway/dist/desktop.js')) ? ['--no-open'] : [];
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oc-start-')));
const root = join(dir, 'state'),
  source = join(dir, 'one', '项目 test'),
  other = join(dir, 'two', '项目 test'),
  entry = join(root, 'web.json');
const children = new Set();
function run(...args) {
  const child = spawn(node, [cli, 'web', ...manual, ...args], {
    cwd: dir,
    env: { ...process.env, OMNICODE_HOME: root },
    windowsHide: true,
    stdio: 'pipe',
  });
  children.add(child);
  const closed = once(child, 'close').then(([code]) => {
    children.delete(child);
    return code;
  });
  let log = '',
    error = '';
  child.stdout.setEncoding('utf8').on('data', (part) => {
    log += part;
  });
  child.stderr.setEncoding('utf8').on('data', (part) => {
    error += part;
  });
  child.stdin.on('error', (e) => {
    if (!['EPIPE', 'ECONNRESET'].includes(e.code)) throw e;
  });
  return {
    child,
    closed,
    get log() {
      return log;
    },
    get error() {
      return error;
    },
    async command(input, match) {
      const offset = log.length;
      child.stdin.write(input + '\n');
      await until(() => match.test(log.slice(offset)), String(match));
      return log.slice(offset);
    },
  };
}
async function until(ok, what) {
  const end = Date.now() + 12000;
  while (!ok()) {
    if (Date.now() > end) throw Error('Timeout: ' + what);
    await delay(30);
  }
}
async function control(action) {
  const c = run(action);
  await until(() => !children.has(c.child), action);
  assert.equal(await c.closed, 0, c.error);
  return c.log.trim();
}
async function pretend(origin) {
  const meta = await (await fetch(origin + '/info')).json();
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const connection = randomUUID();
  async function send(body, status = 200, extra = {}) {
    const raw = JSON.stringify({
      version: '1.3.0',
      connection,
      instance: meta.instance,
      request: randomUUID(),
      build: meta.build,
      activity: true,
      body,
      ...extra,
    });
    const proof = sign('sha256', Buffer.from(origin + '\nPOST\n/workbench/v1\n' + raw), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    });
    const r = await fetch(origin + '/workbench/v1', {
      method: 'POST',
      headers: {
        origin,
        'content-type': 'application/json',
        ...(body.action === 'pair' ? {} : { 'x-omni-proof': proof.toString('hex') }),
      },
      body: raw,
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(r.status, status, body.action);
    return r.json();
  }
  const pair = {
    action: 'pair',
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).subarray(-65).toString('hex'),
  };
  assert.equal((await send(pair, 409, { build: '0'.repeat(64) })).error, 'VERSION');
  const { code } = (await send(pair)).result;
  return { send, code, meta, connection };
}

async function checkRevocation(terminal, origin, project, peer) {
  const results = [];
  async function pages() {
    const output = await terminal.command('pages', /^\[.*\]\r?$/m);
    return JSON.parse(output.split(/\r?\n/).find((line) => line.startsWith('[')));
  }
  async function attempt(name, text, page, expected) {
    const present = (await pages()).some((row) => row.id === page.connection);
    assert.equal(present, name !== 'repeat', name + ' initial grant');
    const output = await terminal.command(text, /已撤销页面|操作无效|未撤销/);
    const rows = await pages();
    const reported = output.includes('已撤销页面');
    const removed = present && !rows.some((row) => row.id === page.connection);
    if (!present) assert(!rows.some((row) => row.id === page.connection));
    assert(
      rows.some((row) => row.id === peer.connection && row.claimed),
      'peer grant lost',
    );
    assert((await peer.send({ action: 'projects' })).ok);
    results.push({ name, reported, removed });
    if (!observe) {
      assert.equal(reported, expected, name + ' terminal result');
      if (!expected) assert(output.includes('未撤销') && output.includes('pages'), name + ' guidance');
      assert.equal(removed, expected, name + ' grant');
    }
    return removed;
  }
  const live = await pretend(origin);
  await terminal.command('allow ' + live.code + ' read ' + project, /授权完成/);
  assert((await live.send({ action: 'claim' })).result.waiting === false);
  const refs = await pages();
  assert(refs.length === 2 && refs.some((r) => r.id === live.connection && r.claimed));
  for (const [name, arg] of [
    ['missing', ''],
    ['challenge', live.code],
    ['partial', live.connection.slice(0, 12)],
    ['unknown', randomUUID()],
  ]) {
    await attempt(name, 'revoke ' + arg, live, false);
    assert((await live.send({ action: 'projects' })).ok);
  }
  await attempt('claimed', 'revoke ' + live.connection, live, true);
  await live.send({ action: 'projects' }, 401);
  await attempt('repeat', 'revoke ' + live.connection, live, false);
  for (const name of ['pending', 'approved', 'extra']) {
    const target = await pretend(origin);
    if (name !== 'pending') await terminal.command('allow ' + target.code + ' chat ' + project, /授权完成/);
    if (name === 'extra') {
      const removed = await attempt(
        name,
        'revoke ' + target.connection + ' ' + peer.connection,
        target,
        false,
      );
      if (removed) {
        await target.send({ action: 'claim' }, 401);
        continue;
      }
      assert((await target.send({ action: 'claim' })).result.mode === 'chat');
    }
    await attempt(name === 'extra' ? 'exact' : name, 'revoke ' + target.connection, target, true);
    await target.send({ action: name === 'extra' ? 'projects' : 'claim' }, 401);
  }
  const browser = browserCheck
    ? await checkBrowserRevocation(terminal, origin, project, pages, attempt)
    : undefined;
  const remaining = await pages();
  assert(remaining.length === 1 && remaining[0].id === peer.connection);
  return { observe, results, peerRetained: true, browser };
}

// Correlate the signed browser requests with the gateway listing. A six-digit
// challenge is only for pairing and must never acknowledge revocation.
async function checkBrowserRevocation(terminal, origin, project, pages, attempt) {
  const { chromium, firefox, webkit } = await import('playwright-core');
  const engine = process.env.OMNI_WEB_BROWSER ?? 'chromium';
  const browser = await { chromium, firefox, webkit }[engine].launch({
    headless: true,
    executablePath: process.env.OMNI_WEB_EXECUTABLE || undefined,
  });
  const errors = [];
  let dropped = 0;
  async function openProjectSettings(page) {
    await page.getByRole('button', { name: '打开设置', exact: true }).press('Enter');
    await page.getByRole('button', { name: '当前项目', exact: true }).press('Enter');
  }
  async function open(width) {
    const connections = new Set();
    const page = await browser.newPage({
      locale: 'zh-CN',
      viewport: { width, height: width === 320 ? 480 : 850 },
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(9000);
    page.on('pageerror', () => errors.push('page'));
    await page.context().route('**/*', (route) => {
      const request = route.request();
      if (new URL(request.url()).origin !== origin) {
        errors.push('foreign origin');
        return route.abort();
      }
      if (request.method() === 'POST') {
        const { body, connection } = request.postDataJSON();
        connections.add(connection);
        if ('key' in body) {
          errors.push('write');
          return route.abort();
        }
        if (width === 320 && body.action === 'lock') {
          dropped++;
          return route.abort('connectionreset');
        }
      }
      return route.continue();
    });
    await page.goto(origin);
    const digits = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await digits.waitFor();
    const code = await digits.textContent();
    const row = (await pages()).find((p) => p.code === code);
    assert(row && !row.claimed && row.mode === 'pending');
    await terminal.command('allow ' + code + ' read ' + project, /授权完成/);
    const button = (name) => page.getByRole('button', { name, exact: true });
    if (width === 320) await button('Menu').press('Enter');
    if (archived) await button('环境与用量').press('Enter');
    else await openProjectSettings(page);
    const detail = page.locator('.connection-summary[data-scope=read]');
    await detail.waitFor();
    assert.equal(connections.size, 1);
    const [connection] = connections;
    assert(!(await detail.textContent()).includes(connection));
    assert(connection === row.id && (await pages()).some((r) => r.id === connection && r.claimed));
    return { page, code, connection, detail };
  }
  try {
    const active = await open(1420);
    const leaving = await open(320);
    await leaving.page.goto(origin + '/info');
    await until(() => dropped === 1, 'lost page lock');
    await leaving.page.close();
    await attempt('lost-lock-code', 'revoke ' + leaving.code, leaving, false);
    await attempt('lost-lock-id', 'revoke ' + leaving.connection, leaving, true);
    await active.page.bringToFront();
    await attempt('active-code', 'revoke ' + active.code, active, false);
    // The page toolbar is inert while the current settings dialog is open.
    if (!archived) {
      await active.page.getByRole('button', { name: '关闭设置', exact: true }).press('Enter');
      await active.detail.waitFor({ state: 'hidden' });
    }
    const [snapshot] = await Promise.all([
      active.page.waitForResponse((r) => {
        if (r.request().method() !== 'POST') return false;
        const packet = r.request().postDataJSON();
        return packet.connection === active.connection && packet.body.action === 'snapshot';
      }),
      active.page.getByRole('button', { name: 'Refresh', exact: true }).press('Enter'),
    ]);
    assert.equal((await snapshot.json()).ok, true);
    if (!archived) await openProjectSettings(active.page);
    await active.detail.waitFor();
    await attempt('active-id', 'revoke ' + active.connection, active, true);
    await active.page.getByRole('heading', { name: '连接已锁定', exact: true }).waitFor();
    assert.equal(await active.page.locator('.rail, main, dialog[open]').count(), 0);
    await active.page.setViewportSize({ width: 320, height: 480 });
    const guidance = [];
    for (const en of [false, true]) {
      if (en) await active.page.getByRole('button', { name: 'EN', exact: true }).click();
      const box = active.page.locator('.pairbox');
      await box.getByRole('button', { name: en ? 'Pair again' : '重新配对' }).waitFor();
      const hint = await box.textContent();
      assert(!hint.includes(active.connection) && !hint.includes(active.code));
      assert(await active.page.locator('.pair').evaluate((el) => el.scrollWidth <= el.clientWidth));
      const specific = hint.includes(en ? 'full id' : '完整 id') && hint.includes(en ? 'six-digit' : '六位');
      if (!observe) assert(specific, 'explain the difference between a page id and a challenge');
      guidance.push(specific);
    }
    assert.equal(dropped, 1);
    assert.deepEqual(errors, []);
    return {
      engine,
      version: browser.version(),
      dropped,
      matched: 2,
      refreshed: true,
      guidance,
      locked: true,
      writes: 0,
    };
  } finally {
    await browser.close();
  }
}
let client, daemon, decoy;
try {
  mkdirSync(source, { recursive: true });
  mkdirSync(other, { recursive: true });
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const original = (await client.call('daemon.status', {})).id;
  const p = await client.projects.open({ path: source });
  await p.trust(true);
  const race = [run('--project', source), run('--project', source)];
  await until(
    () => race.some((c) => !children.has(c.child)) && race.some((c) => c.log.includes('Web · http')),
    'two concurrent launches',
  );
  const winner = race.find((c) => children.has(c.child)),
    loser = race.find((c) => c !== winner);
  assert(winner && loser);
  assert.notEqual(await loser.closed, 0);
  assert.match(loser.error, /CONFLICT/);
  assert(!loser.log.includes('127.0.0.1'));
  const { origin, instance } = JSON.parse(readFileSync(entry));
  assert.equal(await control('status'), origin);
  const first = await pretend(origin);
  await winner.command('allow ' + first.code + ' read', /授权完成/);
  const page = (await first.send({ action: 'claim' })).result;
  assert.equal(page.projects.length, 1);
  const { id: project, trust } = page.projects[0];
  assert.equal(project, p.id);
  const { generation } = (await first.send({ action: 'open' }, 200, { project, trust })).result;
  const hint = await first.send({ action: 'chooseProject' }, 200, { project, trust, generation });
  assert.deepEqual(hint.result, { notified: true });
  await until(() => winner.log.includes('网页申请添加项目'), 'launcher hint');
  await winner.command('pick', /选择器不可用/);
  await winner.command('trust-picked 123456', /操作无效/);
  await winner.command('trust ' + other, /项目 [a-f0-9-]{36}/);
  const second = await pretend(origin);
  await winner.command('allow ' + second.code + ' read', /操作无效/);
  assert.deepEqual((await first.send({ action: 'projects' })).result.projects, page.projects);
  await winner.command('remove ' + project, /已移除入口/);
  await first.send({ action: 'projects' }, 401);
  await winner.command('allow ' + second.code + ' read', /授权完成/);
  const remaining = (await second.send({ action: 'claim' })).result.projects;
  assert.equal(remaining.length, 1);
  assert.notEqual(remaining[0].id, project);
  assert.equal((await client.call('projects.status', { project })).trusted, true);
  if (scope) {
    const peer = { project: remaining[0].id, trust: remaining[0].trust };
    peer.generation = (await second.send({ action: 'open' }, 200, peer)).result.generation;
    await winner.command('use ' + source, /项目 [a-f0-9-]{36}/);
    const third = await pretend(origin);
    await winner.command('allow ' + third.code + ' read ' + project, /授权完成/);
    assert.deepEqual((await third.send({ action: 'claim' })).result.projects, page.projects);
    const active = { project, trust };
    active.generation = (await third.send({ action: 'open' }, 200, active)).result.generation;
    const pending = await pretend(origin);
    await winner.command('allow ' + pending.code + ' read ' + project, /授权完成/);
    renameSync(source, join(dir, 'retained'));
    mkdirSync(source);
    const denied = await third.send({ action: 'usage' }, 401, active);
    assert.equal(denied.error, 'LOCKED');
    assert(!('result' in denied));
    await pending.send({ action: 'claim' }, 401);
    await until(() => winner.log.includes('项目入口已失效 ' + project), 'invalidation notice');
    const list = await winner.command('projects', new RegExp(peer.project));
    assert(!list.includes(project));
    renameSync(source, join(dir, 'replacement'));
    renameSync(join(dir, 'retained'), source);
    await third.send({ action: 'usage' }, 401, active);
    assert((await second.send({ action: 'usage' }, 200, peer)).ok);
    const fourth = await pretend(origin);
    await winner.command('allow ' + fourth.code + ' read ' + project, /操作无效/);
    await winner.command('use ' + source, /项目 [a-f0-9-]{36}/);
    await winner.command('allow ' + fourth.code + ' read ' + project, /授权完成/);
    assert.deepEqual((await fourth.send({ action: 'claim' })).result.projects, page.projects);
    active.generation = (await fourth.send({ action: 'open' }, 200, { project, trust })).result.generation;
    renameSync(source, join(dir, 'retained'));
    mkdirSync(source);
    const invalid = await winner.command('use ' + source, /未加入项目/);
    assert(invalid.includes('项目入口已失效 ' + project));
    renameSync(source, join(dir, 'replacement2'));
    renameSync(join(dir, 'retained'), source);
    await fourth.send({ action: 'usage' }, 401, active);
    assert((await second.send({ action: 'usage' }, 200, peer)).ok);
  }
  const revocation = revoke ? await checkRevocation(winner, origin, remaining[0].id, second) : undefined;
  const conversation = await p.conversations.create({ title: 'Preserve after gateway loss' });
  // Simulate only this fixture's launcher loss. Its daemon and open project survive.
  winner.child.kill('SIGKILL');
  await winner.closed;
  assert(existsSync(entry));
  let hits = 0;
  decoy = createServer((_req, res) => {
    hits++;
    res.end(JSON.stringify({ instance }));
  });
  decoy.listen(Number(new URL(origin).port), '127.0.0.1');
  await once(decoy, 'listening');
  writeFileSync(entry, JSON.stringify({ origin, instance, pid: process.pid }));
  assert.equal(await control('status'), 'Web · stale');
  assert.equal(await control('stop'), 'Web · stale');
  assert.equal(hits, 0);
  const next = run('start', '--project', source);
  // A wrapper may close the pipe before registration finishes. A gateway
  // launched with no controlling terminal still responds to status and stop.
  if (!archived) next.child.stdin.end();
  await until(() => next.log.includes('Web · http'), 'start after stale entry');
  const updated = JSON.parse(readFileSync(entry));
  assert.notEqual(updated.origin, origin);
  assert.notEqual(updated.instance, instance);
  assert.equal(await control('status'), updated.origin);
  const current = await pretend(updated.origin);
  assert.equal(current.meta.build, manifest.build);
  assert.equal((await current.send({ action: 'claim' }, 409, { instance })).error, 'VERSION');
  assert.equal(await control('stop'), 'Web · stopped');
  assert.equal(await next.closed, 0, next.error);
  assert.equal(hits, 0);
  assert.equal((await client.call('daemon.status', {})).id, original);
  assert((await p.conversations.list()).some((c) => c.id === conversation.id));
  assert.equal(await control('status'), 'Web · stopped');
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      build: current.meta.build,
      packaged: !!kit,
      writers: 1,
      decoyRequests: hits,
      revocation,
      checks: [
        'concurrent CLI',
        'stale build',
        'terminal fallback',
        'signed hint',
        'separate consent',
        'forget page',
        ...(scope
          ? ['root replacement', 'unclaimed grant', 'launcher list and explicit re-registration', 'idle page']
          : []),
        'occupied port',
        'stale instance',
        'daemon and conversation retained',
      ],
      externalModel: false,
    }),
  );
} finally {
  for (const child of children) child.kill('SIGKILL');
  await Promise.all(
    [...children].filter((c) => c.exitCode === null && c.signalCode === null).map((c) => once(c, 'close')),
  );
  decoy?.close();
  client?.close();
  await daemon?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

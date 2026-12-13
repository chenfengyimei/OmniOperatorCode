// Shipped in the kit as verify.mjs, with no dependency on a checkout or package manager.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const base = fileURLToPath(new URL('.', import.meta.url));
const manifestData = readFileSync(join(base, 'manifest.json'));
const manifest = JSON.parse(manifestData);
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'omni-offline-')));
const root = join(tmp, 'state'),
  path = join(tmp, '中文项目 offline');
mkdirSync(path);
delete process.env.OPENCODE_GO_API_KEY;
delete process.env.NODE_OPTIONS;
delete process.env.NODE_PATH;
const result = {
  platform: process.platform + '-' + process.arch,
  node: process.versions.node,
  schema: 1,
  os: release(),
  manifest: createHash('sha256').update(manifestData).digest('hex'),
  started: new Date().toISOString(),
  ...(process.platform === 'win32'
    ? {
        wslLauncherPresent: existsSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wsl.exe')),
        wsl2: 'not-run',
      }
    : {}),
  checks: [],
  externalModel: 'not-run',
  isolation: 'not-run',
  remoteGit: 'not-run',
};
let step = 'manifest',
  installationStep = 'install';
function mark(name, next) {
  result.checks.push(name);
  step = next;
}
let daemon, client;
let calls = 0;
const mock = createServer((req, res) => {
  req.resume();
  assert.equal(req.url, '/v1/chat/completions');
  assert(!req.headers.authorization);
  calls++;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const chunk of [
    { choices: [{ index: 0, delta: { content: 'local verification' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } },
  ])
    res.write('data: ' + JSON.stringify(chunk) + '\n\n');
  res.end('data: [DONE]\n\n');
});
try {
  assert.equal(result.platform, manifest.platform);
  assert.equal(result.node, manifest.node);
  for (const [name, sha] of Object.entries(manifest.files)) {
    assert(
      name.split('/').every((p) => p && p !== '.' && p !== '..' && !p.includes('\\') && !p.includes(':')),
    );
    const path = join(base, name);
    assert(lstatSync(path).isFile());
    assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), sha, name);
  }
  result.files = Object.keys(manifest.files).length;
  mark('manifest', 'install');
  const execute = promisify(execFile);
  const program = join(tmp, 'Omni 安装');
  const options = {
    cwd: tmp,
    env: { ...process.env, OMNICODE_HOME: root },
    timeout: 30000,
    windowsHide: true,
  };
  const manage = async (action) =>
    JSON.parse(
      (await execute(process.execPath, [join(base, 'manage.mjs'), action, program], options)).stdout,
    );
  assert.equal((await manage('install')).current, result.manifest);
  installationStep = 'upgrade';
  assert.equal((await manage('upgrade')).unchanged, true);
  installationStep = 'launch';
  const installed = await execute(
    join(program, 'bin', process.platform === 'win32' ? 'node.exe' : 'node'),
    [join(program, 'bin', 'start.mjs'), 'version'],
    options,
  );
  assert.equal(installed.stdout.trim(), manifest.version);
  mark('install', 'daemon-ipc');
  const service = await import('./lib/node_modules/@omnioperator/product-daemon/dist/index.js');
  const sdk = await import('./lib/node_modules/@omnioperator/product-sdk/dist/index.js');
  daemon = await service.startDaemon(root);
  await assert.rejects(service.startDaemon(root), /CONFLICT/);
  const pointer = join(program, 'installation.json');
  const previous = readFileSync(pointer);
  await assert.rejects(manage('upgrade'), (e) => e.code === 1 && e.stderr.includes('Stop the daemon'));
  assert.deepEqual(readFileSync(pointer), previous);
  client = await sdk.connect({ root, start: false });
  const p = await client.projects.open({ path });
  const project = p.id;
  await p.trust(true);
  mark('daemon-ipc', 'cli');
  const cli = join(base, 'lib', 'node_modules', '@omnioperator', 'omnicode', 'dist', 'index.js');
  const response = await promisify(execFile)(process.execPath, [cli, 'project', 'status', '--json'], {
    env: { ...process.env, OMNICODE_HOME: root },
    cwd: path,
    timeout: 15000,
  });
  assert.equal(JSON.parse(response.stdout).id, p.id);
  mark('cli', 'workspace');
  writeFileSync(join(path, 'hello.ts'), 'export const answer = 42');
  const index = await client.call('workspace.scan', { project });
  assert.equal(index.files, 1);
  const [item] = await client.call('workspace.list', { project, after: 0 });
  const lookup = () => client.call('workspace.read', { project, file: item.file, digest: item.digest });
  assert.equal((await lookup()).text, 'export const answer = 42');
  writeFileSync(join(path, 'hello.ts'), 'export const answer = 31');
  await assert.rejects(lookup(), /CONFLICT/);
  const alias = join(tmp, 'link.ts');
  linkSync(join(path, 'hello.ts'), alias);
  await assert.rejects(() => client.call('workspace.scan', { project }), /DENIED/);
  unlinkSync(alias);
  mark('workspace', 'local-api');
  assert.equal((await client.call('api.status', {})).active, false);
  const local = await client.call('api.start', { project, ttl: 30 });
  const body = JSON.stringify({ jsonrpc: '2.0', id: 'verify', method: 'usage.get', params: { project } });
  for (const [value, code] of [
    ['invalid', 403],
    [local.token, 200],
  ]) {
    const reply = await fetch(local.url + '/rpc', {
      method: 'POST',
      body,
      headers: { Authorization: 'Bearer ' + value, 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(reply.status, code);
    await reply.arrayBuffer();
  }
  await client.call('api.stop', {});
  mark('local-api', 'model-via-loopback');
  await new Promise((ok) => mock.listen(0, '127.0.0.1', ok));
  await client.call('model.set', {
    project,
    key: 'model',
    revision: 0,
    provider: 'local',
    model: 'local',
    endpoint: 'http://127.0.0.1:' + mock.address().port + '/v1',
    tokens: 20000,
    cost: 50000,
    rate: 1000000,
  });
  const session = await p.conversations.create({ title: 'Offline smoke' });
  const input = { mode: 'ask', text: 'Synthetic input', requestKey: 'only' };
  const run = await session.submit(input);
  assert.equal((await run.result(AbortSignal.timeout(12000))).answer, 'local verification');
  assert.equal((await session.submit(input)).id, run.id);
  assert.equal(calls, 1);
  mark('model-via-loopback', 'two-restarts');
  const point = await p.checkpoint();
  await daemon.close();
  for (let i = 0; i < 2; i++) {
    daemon = await service.startDaemon(root);
    const resumed = await client.projects.open({ path });
    assert.equal(resumed.id, p.id);
    assert.equal((await resumed.inspect()).cursor, point.cursor);
    assert.equal((await resumed.run(run.id).status()).state, 'completed');
    await daemon.close();
  }
  assert.equal(calls, 1);
  assert((await manage('uninstall')).retired);
  assert(!existsSync(program));
  mark('two-restarts', 'cleanup');
  result.status = 'passed';
} catch (e) {
  result.status = 'failed';
  result.failedCheck = step;
  if (step === 'install') {
    result.installationStep = installationStep;
    // A child process exit code alone loses the OS error. Only allow the
    // installer's closed set of codes through, never paths or stderr.
    const installerCode =
      /^INSTALL_ERROR=(EACCES|EPERM|EBUSY|ENOSPC|ENOENT|ETIMEDOUT|ERR_ASSERTION)\r?$/m.exec(
        e.stderr ?? '',
      )?.[1];
    result.failureClass = e.killed
      ? 'timeout'
      : Number.isInteger(e.code)
        ? (installerCode ?? 'exit')
        : ['EACCES', 'EPERM', 'EBUSY', 'ENOSPC', 'ENOENT', 'ETIMEDOUT', 'ERR_ASSERTION'].includes(e.code)
          ? e.code
          : 'verification';
  }
  result.error = ['FAILED', 'CONFLICT', 'DENIED', 'UNAVAILABLE', 'VERSION', 'REVIEW', 'INVALID'].includes(
    e.message,
  )
    ? e.message
    : 'verification';
  process.exitCode = 1;
} finally {
  client?.close();
  try {
    await daemon?.close();
    mock.closeAllConnections();
    mock.close();
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    result.cleanup = 'passed';
  } catch {
    result.cleanup = 'failed';
    result.status = 'failed';
    result.failedCheck ??= 'cleanup';
    process.exitCode = 1;
  }
  result.finished = new Date().toISOString();
}
const data = JSON.stringify(result, null, 2) + '\n';
process.stdout.write(data);
if (process.argv.includes('--record')) {
  const target = join(base, 'acceptance.json');
  try {
    writeFileSync(target, data, { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const name = 'acceptance-' + Date.now() + '.json';
    writeFileSync(join(base, name), data, { flag: 'wx', mode: 0o600 });
    console.log('Stored new result in ' + name);
  }
}

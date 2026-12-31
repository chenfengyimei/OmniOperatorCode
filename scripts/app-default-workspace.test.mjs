import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { connect } from '@omnioperator/product-sdk';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { startupDirectory } from '../services/web/dist/default-workspace.js';
import {
  compilerFiles,
  nativeFilesMatch,
  nativeKind,
  nativeOwner,
  nativeRegistration,
} from '../services/web/dist/native-installation.js';
import { desktopEnvironment, stopDesktopDaemon } from './app-fixture.mjs';
import { verifyKit } from './product-integrity.mjs';
import { checkConsole } from './windows-console.mjs';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'omni-app-默认 ')));
const packaged = process.argv.includes('--packaged');
const superTest = process.argv.includes('--super');
const occupied = process.argv.includes('--occupied');
const digest = (data) => createHash('sha256').update(data).digest('hex');

// Exercise both source and packaged file inventories without running any
// fixture content. The native Windows launch below uses the real kit.
function inspectNativeCopy() {
  const path = join(base, 'sample');
  const compiler = join(path, 'compiler');
  mkdirSync(join(compiler, 'lib', 'zh-cn'), { recursive: true });
  mkdirSync(join(path, 'bin'));
  const node = join(path, 'bin', 'node.exe');
  writeFileSync(node, 'data');
  const runtime = { size: 4, digest: digest('data') };
  const manifest = { files: {}, inventory: { entries: {} } };
  for (const file of ['tsc.js', '_tsc.js', 'zh-cn/messages.json']) {
    const name = 'environment/compiler/lib/' + file;
    writeFileSync(join(compiler, 'lib', file), file);
    manifest.files[name] = digest(file);
    manifest.inventory.entries[name] = [Buffer.byteLength(file), false];
  }
  const files = compilerFiles(compiler, manifest);
  assert.deepEqual(compilerFiles(compiler), files);
  assert(nativeFilesMatch(path, runtime, files));
  writeFileSync(node, 'edit');
  assert(!nativeFilesMatch(path, runtime, files));
  writeFileSync(node, 'data');
  writeFileSync(join(compiler, 'lib/tsc.js'), '123456');
  assert(!nativeFilesMatch(path, runtime, files));
  const first = { path, kind: nativeKind, manifest: digest('old') };
  const original = nativeRegistration(first);
  const initial = nativeOwner(path, JSON.stringify(original));
  const next = nativeRegistration(
    { ...first, path: path + '.' + randomUUID(), manifest: digest('new') },
    initial,
  );
  assert.equal(next.automatic, original.automatic);
  assert.deepEqual(nativeOwner(path, JSON.stringify(next)), initial);
  for (const change of [
    { path: base },
    { automatic: digest('fake') },
    { initial: { ...first, path: base } },
    { kind: 'wsl2' },
  ])
    assert.throws(() => nativeOwner(path, JSON.stringify({ ...next, ...change })));
}
// Exercise native registration, scope rebinding and recovery without a
// WSL installation. Only the paired Linux metadata is synthetic. No
// executable in the synthetic fixture is ever invoked.
async function switchWindowsEngine(call, original, withScripts = false) {
  const { engineChange, windowsEngine } = await import('../services/web/dist/bootstrap.js');
  const { confirmPowerShell, chooseEngine, engineRegistration } = await import(
    '../services/web/dist/directory.js'
  );
  const signal = new AbortController().signal;
  assert.equal(await confirmPowerShell(signal, async () => ''), false);
  assert.equal(await confirmPowerShell(signal, async (_s, info) => (info.engine ? 'ok' : '')), true);
  const directory = join(base, withScripts ? 'wsl-script-metadata' : 'wsl-metadata');
  mkdirSync(directory);
  const path = realpathSync(directory);
  const fixture = JSON.stringify({ image: 'sha256:' + digest('image'), executableDigest: digest('guest') });
  const bridge = JSON.stringify({
    instance: 'omnicode-123456789012',
    boot: randomUUID(),
    machine: digest('machine'),
    packageDigest: digest('package'),
    launcher: digest('missing'),
    program: join(path, 'fake-wsl.exe'),
  });
  writeFileSync(join(path, 'fixture.json'), fixture);
  writeFileSync(join(path, 'bridge.json'), bridge);
  writeFileSync(join(path, 'bridge.key'), 's'.repeat(32));
  await assert.rejects(
    chooseEngine(signal, async () => path, 'wsl2'),
    /INVALID/,
  );
  const registration = JSON.stringify({ path, manifest: digest(fixture), bridge: digest(bridge) });
  async function confirmEntry(file) {
    const view = await call({ action: 'buildOptions' });
    const { items } = await call({ action: 'files', index: view.index, after: 0 });
    assert.equal(items[view.check]?.file, file);
    assert.deepEqual(view.files, [view.check]);
    assert.deepEqual(view.writable, [view.check]);
    const next = await call({ action: 'turnPreview', mode: 'build', text: '修改 ' + file });
    assert.equal(next.issue, 'none');
    assert.deepEqual(next.writable, [file]);
  }
  if (withScripts) {
    writeFileSync(join(workspace, 'start.sh'), 'echo 42', { flag: 'wx' });
    writeFileSync(join(workspace, 'start.ps1'), 'Write-Output 42', { flag: 'wx' });
    await call({ action: 'scan', key: randomUUID() });
    const before = await call({ action: 'buildDefaults' });
    assert.equal(before.state, 'prepare');
    await call({ action: 'prepareBuild', stamp: before.stamp, key: randomUUID() });
    await confirmEntry('start.ps1');
  }
  const stale = engineChange(root);
  engineChange(root)(() => registration, 'wsl2');
  assert.throws(() => stale(() => assert.fail('stale selection read')), /CONFLICT/);
  const receipt = join(root, 'build-transition.json');
  const proof = readFileSync(receipt);
  writeFileSync(receipt, '{}');
  assert.equal((await call({ action: 'buildDefaults' })).state, 'manual');
  writeFileSync(receipt, proof);
  const rebind = async (platform) => {
    const view = await call({ action: 'buildOptions' });
    assert.equal(view.platform, platform);
    assert(view.changed);
    const before = await call({ action: 'buildDefaults' });
    assert.equal(before.state, 'prepare');
    await call({ action: 'prepareBuild', stamp: before.stamp, key: randomUUID() });
    assert.equal((await call({ action: 'buildDefaults' })).state, 'ready');
  };
  await rebind('wsl2');
  if (withScripts) await confirmEntry('start.sh');
  const restore = windowsEngine(root, engineRegistration);
  assert.equal(restore.path, original.path);
  engineChange(root)(restore.read, 'windows');
  await rebind('windows');
  if (withScripts) {
    await confirmEntry('start.ps1');
    console.log(
      'Windows selected PowerShell, Bash, then PowerShell script checks using synthetic WSL2 metadata.',
    );
  }
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'build-engine.json'))), original);
  console.log(
    'Windows: rejected a fake WSL executable, rebound synthetic WSL metadata, restored the verified built-in kit',
  );
}

async function stopWindow() {
  const gateway = child;
  child = undefined;
  if (!gateway) return;
  if (gateway.exitCode === null && gateway.signalCode === null) {
    const stopped = once(gateway, 'exit');
    if (gateway.connected) gateway.disconnect();
    const timer = setTimeout(() => gateway.kill(), 6000);
    try {
      await stopped;
    } finally {
      clearTimeout(timer);
    }
  }
  assert.equal(gateway.exitCode, 0, 'gateway must exit cleanly');
}
async function installed(since) {
  const file = join(root, 'build-default.json');
  for (let n = 0; n < 600; n++) {
    if (existsSync(file)) {
      const row = JSON.parse(readFileSync(file, 'utf8'));
      if (row.at > since && !['checking', 'installing'].includes(row.state)) {
        assert.equal(row.state, 'ready');
        return row.at;
      }
    }
    await wait(50);
  }
  throw Error('Automatic Windows environment did not settle');
}
const root = join(base, 'profile');
const workspace = join(base, 'workspace');

// Use the actual registration and filesystem. Drop only the read reply
// between the SDK and the startup selector, never intercept a trust write.
async function interruptedSelection(client, project) {
  const previous = process.env.OMNICODE_HOME;
  process.env.OMNICODE_HOME = root;
  try {
    for (const [method, code, persistent, expectedReads] of [
      ['projects.status', 'UNAVAILABLE', false, 2],
      ['projects.list', 'UNAVAILABLE', false, 2],
      ['projects.status', 'UNAVAILABLE', true, 2],
      ['projects.status', 'REVIEW', true, 1],
      ['projects.status', 'BUDGET', true, 1],
      ['projects.status', 'INTERRUPTED', true, 1],
    ]) {
      let reads = 0;
      const selector = {
        async call(name, params) {
          const value = await client.call(name, params);
          if (name === method && (++reads === 1 || persistent)) throw Error(code);
          return value;
        },
        projects: { open: () => assert.fail('An interrupted lookup must never create another project') },
      };
      if (persistent) await assert.rejects(startupDirectory(selector, root), /UNAVAILABLE/);
      else assert.equal(await startupDirectory(selector, root), workspace);
      assert.equal(reads, expectedReads);
      assert(!existsSync(`${workspace} (2)`));
      assert.deepEqual(await client.call('projects.status', { project: project.id }), project);
    }
    const other = { id: randomUUID(), path: join(base, 'other') };
    const selector = {
      async call(name, params) {
        if (name === 'projects.list') return [...(await client.call(name, params)), other];
        assert.equal(name, 'projects.status');
        if (params.project === other.id) return { ...other, trusted: true };
        throw Error('REVIEW');
      },
      projects: { open: () => assert.fail('The trusted project is already registered') },
    };
    assert.equal(await startupDirectory(selector, root), other.path);
    assert(!existsSync(`${workspace} (2)`));
    console.log('Default workspace retained across interrupted registry reads');
  } finally {
    if (previous === undefined) delete process.env.OMNICODE_HOME;
    else process.env.OMNICODE_HOME = previous;
  }
}
// Keep the cold-start test independent of a developer's Node, workspace
// dependencies and shell PATH. Only run the kit built and pinned here.
function runtime() {
  if (!packaged) return { entry: resolve('services/web/dist/app-entry.js'), execPath: process.execPath };
  const result = JSON.parse(
    execFileSync(process.execPath, ['scripts/product-package.mjs'], {
      encoding: 'utf8',
      windowsHide: true,
      env: {
        ...process.env,
        OMNI_PRODUCT_PLATFORM: process.platform + '-' + process.arch,
        OMNI_PRODUCT_OUT: join(base, 'kits'),
      },
    }),
  );
  const { id } = verifyKit(result.path, result.manifestSha256);
  console.log('Cold start with verified product kit', id);
  return {
    entry: join(result.path, 'lib/node_modules/@omnioperator/web-gateway/dist/app-entry.js'),
    execPath: join(result.path, 'bin', process.platform === 'win32' ? 'node.exe' : 'node'),
    build: result.web,
  };
}

let child;
let client;
let daemonPid;
let stderr = '';
const failures = [];
try {
  inspectNativeCopy();
  if (superTest || occupied) assert.equal(process.platform, 'win32');
  const { entry, execPath, build } = runtime();
  mkdirSync(root, { mode: 0o700 });
  const defaultPath = join(root, '.omni-windows-native-v1');
  if (occupied) {
    mkdirSync(defaultPath);
    writeFileSync(join(defaultPath, 'fixture.json'), 'unfinished', { flag: 'wx' });
  }
  const testEnv = desktopEnvironment(root, packaged);
  if (packaged) delete testEnv.PATH;
  // A hosted runner sets CI=true globally. This script intentionally verifies
  // the real desktop first-run path on Windows, so do not let the test inherit
  // the automation skip switches. Non-Windows keeps its offline smoke path.
  delete testEnv.CI;
  delete testEnv.OMNICODE_AUTO_BUILD;
  if (process.platform !== 'win32') {
    // macOS and Linux require their platform-specific guest fixtures. Keep
    // this short startup test offline there, while Windows exercises the
    // real native PowerShell auto-provisioning path.
    testEnv.CI = '1';
    testEnv.OMNICODE_AUTO_BUILD = '0';
  }
  let last = 0,
    installation,
    nodeIdentity;
  async function openWindow() {
    child = fork(entry, [], {
      execPath,
      execArgv: [],
      cwd: base,
      env: testEnv,
      windowsHide: true,
      detached: process.platform === 'win32',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    stderr = '';
    child.stderr.setEncoding('utf8').on('data', (value) => {
      stderr = (stderr + value).slice(-8192);
    });
    const first = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('default workspace startup timed out')), 30000);
      child.once('message', (value) => {
        clearTimeout(timer);
        resolve(value);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(Error('default workspace startup exited with ' + code));
      });
    });
    assert.equal(first.type, 'ready', 'desktop startup: ' + (first.code ?? first.type));
    assert.equal(first.owned, true);
    assert(!stderr, 'unexpected stderr during desktop startup');
    if (packaged) assert.equal(first.build, build);
    // Only observe the daemon after app-entry has started it independently.
    client ??= await connect({ root, start: false });
    const pid = (await client.call('daemon.status', {})).pid;
    daemonPid ??= pid;
    assert.equal(pid, daemonPid);
    return first;
  }
  // An occupied first choice forces every repair to use a distinct sibling.
  // Boot 1 reuses the first registration, 2 and 3 repair separate losses,
  // and 4 must reuse the repaired registration without another scan.
  const boots = occupied ? 5 : process.platform === 'win32' ? 2 : 1;
  for (let boot = 0; boot < boots; boot++) {
    const missing = boot === 2 ? 'compiler/lib/tsc.js' : boot === 3 ? 'bin/node.exe' : undefined;
    if (missing) rmSync(join(installation.path, missing));
    const first = await openWindow();
    const projects = await client.call('projects.list', {});
    assert.equal(projects.length, 1);
    const info = await client.call('projects.status', { project: projects[0].id });
    assert.equal(info.trusted, true);
    assert.equal(info.path, realpathSync(workspace));
    assert.deepEqual(readdirSync(workspace), ['.omnioperator-default-workspace-v1']);
    if (process.platform === 'win32') {
      last = await installed(last);
      const engine = JSON.parse(readFileSync(join(root, 'build-engine.json'), 'utf8'));
      const native = engine.path;
      if (occupied) {
        assert(native.startsWith(defaultPath + '.'));
        assert.match(native.slice(defaultPath.length + 1), /^[0-9a-f-]{36}$/);
        assert.deepEqual(readdirSync(defaultPath), ['fixture.json']);
        assert.equal(readFileSync(join(defaultPath, 'fixture.json'), 'utf8'), 'unfinished');
      } else assert.equal(native, defaultPath);
      const node = join(native, 'bin', 'node.exe');
      const compiler = join(native, 'compiler', 'lib', 'tsc.js');
      assert.equal(
        digest(readFileSync(compiler)),
        digest(readFileSync(resolve('node_modules/typescript/lib/tsc.js'))),
      );
      const identity = statSync(node, { bigint: true }).ino;
      assert.equal(engine.kind, 'windows-powershell-v1');
      assert.match(engine.automatic, /^[0-9a-f]{64}$/);
      assert.equal(engine.bridge, undefined);
      assert(!existsSync(join(native, 'bridge.key')));
      const fixture = readFileSync(join(native, 'fixture.json'));
      assert.equal(engine.manifest, digest(fixture));
      assert.equal(JSON.parse(fixture).executableDigest, digest(readFileSync(process.execPath)));
      assert.equal(digest(readFileSync(node)), JSON.parse(fixture).executableDigest);
      const params = { project: info.id, trust: info.revision };
      const { generation } = await workbench({ ...params, generation: 0, body: { action: 'open' } }, root);
      const call = (body) => workbench({ ...params, generation, body }, root);
      const view = await call({ action: 'buildOptions' });
      assert.equal(view.engine, 'registered');
      assert.equal(view.platform, 'windows');
      checkConsole({ daemonPid, webPid: child.pid, execPath });
      if (superTest) {
        const { exerciseSuper } = await import('./windows-super.mjs');
        await exerciseSuper({ first, call, workspace, loseSetup: packaged });
        await stopWindow();
        break;
      }
      if (!boot) {
        installation = engine;
        nodeIdentity = identity;
        await call({
          action: 'modelConfigure',
          provider: 'local',
          port: 11434,
          name: 'Local',
          model: 'offline',
          key: randomUUID(),
          revision: 0,
        });
        const before = await call({ action: 'buildDefaults' });
        assert.equal(before.state, 'prepare');
        const key = randomUUID();
        await call({ action: 'prepareBuild', stamp: before.stamp, key });
        assert.equal((await call({ action: 'lookup', intent: key })).intent.state, 'accepted');
        if (occupied) await switchWindowsEngine(call, engine);
      } else if (missing) {
        assert.notEqual(native, installation.path);
        assert.equal(engine.automatic, installation.automatic);
        assert(!existsSync(join(installation.path, missing)), 'never rewrite the damaged installation');
        assert(existsSync(join(installation.path, 'native.json')));
        assert.equal(view.index, 1);
        assert.equal(view.changed, true);
        const before = await call({ action: 'buildDefaults' });
        assert.equal(before.state, 'prepare', 'only the original automatic scope may be renewed');
        const key = randomUUID();
        await call({ action: 'prepareBuild', stamp: before.stamp, key });
        assert.equal((await call({ action: 'lookup', intent: key })).intent.state, 'accepted');
        installation = engine;
        nodeIdentity = identity;
        console.log('Windows automatic repair retained scope after loss of', missing);
      } else {
        assert.deepEqual(engine, installation);
        assert.equal(identity, nodeIdentity);
        assert.equal(view.index, 1);
      }
      assert.equal((await call({ action: 'buildDefaults' })).state, 'ready');
      assert.equal((await call({ action: 'readiness' })).state, 'declared');
      if (occupied && boot === boots - 1) await switchWindowsEngine(call, engine, true);
    }
    await stopWindow();
  }
  if (!superTest && !occupied) {
    const marker = '.omnioperator-default-workspace-v1';
    const original = await client.projects.open({ path: workspace });
    await interruptedSelection(client, original.info);
    const revoked = await original.trust(false);
    assert.equal(revoked.trusted, false);
    const foreign = workspace + ' (2)';
    mkdirSync(foreign);
    writeFileSync(join(foreign, marker), readFileSync(join(workspace, marker)));
    writeFileSync(join(foreign, 'keep.txt'), 'belongs to another profile');
    const broken = workspace + ' (3)';
    mkdirSync(join(broken, marker), { recursive: true });
    const next = workspace + ' (4)';
    let restored;
    for (let attempt = 0; attempt < 2; ++attempt) {
      await openWindow();
      const previous = await client.call('projects.status', { project: original.id });
      assert.equal(previous.trusted, false, 'startup must preserve explicit revocation');
      assert.equal(previous.revision, revoked.revision);
      const items = await client.call('projects.list', {});
      assert.equal(items.length, 2);
      const current = items.find((p) => p.id !== original.id);
      assert.equal(current.path, next);
      restored ??= current.id;
      assert.equal(current.id, restored);
      assert.equal((await client.call('projects.status', { project: restored })).trusted, true);
      await stopWindow();
      if (!attempt) {
        writeFileSync(join(next, 'notes.txt'), 'retained');
        rmSync(broken, { recursive: true });
      }
    }
    assert.equal(readFileSync(join(next, 'notes.txt'), 'utf8'), 'retained');
    assert.equal(readFileSync(join(foreign, 'keep.txt'), 'utf8'), 'belongs to another profile');
    console.log('Explicit revocation, occupied directories and default workspace reuse passed');
  }
} catch (error) {
  failures.push(error);
} finally {
  try {
    await stopWindow();
  } catch (error) {
    failures.push(error);
  }
  try {
    if (existsSync(root)) await stopDesktopDaemon(root, client, daemonPid);
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (error) {
    failures.push(error);
  }
}

if (failures.length) {
  // A failed launch normally also exits nonzero. Keep both observations
  // without publishing the IPC grant, local profile paths or raw stderr.
  const codes = stderr.match(
    /\b(?:DENIED|UNAVAILABLE|VERSION|CONFLICT|INVALID|EPERM|ENOENT|EACCES|EEXIST|EBUSY|EADDRINUSE|ETIMEDOUT|ECONNRESET|ECONNREFUSED)\b/g,
  );
  const frames = Array.from(stderr.matchAll(/[/\\]([\w.-]+\.[cm]?js:\d+:\d+)\)?\s*$/gm), (m) => m[1]);
  console.error('Gateway diagnostics', {
    packaged,
    superTest,
    occupied,
    codes: [...new Set(codes)],
    frames: frames.slice(0, 8),
  });
  if (failures.length === 1) throw failures[0];
  throw new AggregateError(failures, 'Desktop startup and cleanup failed');
}
console.log('default workspace startup passed');

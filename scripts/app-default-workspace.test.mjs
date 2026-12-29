import assert from 'node:assert/strict';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { execFileSync, fork } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  statSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { connect } from '@omnioperator/product-sdk';
import { desktopEnvironment } from './app-fixture.mjs';
import { verifyKit } from './product-integrity.mjs';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'omni-app-默认 ')));
const packaged = process.argv.includes('--packaged');
const superTest = process.argv.includes('--super');
const occupied = process.argv.includes('--occupied');
const digest = (data) => createHash('sha256').update(data).digest('hex');
async function stopWindow() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const stopped = once(child, 'exit');
  if (child.connected) child.disconnect();
  const timer = setTimeout(() => child.kill(), 6000);
  const [code] = await stopped;
  clearTimeout(timer);
  assert.equal(code, 0, 'gateway must exit cleanly');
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
try {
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
  for (let boot = 0; boot < (process.platform === 'win32' ? 2 : 1); boot++) {
    child = fork(entry, [], {
      execPath,
      execArgv: [],
      cwd: base,
      env: testEnv,
      windowsHide: true,
      detached: process.platform === 'win32',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    const stderr = [];
    child.stderr.setEncoding('utf8').on('data', (value) => stderr.push(value));
    const first = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('default workspace startup timed out')), 30000);
      child.on('message', (value) => {
        clearTimeout(timer);
        resolve(value);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(Error('default workspace startup exited with ' + code));
      });
    });
    assert.equal(first.type, 'ready', JSON.stringify(first) + stderr.join(''));
    assert.equal(first.owned, true);
    assert.equal(stderr.join(''), '');
    if (packaged) assert.equal(first.build, build);
    // Only observe the daemon after app-entry has started it independently.
    client ??= await connect({ root, start: false });
    const pid = (await client.call('daemon.status', {})).pid;
    daemonPid ??= pid;
    assert.equal(pid, daemonPid);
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
      // Check the actual console attachment, even on a headless runner.
      // Only examine the processes owned by this disposable launch.
      const program = String.raw`
$ErrorActionPreference='Stop'
Add-Type -Name ConsoleCheck -Namespace Test -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)]
public static extern bool AttachConsole(uint process);
[System.Runtime.InteropServices.DllImport("kernel32.dll")]
public static extern bool FreeConsole();
public static int Check(uint pid) {
  if (!AttachConsole(pid)) return System.Runtime.InteropServices.Marshal.GetLastWin32Error();
  FreeConsole();
  return 0;
}
'@
$hosts = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = ${daemonPid} AND Name = 'node.exe'")
if ($hosts.Count -lt 1) {throw 'Missing project process'}
[void][Test.ConsoleCheck]::FreeConsole()
$targets = @(
  @{Name='daemon';Pid=${daemonPid}},
  @{Name='web';Pid=${child.pid}}
)
foreach($targetPid in @($hosts.ProcessId)) {$targets += @{Name='project';Pid=$targetPid}}
foreach($target in $targets) {
  $proc = Get-Process -Id $target.Pid -ErrorAction Stop
  if ($proc.Path -ne $env:OMNI_EXPECTED_NODE) {throw "Unexpected runtime for $($target.Name)"}
  $code = [Test.ConsoleCheck]::Check($target.Pid)
  if ($code -ne 6) {throw "Expected no console for $($target.Name) pid $($target.Pid), got $code"}
}
`;
      execFileSync(
        join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
        [
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          Buffer.from(program, 'utf16le').toString('base64'),
        ],
        {
          env: { ...process.env, OMNI_EXPECTED_NODE: execPath },
          windowsHide: true,
          timeout: 30000,
        },
      );
      console.log('desktop gateway, daemon and project hosts have no console');
      if (superTest) {
        const { exerciseSuper } = await import('./windows-super.mjs');
        await exerciseSuper({ first, call, workspace });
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
      } else {
        assert.deepEqual(engine, installation);
        assert.equal(identity, nodeIdentity);
        assert.equal(view.index, 1);
      }
      assert.equal((await call({ action: 'buildDefaults' })).state, 'ready');
      assert.equal((await call({ action: 'readiness' })).state, 'declared');
    }
    await stopWindow();
  }
} finally {
  try {
    await stopWindow();
  } finally {
    // A failure before the ready event can still leave a running daemon.
    client ??= await connect({ root, start: false }).catch(() => undefined);
    if (client) {
      try {
        daemonPid ??= (await client.call('daemon.status', {})).pid;
        assert.deepEqual(await client.call('daemon.stop', {}), { stopping: true });
        for (let n = 0; daemonPid && n < 150; n++) {
          try {
            process.kill(daemonPid, 0);
          } catch (e) {
            assert.equal(e.code, 'ESRCH');
            daemonPid = undefined;
            break;
          }
          await wait(50);
        }
        assert(!daemonPid, 'daemon did not close');
      } finally {
        client.close();
      }
    }
  }
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

console.log('default workspace startup passed');

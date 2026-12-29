import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { connect } from '@omnioperator/product-sdk';

const base = mkdtempSync(join(tmpdir(), 'omni-app-default-'));
const root = join(base, 'profile');
const workspace = join(base, 'workspace');
let child;
let client;
let daemonPid;
try {
  delete process.env.OPENCODE_GO_API_KEY;
  client = await connect({ root });
  daemonPid = (await client.call('daemon.status', {})).pid;
  child = fork('services/web/dist/app-entry.js', [], {
    env: { ...process.env, OMNICODE_HOME: root, CI: '1', OMNICODE_AUTO_BUILD: '0' },
    windowsHide: true,
    detached: false,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  const stderr = [];
  child.stderr.setEncoding('utf8').on('data', (value) => stderr.push(value));
  const first = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('default workspace startup timed out')), 10000);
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
  try {
    const projects = await client.call('projects.list', {});
    assert.equal(projects.length, 1);
    const info = await client.call('projects.status', { project: projects[0].id });
    assert.equal(info.trusted, true);
    assert.equal(info.path, realpathSync(workspace));
    assert.deepEqual(readdirSync(workspace), ['.omnioperator-default-workspace-v1']);
    if (process.platform === 'win32') {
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
        { windowsHide: true, timeout: 30000 },
      );
      console.log('desktop gateway, daemon and project hosts have no console');
    }
  } finally {
    client.close();
  }
} finally {
  if (child && child.exitCode === null) {
    const stopped = once(child, 'exit').catch(() => {});
    if (child.connected) child.disconnect();
    const timer = setTimeout(() => child.kill(), 3500);
    await stopped;
    clearTimeout(timer);
  }
  client?.close();
  if (daemonPid) {
    try {
      process.kill(daemonPid, 'SIGTERM');
    } catch {
      /* The daemon may already have exited with the temporary profile. */
    }
    for (let i = 0; i < 40; i++) {
      try {
        process.kill(daemonPid, 0);
      } catch {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill.exe', ['/PID', String(daemonPid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
          timeout: 5000,
        });
      } catch {
        // The daemon may have exited between the bounded wait and taskkill.
      }
    }
  }
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

console.log('default workspace startup passed');

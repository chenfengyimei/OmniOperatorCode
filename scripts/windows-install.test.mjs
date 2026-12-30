// Explicit hosted-runner probe only. Never install on a developer's desktop.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { connect } from '@omnioperator/product-sdk';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { _electron } from 'playwright-core';
import { closeDesktop, desktopEnvironment, stopDesktopDaemon } from './app-fixture.mjs';
import { verifyKit } from './product-integrity.mjs';
import { checkConsole } from './windows-console.mjs';
import { exerciseSuper } from './windows-super.mjs';

const env = process.env;
if (
  process.platform !== 'win32' ||
  process.arch !== 'x64' ||
  env.GITHUB_ACTIONS !== 'true' ||
  env.OMNI_RUNNER_KIND !== 'github-hosted' ||
  env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
  env.GITHUB_REF !== 'refs/heads/optimize' ||
  env.GITHUB_JOB !== 'windows_native' ||
  env.OMNI_WINDOWS_INSTALL !== 'hosted-install' ||
  env.OMNICODE_HOME ||
  env.OPENCODE_GO_API_KEY ||
  env.DEEPSEEK_API_KEY
) {
  console.error('Requires an explicitly selected disposable Windows runner');
  process.exit(3);
}
const base = realpathSync(mkdtempSync(join(tmpdir(), 'omni-app-')));
const root = join(base, 'profile');
const target = join(realpathSync.native(base), '测试 安装');
const exe = join(target, 'OmniOperatorCode.exe');
const kit = join(target, 'resources', 'product');
const uninstall = join(target, 'Uninstall OmniOperatorCode.exe');
const shell = join(env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
function shortcuts(phase) {
  const present = phase === 'installed';
  // Read the shortcut as Explorer does. WScript.Shell can return an ANSI
  // or short filename for a Unicode target on an English Windows profile.
  const script = `
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
if (Get-Process -Name OmniOperatorCode -ErrorAction SilentlyContinue) {throw 'Application still running'}
$links = @{}
$deadline = [DateTime]::UtcNow.AddSeconds(12)
foreach ($folder in @('DesktopDirectory','Programs')) {
  $dir = [Environment]::GetFolderPath($folder)
  $name = 'OmniOperatorCode.lnk'
  $path = Join-Path $dir $name
  # NSIS removes the installation directory before deleting its links.
  # Its temporary uninstaller can still be finishing after the parent exits.
  if ($${phase === 'removed'}) {
    while ((Test-Path -LiteralPath $path) -and [DateTime]::UtcNow -lt $deadline) {
      Start-Sleep -Milliseconds 100
    }
  }
  if ((Test-Path -LiteralPath $path -PathType Leaf) -ne $${present}) {throw "Unexpected shortcut state: $folder"}
  if ($${present}) {
    $item = (New-Object -ComObject Shell.Application).NameSpace($dir).ParseName($name)
    if (!$item.IsLink) {throw "Not a shell link: $folder"}
    $link = $item.GetLink
    if (!$link.Path -or $link.Arguments) {throw "Invalid launch command: $folder"}
    $links[$folder] = $link.Path
  }
}
ConvertTo-Json -InputObject $links -Compress
`;
  const links = JSON.parse(
    execFileSync(
      shell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-OutputFormat',
        'Text',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 20000,
      },
    ),
  );
  if (!present) return;
  for (const folder of ['DesktopDirectory', 'Programs'])
    assert.equal(realpathSync.native(links[folder]), exe, 'Wrong executable for ' + folder);
  return realpathSync.native(links.DesktopDirectory);
}

async function bounded(stage, operation, ms) {
  let timer;
  console.log('Windows installer test:', stage);
  try {
    return await Promise.race([
      operation(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Timed out: ' + stage)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

shortcuts('before');
const result = execFileSync(process.execPath, ['scripts/app-package.mjs'], {
  encoding: 'utf8',
  windowsHide: true,
  timeout: 300000,
  maxBuffer: 8 * 1024 * 1024,
  stdio: ['ignore', 'pipe', 'inherit'],
});
const { output, manifest } = JSON.parse(result.trim().split(/\r?\n/).at(-1));
assert.equal(manifest.platform, 'win32-x64');
assert.equal(manifest.signing, 'local-test');
const installer = join(output, manifest.file);
// NSIS relaunches its uninstaller from a temporary directory. A pipe inherited
// by the second process must not keep the original synchronous request open.
const options = {
  cwd: base,
  windowsHide: true,
  windowsVerbatimArguments: true,
  stdio: 'ignore',
  timeout: 120000,
};
assert(!existsSync(target));
// NSIS requires /D last and unquoted, even with spaces.
execFileSync(installer, ['/S', '/currentuser', '/D=' + target], options);
assert.equal(realpathSync.native(uninstall), uninstall);
let app, client;
try {
  assert.equal(realpathSync.native(target), target);
  assert.equal(realpathSync.native(exe), exe);
  verifyKit(kit, manifest.kit);
  const launchPath = shortcuts('installed');
  console.log('Per-user NSIS installation, Unicode path, product kit, desktop and Start Menu links passed');
  mkdirSync(root, { mode: 0o700 });
  const settings = desktopEnvironment(root, true);
  delete settings.OMNICODE_AUTO_BUILD;
  app = await bounded(
    'launch desktop',
    () =>
      _electron.launch({
        executablePath: launchPath,
        args: [],
        env: settings,
        chromiumSandbox: true,
        timeout: 40000,
      }),
    50000,
  );
  const page = await bounded('first window', () => app.firstWindow({ timeout: 30000 }), 35000);
  console.log('Windows profile uses short name:', /~\d/.test(root));
  // Playwright launches Electron via a shell on Windows. Its ChildProcess
  // can be cmd.exe. The gateway is a child of Electron, not of that shell.
  const main = await bounded(
    'identify Electron main',
    () =>
      app.evaluate(({ app }) => ({
        packaged: app.isPackaged,
        pid: process.pid,
        executable: process.execPath,
        profile: app.getPath('userData'),
      })),
    15000,
  );
  assert.equal(main.packaged, true);
  assert.equal(realpathSync.native(main.executable), exe);
  assert.equal(realpathSync.native(main.profile), realpathSync.native(join(root, 'desktop')));
  console.log('Desktop launcher PID', app.process().pid, 'Electron PID', main.pid);
  await page.locator('main .composer textarea').waitFor({ timeout: 30000 });
  assert.equal(new URL(page.url()).origin, JSON.parse(readFileSync(join(root, 'web.json'))).origin);
  assert.equal(await page.locator('meta[name=workbench]').getAttribute('content'), manifest.web);
  console.log('Installed workbench ready');
  client = await connect({ root, start: false });
  const daemonPid = (await client.call('daemon.status', {})).pid;
  const projects = await client.call('projects.list', {});
  assert.equal(projects.length, 1);
  const info = await client.call('projects.status', { project: projects[0].id });
  const workspace = join(base, 'workspace');
  assert.equal(info.path, realpathSync(workspace));
  assert.equal(info.trusted, true);
  const state = join(root, 'build-default.json');
  for (let i = 0; i < 300; i++) {
    if (existsSync(state) && JSON.parse(readFileSync(state)).state === 'ready') break;
    await wait(100);
  }
  assert.equal(JSON.parse(readFileSync(state)).state, 'ready');
  checkConsole({ daemonPid, desktopPid: main.pid, execPath: join(kit, 'bin/node.exe') });
  const params = { project: info.id, trust: info.revision };
  const { generation } = await workbench({ ...params, generation: 0, body: { action: 'open' } }, root);
  const call = (body) => workbench({ ...params, generation, body }, root);
  assert.equal((await call({ action: 'buildOptions' })).platform, 'windows');
  console.log('Installed Electron opened the default workspace without a folder prompt');
  await exerciseSuper({ desktopPage: page, call, workspace });
} catch (error) {
  console.error('Installed desktop failed before cleanup', error, {
    profile: existsSync(join(root, 'desktop')),
    workspace: existsSync(join(base, 'workspace')),
    gateway: existsSync(join(root, 'web.json')),
    environment: existsSync(join(root, 'build-default.json')),
    protocols: app?.windows().map((page) => new URL(page.url()).protocol),
  });
  throw error;
} finally {
  const cleanup = new AsyncDisposableStack();
  cleanup.defer(async () => {
    console.log('Uninstalling temporary NSIS application');
    execFileSync(uninstall, ['/S', '/currentuser'], options);
    for (let i = 0; i < 300 && (existsSync(exe) || existsSync(uninstall)); i++) await wait(100);
    assert(!existsSync(exe) && !existsSync(uninstall));
    shortcuts('removed');
  });
  if (existsSync(root))
    cleanup.defer(() => bounded('stop desktop services', () => stopDesktopDaemon(root, client), 20000));
  cleanup.defer(() => bounded('quit desktop', () => closeDesktop(app), 15000));
  await cleanup.disposeAsync();
}
assert(existsSync(join(base, 'workspace', '.omnioperator-default-workspace-v1')));
assert.equal(readFileSync(join(base, 'workspace', 'index.js'), 'utf8'), 'console.log(42);\n');
console.log('Uninstall removed application and shortcuts, workspace retained');

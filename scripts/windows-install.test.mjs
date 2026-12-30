// Explicit hosted-runner probe only. Never install on a developer's desktop.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { _electron } from 'playwright-core';
import { connect } from '@omnioperator/product-sdk';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { closeDesktop, desktopEnvironment } from './app-fixture.mjs';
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
function shortcuts(present) {
  const script = `
$ErrorActionPreference='Stop'
if (Get-Process -Name OmniOperatorCode -ErrorAction SilentlyContinue) {throw 'Application still running'}
$w = New-Object -ComObject WScript.Shell
foreach ($folder in @('DesktopDirectory','Programs')) {
  $link = Join-Path ([Environment]::GetFolderPath($folder)) 'OmniOperatorCode.lnk'
  if ((Test-Path -LiteralPath $link) -ne $${present}) {throw "Unexpected shortcut state: $folder"}
  if ($${present} -and ($w.CreateShortcut($link).TargetPath -ne $env:OMNI_TEST_EXE)) {throw "Wrong shortcut: $folder"}
}
`;
  execFileSync(
    shell,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    {
      env: { ...env, OMNI_TEST_EXE: exe },
      windowsHide: true,
      timeout: 20000,
    },
  );
}

shortcuts(false);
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
const options = { cwd: base, windowsHide: true, windowsVerbatimArguments: true, timeout: 120000 };
assert(!existsSync(target));
// NSIS requires /D last and unquoted, even with spaces.
execFileSync(installer, ['/S', '/currentuser', '/D=' + target], options);
assert.equal(realpathSync.native(target), target);
assert.equal(realpathSync.native(exe), exe);
assert.equal(realpathSync.native(uninstall), uninstall);
verifyKit(kit, manifest.kit);
shortcuts(true);
console.log('Per-user NSIS installation, Unicode path, product kit, desktop and Start Menu links passed');
mkdirSync(root, { mode: 0o700 });
const settings = desktopEnvironment(root, true);
delete settings.OMNICODE_AUTO_BUILD;
let app, client;
try {
  app = await _electron.launch({
    executablePath: exe,
    args: [],
    env: settings,
    chromiumSandbox: true,
    timeout: 40000,
  });
  const page = await app.firstWindow({ timeout: 30000 });
  await page.locator('main .composer textarea').waitFor({ timeout: 30000 });
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  assert.equal(await page.locator('meta[name=workbench]').getAttribute('content'), manifest.web);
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
  checkConsole({ daemonPid, desktopPid: app.process().pid, execPath: join(kit, 'bin/node.exe') });
  const params = { project: info.id, trust: info.revision };
  const { generation } = await workbench({ ...params, generation: 0, body: { action: 'open' } }, root);
  const call = (body) => workbench({ ...params, generation, body }, root);
  assert.equal((await call({ action: 'buildOptions' })).platform, 'windows');
  console.log('Installed Electron opened the default workspace without a folder prompt');
  await exerciseSuper({ desktopPage: page, call, workspace });
} finally {
  await closeDesktop(app);
  client ??= await connect({ root, start: false }).catch(() => undefined);
  if (client) {
    await client.call('daemon.stop', {});
    for (let i = 0; i < 120 && (await client.call('daemon.status', {}).catch(() => null)); i++)
      await wait(100);
    client.close();
  }
  await wait(1200);
  execFileSync(uninstall, ['/S', '/currentuser'], options);
  for (let i = 0; i < 300 && existsSync(exe); i++) await wait(100);
  assert(!existsSync(exe));
  shortcuts(false);
  assert(existsSync(join(base, 'workspace', '.omnioperator-default-workspace-v1')));
  console.log('Uninstall removed application and shortcuts, workspace retained');
}

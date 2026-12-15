// Only the interactive launcher can request a native folder dialog. It takes no
// path, script, executable or command-line data from a web request or project.
import { execFile } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';

const apple =
  'try\nreturn POSIX path of (choose folder with prompt "OmniOperatorCode · 选择项目目录")\non error number -128\nreturn ""\nend try';
const windows = [
  "$ErrorActionPreference='Stop'",
  'if (![Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) {exit 3}',
  'Add-Type -AssemblyName System.Windows.Forms',
  '$d=New-Object System.Windows.Forms.FolderBrowserDialog',
  "$d.Description='OmniOperatorCode'",
  '$d.ShowNewFolderButton=$false',
  '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
  'try {if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK){[Console]::Write($d.SelectedPath)}} finally {$d.Dispose()}',
].join(';');
type Env = Readonly<Record<string, string | undefined>>;
export function backend(
  platform: string,
  interactive: boolean,
  env: Env,
  available: (file: string) => boolean,
) {
  if (!interactive || env['SSH_CONNECTION'] || env['SSH_CLIENT'] || env['SSH_TTY']) return;
  if (platform === 'darwin' && available('/usr/bin/osascript'))
    return { file: '/usr/bin/osascript', args: ['-e', apple] };
  if (platform === 'win32' && /^[a-z]:\\Windows$/i.test(env['SystemRoot'] ?? '')) {
    const file = env['SystemRoot'] + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    if (available(file))
      return { file, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', windows] };
  }
  if (platform === 'linux' && (env['WAYLAND_DISPLAY'] || env['DISPLAY'])) {
    if (available('/usr/bin/zenity'))
      return {
        file: '/usr/bin/zenity',
        args: ['--file-selection', '--directory', '--title=OmniOperatorCode'],
      };
    if (available('/usr/bin/kdialog')) return { file: '/usr/bin/kdialog', args: ['--getexistingdirectory'] };
  }
  return;
}

function safe(path: string) {
  if (
    !isAbsolute(path) ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path) ||
    (process.platform === 'win32' && !/^[a-z]:\\/i.test(path))
  )
    throw Error('INVALID');
  return path;
}
export function decodeSelection(text: string, crlf = false) {
  const path = text.replace(crlf ? /\r?\n$/u : /\n$/u, '');
  return path && safe(path);
}

export async function chooseDirectory(signal: AbortSignal) {
  const target = backend(
    process.platform,
    !!process.stdin.isTTY && !!process.stdout.isTTY,
    process.env,
    (file) => lstatSync(file, { throwIfNoEntry: false })?.isFile() === true,
  );
  if (!target) throw Error('UNAVAILABLE');
  // Avoid inheriting credentials or executable search paths from the caller.
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    'SystemRoot',
    'WINDIR',
    'APPDATA',
    'LOCALAPPDATA',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'HOME',
    'LANG',
    'TMPDIR',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XAUTHORITY',
    'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS',
  ])
    if (process.env[key]) env[key] = process.env[key];
  try {
    const { stdout } = await promisify(execFile)(target.file, target.args, {
      env,
      cwd: process.platform === 'win32' ? (env['SystemRoot'] ?? '/') : '/',
      shell: false,
      encoding: 'buffer',
      windowsHide: true,
      signal,
      timeout: 90000,
      maxBuffer: 16384,
    });
    return decodeSelection(
      new TextDecoder('utf-8', { fatal: true }).decode(stdout),
      process.platform === 'win32',
    );
  } catch (error) {
    if (
      process.platform === 'linux' &&
      error instanceof Error &&
      'code' in error &&
      error.code === 1 &&
      'stderr' in error &&
      Buffer.isBuffer(error.stderr) &&
      !error.stderr.length
    )
      return '';
    throw Error('UNAVAILABLE');
  }
}

export function pendingDirectory(input: string, created: number) {
  const path = safe(realpathSync(safe(input)));
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isDirectory() || !stat.ino) throw Error('DENIED');
  const code = String(randomInt(100000, 1000000));
  let used = false;
  function check(actual: string) {
    if (actual !== path || realpathSync(input) !== path || realpathSync(path) !== path)
      throw Error('CONFLICT');
    const current = lstatSync(path, { bigint: true });
    if (
      !current.isDirectory() ||
      current.dev !== stat.dev ||
      current.ino !== stat.ino ||
      current.birthtimeNs !== stat.birthtimeNs
    )
      throw Error('CONFLICT');
  }
  return {
    path,
    code,
    confirm(proof: string, now: number) {
      if (used) throw Error('DENIED');
      used = true;
      if (code !== proof || now < created || now - created >= 90000) throw Error('DENIED');
      check(path);
      return check;
    },
  };
}

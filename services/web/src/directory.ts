// Only the interactive launcher can request a native folder dialog. It takes no
// path, script, executable or command-line data from a web request or project.
import { execFile } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';

// Standard Additions can reject interaction (-1713) when the launcher is
// embedded in a desktop terminal. Host the panel in our own AppKit process.
const apple = `ObjC.import('AppKit')
function run() {
  const app = $.NSApplication.sharedApplication
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory)
  app.activateIgnoringOtherApps(true)
  const panel = $.NSOpenPanel.openPanel
  panel.canChooseDirectories = true
  panel.canChooseFiles = false
  panel.allowsMultipleSelection = false
  panel.canCreateDirectories = false
  panel.message = 'OmniOperatorCode · 选择项目文件夹'
  panel.prompt = '选择文件夹'
  return panel.runModal === $.NSModalResponseOK ? ObjC.unwrap(panel.URL.path) : ''
}`;
const alert = `ObjC.import('AppKit')
function run() {
  const app = $.NSApplication.sharedApplication
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory)
  app.activateIgnoringOtherApps(true)
  const env = $.NSProcessInfo.processInfo.environment
  const folder = env.objectForKey('OMNI_SHOW_FOLDER')
  const confirm = !ObjC.unwrap(folder)
  const panel = $.NSAlert.alloc.init
  panel.messageText = confirm ? '信任这个项目并打开工作台？' : '当前工作目录'
  panel.informativeText = env.objectForKey('OMNI_FOLDER_INFO')
  panel.addButtonWithTitle(confirm ? '取消' : '完成')
  panel.addButtonWithTitle(confirm ? '信任并打开' : '在访达中显示')
  if (panel.runModal !== $.NSAlertSecondButtonReturn) return ''
  if (!confirm) $.NSWorkspace.sharedWorkspace.activateFileViewerSelectingURLs([$.NSURL.fileURLWithPath(folder)])
  return 'ok'
}`;
const powershell = ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command'];
const forms = [
  "$ErrorActionPreference='Stop'",
  'if (![Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) {exit 3}',
  'Add-Type -AssemblyName System.Windows.Forms',
];
const windows = [
  ...forms,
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
  if (!interactive || env['CI'] || env['SSH_CONNECTION'] || env['SSH_CLIENT'] || env['SSH_TTY']) return;
  if (platform === 'darwin' && available('/usr/bin/osascript'))
    return { file: '/usr/bin/osascript', args: ['-l', 'JavaScript', '-e', apple] };
  if (platform === 'win32' && /^[a-z]:\\Windows$/i.test(env['SystemRoot'] ?? '')) {
    const file = env['SystemRoot'] + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    if (available(file)) return { file, args: [...powershell, windows] };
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

async function dialog(signal: AbortSignal, info?: { message: string; show?: string }) {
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
  if (info) {
    const title = 'OmniOperatorCode · ' + (info.show ? '当前工作目录' : '信任并打开项目？');
    if (process.platform === 'darwin' || process.platform === 'win32') {
      env['OMNI_FOLDER_INFO'] = info.message;
      if (info.show) env['OMNI_SHOW_FOLDER'] = info.show;
      target.args =
        process.platform === 'darwin'
          ? ['-l', 'JavaScript', '-e', alert]
          : [
              ...powershell,
              [
                ...forms,
                '$dialog=[System.Windows.Forms.MessageBox]',
                info.show
                  ? "[void]$dialog::Show($env:OMNI_FOLDER_INFO,'OmniOperatorCode · 当前工作目录','OK','Information')"
                  : "if ($dialog::Show($env:OMNI_FOLDER_INFO,'OmniOperatorCode · 信任并打开项目？','YesNo','Warning','Button2') -eq 'Yes'){[Console]::Write('ok')}",
              ].join(';'),
            ];
    } else if (target.file === '/usr/bin/zenity') {
      target.args = [
        ...(info.show ? ['--info'] : ['--question', '--default-cancel', '--ok-label=信任并打开']),
        '--no-markup',
        '--title=' + title,
        '--text=' + info.message,
      ];
    } else {
      // KDialog interprets rich text. Never let a file name supply markup.
      const text = info.message
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('\n', '<br>');
      target.args = ['--title', title, info.show ? '--msgbox' : '--warningyesno', '<qt>' + text + '</qt>'];
    }
  }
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
    const text = new TextDecoder('utf-8', { fatal: true }).decode(stdout);
    if (info) return process.platform === 'linux' || text.trim() === 'ok' ? 'ok' : '';
    return decodeSelection(text, process.platform === 'win32');
  } catch (error) {
    if (signal.aborted || (error instanceof Error && 'killed' in error && error.killed))
      throw Error('INTERRUPTED');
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

export const chooseDirectory = (signal: AbortSignal) => dialog(signal);
// Only an unavailable desktop falls back to terminal confirmation. A
// cancellation, deadline or interrupted dialog never asks a second time.
export async function confirmStart(path: string, signal: AbortSignal) {
  try {
    const answer = await dialog(signal, {
      message: [
        'OmniOperatorCode · 首次打开',
        safe(path),
        '',
        '信任后允许本机索引，并在新窗口打开这个项目的完整工作台。请只打开可信项目。',
      ].join('\n'),
    });
    return answer === 'ok' && !signal.aborted;
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAVAILABLE' && !signal.aborted) return undefined;
    throw error;
  }
}

export const directories = {
  async show(current: string, signal: AbortSignal) {
    await dialog(signal, { message: safe(current), show: current });
  },
  async choose(current: string, signal: AbortSignal) {
    const input = await chooseDirectory(signal);
    if (!input || signal.aborted) return;
    const choice = pendingDirectory(input, Date.now());
    const confirmed = await dialog(signal, {
      message: [
        'OmniOperatorCode · 所选项目',
        choice.path,
        '',
        '当前窗口',
        safe(current),
        '',
        '信任后允许本机索引，并将所选项目的完整工作台权限授予当前页面。请只打开可信项目。',
      ].join('\n'),
    });
    if (!confirmed || signal.aborted) return;
    return { path: choice.path, check: choice.confirm(choice.code, Date.now()) };
  },
};

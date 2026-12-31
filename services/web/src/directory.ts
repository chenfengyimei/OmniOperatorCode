// Only the interactive launcher can request a native folder dialog. It takes no
// path, script, executable or command-line data from a web request or project.
import { execFile } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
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
  panel.message = $.NSProcessInfo.processInfo.environment.objectForKey('OMNI_PICK_TITLE')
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
  panel.messageText = env.objectForKey('OMNI_DIALOG_TITLE')
  panel.informativeText = env.objectForKey('OMNI_FOLDER_INFO')
  panel.addButtonWithTitle(confirm ? '取消' : '完成')
  panel.addButtonWithTitle(confirm ? ObjC.unwrap(env.objectForKey('OMNI_ACTION')) : '在访达中显示')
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

export type DesktopDialog = (
  signal: AbortSignal,
  info?: { message: string; show?: string; engine?: boolean; browser?: boolean },
  engine?: boolean,
) => Promise<string>;

async function dialog(
  signal: AbortSignal,
  info?: { message: string; show?: string; engine?: boolean; browser?: boolean },
  engine = false,
) {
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
  env['OMNI_PICK_TITLE'] = engine
    ? 'OmniOperatorCode · 选择专用隔离环境目录'
    : 'OmniOperatorCode · 选择项目文件夹';
  if (info) {
    const title =
      'OmniOperatorCode · ' +
      (info.browser
        ? '允许这个浏览器连接？'
        : info.engine
          ? '注册本机隔离环境？'
          : info.show
            ? '当前工作目录'
            : '信任并打开项目？');
    env['OMNI_DIALOG_TITLE'] = title;
    env['OMNI_ACTION'] = info.browser ? '允许连接' : info.engine ? '注册环境' : '信任并打开';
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
                  : "if ($dialog::Show($env:OMNI_FOLDER_INFO,$env:OMNI_DIALOG_TITLE,'YesNo','Warning','Button2') -eq 'Yes'){[Console]::Write('ok')}",
              ].join(';'),
            ];
    } else if (target.file === '/usr/bin/zenity') {
      target.args = [
        ...(info.show ? ['--info'] : ['--question', '--default-cancel', '--ok-label=' + env['OMNI_ACTION']]),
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
export async function confirmBrowser(
  origin: string,
  code: string,
  paths: string[],
  signal: AbortSignal,
  panel: DesktopDialog = dialog,
) {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin) || !/^[0-9A-F]{8}$/.test(code) || !paths.length)
    throw Error('INVALID');
  const answer = await panel(signal, {
    browser: true,
    message: [
      '只在你刚点击「连接此浏览器」，且地址与核对码都一致时允许。',
      origin,
      '核对码  ' + code,
      '',
      '本次服务运行期间，此浏览器可自动进入以下项目的完整工作台。关闭标签页后仍可连接。',
      ...paths.map(safe),
    ].join('\n'),
  });
  return answer === 'ok' && !signal.aborted;
}
// Only an unavailable desktop falls back to terminal confirmation. A
// cancellation, deadline or interrupted dialog never asks a second time.
export async function confirmStart(path: string, signal: AbortSignal) {
  try {
    const answer = await dialog(signal, {
      message: [
        'OmniOperatorCode · 首次打开',
        safe(path),
        '',
        '信任后允许本机索引、使用全局模型，并在以后启动的本机完整工作台自动恢复。请只打开可信项目。',
      ].join('\n'),
    });
    return answer === 'ok' && !signal.aborted;
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAVAILABLE' && !signal.aborted) return undefined;
    throw error;
  }
}

export const directories = (panel: DesktopDialog = dialog) => ({
  async show(current: string, signal: AbortSignal) {
    await panel(signal, { message: safe(current), show: current });
  },
  async choose(current: string, signal: AbortSignal) {
    const input = await panel(signal);
    if (!input || signal.aborted) return;
    const choice = pendingDirectory(input, Date.now());
    const confirmed = await panel(signal, {
      message: [
        'OmniOperatorCode · 所选项目',
        choice.path,
        '',
        '当前窗口',
        safe(current),
        '',
        '信任后允许本机索引、使用全局模型，并在以后启动的本机完整工作台自动恢复此项目。请只打开可信项目。',
      ].join('\n'),
    });
    if (!confirmed || signal.aborted) return;
    return { path: choice.path, check: choice.confirm(choice.code, Date.now()) };
  },
});

// A native confirmation binds the exact installation manifest and launcher
// metadata. Bridge secrets stay in the original private installation.
export function engineRegistration(path: string) {
  const privateItem = (file: string) => {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat || (process.platform !== 'win32' && (stat.uid !== process.getuid?.() || stat.mode & 0o077)))
      throw Error('DENIED');
    return stat;
  };
  if (!privateItem(path).isDirectory() || realpathSync(path) !== path) throw Error('DENIED');
  const read = (name: string) => {
    const file = join(path, name);
    const stat = privateItem(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096) throw Error('DENIED');
    return readFileSync(file);
  };
  const sha = (value: Buffer) => createHash('sha256').update(value).digest('hex');
  const manifest = read('fixture.json');
  const { kind, image, executableDigest } = JSON.parse(manifest.toString('utf8')) as {
    kind?: unknown;
    image?: unknown;
    executableDigest?: unknown;
  };
  if (
    (kind !== undefined && kind !== 'windows-powershell-v1') ||
    typeof image !== 'string' ||
    typeof executableDigest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/.test(image) ||
    !/^[a-f0-9]{64}$/.test(executableDigest)
  )
    throw Error('INVALID');
  if (kind === 'windows-powershell-v1') {
    if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('UNAVAILABLE');
    const node = join(path, 'bin', 'node.exe');
    const runtime = privateItem(node);
    if (
      !runtime.isFile() ||
      runtime.nlink !== 1 ||
      realpathSync(node) !== node ||
      sha(readFileSync(node)) !== executableDigest
    )
      throw Error('DENIED');
    return { path, manifest: sha(manifest), kind };
  }
  if (process.platform === 'linux') return { path, manifest: sha(manifest) };
  const key = privateItem(join(path, 'bridge.key'));
  if (!key.isFile() || key.size !== 32 || key.nlink !== 1) throw Error('DENIED');
  const bridge = read('bridge.json');
  const { launcher, instance, program, boot, packageDigest, machine, versioned } = JSON.parse(
    bridge.toString('utf8'),
  );
  if (
    !/^[a-f0-9]{64}$/.test(launcher) ||
    !/^[a-z][a-z0-9-]{0,40}$/.test(instance) ||
    typeof program !== 'string' ||
    !isAbsolute(program)
  )
    throw Error('INVALID');
  if (process.platform === 'win32') {
    const system = process.env['SystemRoot'];
    if (
      process.arch !== 'x64' ||
      !system ||
      program.toLowerCase() !== join(system, 'System32', 'wsl.exe').toLowerCase() ||
      !/^omnicode-[a-z0-9]{12,32}$/.test(instance) ||
      !/^[0-9a-f-]{36}$/.test(boot) ||
      versioned !== undefined ||
      ![machine, packageDigest].every((v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)) ||
      realpathSync(program) !== program ||
      !lstatSync(program).isFile() ||
      sha(readFileSync(program)) !== launcher
    )
      throw Error('DENIED');
  }
  return { path, manifest: sha(manifest), bridge: sha(bridge) };
}
export async function confirmPowerShell(signal: AbortSignal, panel: DesktopDialog = dialog) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('UNAVAILABLE');
  const ok = await panel(signal, {
    engine: true,
    message:
      '切换到内置 Windows PowerShell？所有项目将使用随包的隔离环境。自动配置会重新绑定，手动范围需要重新保存。不会运行项目命令。',
  });
  return !!ok && !signal.aborted;
}

export async function chooseEngine(signal: AbortSignal, panel: DesktopDialog = dialog, target?: 'wsl2') {
  if (target && (process.platform !== 'win32' || process.arch !== 'x64')) throw Error('UNAVAILABLE');
  const input = await panel(signal, undefined, true);
  if (!input || signal.aborted) return;
  const selection = pendingDirectory(input, Date.now());
  let original: string;
  try {
    const registration = engineRegistration(selection.path);
    if (target && !('bridge' in registration && registration.bridge)) throw Error('INVALID');
    original = JSON.stringify(registration);
  } catch {
    throw Error('INVALID');
  }
  const confirmed = await panel(signal, {
    engine: true,
    message: [
      target
        ? '使用此专用 WSL2 环境的 Bash？请勿选择普通发行版、项目或下载目录。'
        : '仅选择由你安装并核验的专用隔离环境。不要选择项目或下载目录。',
      selection.path,
      '',
      target
        ? '所有项目将使用这个工具链。自动配置会重新绑定，手动范围需要重新保存。不会立即运行工具。'
        : '此目录指定本机启动程序和工具链。所有项目可使用此配置，切换会使已绑定的项目需要重新确认。不会立即运行工具。',
    ].join('\n'),
  });
  if (!confirmed || signal.aborted) return;
  const check = selection.confirm(selection.code, Date.now());
  return {
    path: selection.path,
    read() {
      check(selection.path);
      if (signal.aborted || JSON.stringify(engineRegistration(selection.path)) !== original)
        throw Error('CONFLICT');
      return original;
    },
  };
}

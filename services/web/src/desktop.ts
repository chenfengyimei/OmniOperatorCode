// Local launcher only. Neither the target nor the executable comes from a
// web request. Only a private launch document can open the workbench.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstatSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

type Env = Readonly<Record<string, string | undefined>>;
type Target = { file: string; app: boolean };

/**
 * Browser launch is a GUI handoff. Keep the child detached from the CLI and
 * explicitly hide a Windows console when the selected browser is started from
 * a terminal-backed launcher. The packaged Electron shell does not use this
 * path, but the source launcher must have the same no-console behavior.
 */
export function desktopSpawnOptions(platform = process.platform) {
  return {
    stdio: 'ignore' as const,
    detached: true,
    shell: false as const,
    windowsHide: platform === 'win32',
  };
}

export function desktopTarget(
  platform: string,
  interactive: boolean,
  desktop: boolean,
  env: Env,
  available: (path: string) => boolean,
): Target | undefined {
  if (!interactive || env['SSH_CONNECTION'] || env['SSH_CLIENT'] || env['SSH_TTY'] || env['CI']) return;
  let normal: string;
  let apps: string[];
  if (platform === 'darwin') {
    normal = '/usr/bin/open';
    apps = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ];
  } else if (platform === 'win32' && /^[a-z]:\\Windows$/i.test(env['SystemRoot'] ?? '')) {
    normal = env['SystemRoot'] + '\\explorer.exe';
    const drive = normal.slice(0, 2);
    apps = [
      drive + '\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      drive + '\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      drive + '\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    ];
  } else if (platform === 'linux' && (env['WAYLAND_DISPLAY'] || env['DISPLAY'])) {
    normal = '/usr/bin/xdg-open';
    apps = ['/opt/google/chrome/chrome', '/usr/bin/chromium', '/opt/microsoft/msedge/msedge'];
  } else return;
  const app = desktop && apps.find(available);
  if (app) return { file: app, app: true };
  return available(normal) ? { file: normal, app: false } : undefined;
}

export function localTarget(desktop: boolean) {
  return desktopTarget(
    process.platform,
    !!process.stdin.isTTY && !!process.stdout.isTTY,
    desktop,
    process.env,
    (path) => lstatSync(path, { throwIfNoEntry: false })?.isFile() === true,
  );
}

export function launchDocument(origin: string, token: string) {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin) || !/^[0-9a-f]{64}$/.test(token))
    throw Error('INVALID');
  const nonce = randomBytes(16).toString('base64');
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="referrer" content="no-referrer">' +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; script-src 'nonce-${nonce}'; form-action ${origin}/launch">` +
    '<title>OmniOperatorCode</title></head><body>正在连接本机工作台…' +
    `<form action="${origin}/launch" method="post" autocomplete="off">` +
    `<input type="hidden" name="launch" value="${token}" autocomplete="off"></form>` +
    `<script nonce="${nonce}">document.forms[0].submit()</script></body></html>`
  );
}

export function prepareWindow(
  path: string,
  origin: string,
  prepare: (cleanup: () => void) => { token: string; cancel: () => void },
  output: (message: string) => void,
) {
  let created = false;
  const grant = prepare(() => {
    if (created) {
      try {
        rmSync(path, { force: true });
      } catch {
        output('本次打开凭据已失效，但临时入口文件未能移除。请核对本机档案权限。');
      }
      created = false;
    }
  });
  try {
    writeFileSync(path, launchDocument(origin, grant.token), { flag: 'wx', mode: 0o600 });
    created = true;
    setTimeout(grant.cancel, 90000).unref();
    return grant.cancel;
  } catch {
    grant.cancel();
    throw Error('UNAVAILABLE');
  }
}

export async function openWindow(target: Target | undefined, path: string) {
  const file = lstatSync(path);
  if (
    !file.isFile() ||
    file.nlink !== 1 ||
    file.size > 2048 ||
    (process.platform !== 'win32' && (file.uid !== process.getuid?.() || file.mode & 0o077))
  )
    throw Error('DENIED');
  if (!target) return false;
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    'HOME',
    'USER',
    'LOGNAME',
    'LANG',
    'TMPDIR',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XAUTHORITY',
    'XDG_RUNTIME_DIR',
    'XDG_CURRENT_DESKTOP',
    'DBUS_SESSION_BUS_ADDRESS',
    'SystemRoot',
    'WINDIR',
    'APPDATA',
    'LOCALAPPDATA',
    'TEMP',
    'TMP',
    'USERPROFILE',
  ])
    if (process.env[key]) env[key] = process.env[key];
  if (process.platform !== 'win32') env['PATH'] = '/usr/bin:/bin';
  return new Promise<boolean>((resolve) => {
    const child = spawn(target.file, [target.app ? '--app=' + pathToFileURL(path).href : path], {
      env,
      cwd: process.platform === 'win32' ? (env['SystemRoot'] ?? '/') : '/',
      ...desktopSpawnOptions(),
    });
    child.once('error', () => resolve(false));
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });
}

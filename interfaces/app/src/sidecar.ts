import { spawn } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { app, dialog } from 'electron';

export type Launch = { file: string; origin: string; instance: string; build: string; owned: boolean };
const dev = resolve(app.getAppPath(), '../..');
export const kit = join(process.resourcesPath, 'product');
const packages = join(kit, 'lib', 'node_modules', '@omnioperator');
export const assets = app.isPackaged
  ? join(packages, 'omnicode/dist/web')
  : join(dev, 'interfaces/cli/dist/web');
const entry = app.isPackaged
  ? join(packages, 'web-gateway/dist/app-entry.js')
  : join(dev, 'services/web/dist/app-entry.js');
export const webBuild = JSON.parse(readFileSync(join(assets, 'manifest.json'), 'utf8')).build as string;

function checked(value: Launch) {
  const stat = lstatSync(value.file);
  if (
    !isAbsolute(value.file) ||
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > 2048 ||
    (process.platform !== 'win32' && (stat.uid !== process.getuid?.() || stat.mode & 0o077)) ||
    !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(value.origin) ||
    new URL(value.origin).origin !== value.origin ||
    !/^[a-f0-9-]{36}$/.test(value.instance) ||
    value.build !== webBuild ||
    !/^[0-9a-f]{64}$/.test(webBuild)
  )
    throw Error('VERSION');
  return value;
}

export async function choose(engine = false) {
  const result = await dialog.showOpenDialog({
    title: engine ? '选择已安装的隔离环境目录' : '选择项目文件夹',
    properties: engine ? ['openDirectory'] : ['openDirectory', 'createDirectory'],
  });
  return result.canceled ? undefined : result.filePaths[0];
}

export function sidecar(path: string | undefined, lost: () => void, invalidated: () => void) {
  const execPath = app.isPackaged
    ? join(kit, 'bin', process.platform === 'win32' ? 'node.exe' : 'node')
    : process.env['OMNICODE_DEVELOPMENT_NODE'];
  if (!execPath || !isAbsolute(execPath) || (path && !isAbsolute(path))) throw Error('INVALID');
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    'HOME',
    'USER',
    'LANG',
    'LOGNAME',
    'TMPDIR',
    'TMP',
    'TEMP',
    'SystemRoot',
    'WINDIR',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'XDG_STATE_HOME',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XAUTHORITY',
    'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS',
    'XDG_CURRENT_DESKTOP',
    'OMNICODE_HOME',
    'OMNICODE_AUTO_BUILD',
    'CI',
  ]) {
    if (app.isPackaged && key === 'CI') continue;
    if (process.env[key]) env[key] = process.env[key];
  }
  // The packaged shell disables Electron-as-Node. Run only the pinned product binary.
  const child = spawn(execPath, path ? [entry, path] : [entry], {
    env,
    cwd: app.getPath('userData'),
    shell: false,
    // Keep the sidecar independent from Electron. On Windows this also
    // prevents the pinned Node runtime from inheriting a terminal window.
    detached: process.platform === 'win32',
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  let closed = false,
    active = false;
  const ready = new Promise<Launch>((resolve, reject) => {
    child.on('message', async (value: Launch & { type: string; id: string; code: string; path: string }) => {
      if (closed) return;
      try {
        if (value.type === 'invalidated') return invalidated();
        if (value.type === 'stopping' && active) {
          active = false;
          lost();
          return;
        }
        if (active && (value.type === 'failure' || value.type === 'ready')) return;
        if (value.type === 'failure') throw Error(value.code);
        if (value.type === 'ready') {
          const grant = checked(value);
          active = true;
          resolve(grant);
          return;
        }
        // Only the trusted gateway owns this IPC channel. A project change
        // after startup still needs its own native user confirmation.
        if (!/^[0-9a-f-]{36}$/.test(value.id)) throw Error('INVALID');
        let answer: string | boolean | undefined;
        if (value.type === 'choose' || value.type === 'chooseEngine') {
          answer = await choose(value.type === 'chooseEngine');
        } else {
          const question = new Map([
            ['confirm', ['信任这个项目文件夹？', '信任并打开']],
            ['trust', ['信任并打开项目？', '信任并打开']],
            ['engine', ['为所有项目切换隔离环境？', '注册环境']],
            ['browser', ['允许这个浏览器连接？', '允许连接']],
            ['show', ['当前工作目录', '完成']],
          ]).get(value.type);
          if (!question || typeof value.path !== 'string') throw Error('INVALID');
          const show = value.type === 'show';
          const result = await dialog.showMessageBox({
            type: show ? 'info' : 'question',
            title: 'OmniOperatorCode',
            message: question[0] ?? '',
            detail:
              value.path +
              (value.type === 'confirm'
                ? '\n\n信任后允许本机索引、使用全局模型，并在以后启动时恢复。请只打开可信项目。'
                : ''),
            buttons: show ? ['完成'] : ['取消', question[1] ?? '确认'],
            defaultId: 0,
            cancelId: 0,
          });
          answer = show || result.response === 1;
        }
        if (!closed && child.connected) child.send({ id: value.id, answer: answer ?? null });
      } catch (error) {
        if (active && !closed && child.connected) child.send({ id: value.id, answer: null });
        else reject(error);
      }
    });
    child.once('error', reject);
    child.once('exit', () => {
      if (!closed && active) lost();
      reject(Error('UNAVAILABLE'));
    });
  });
  return {
    ready,
    async close() {
      closed = true;
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
      const stopped = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      if (child.connected) child.disconnect();
      const timer = setTimeout(() => child.kill(), 3500);
      await stopped;
      clearTimeout(timer);
    },
  };
}

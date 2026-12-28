import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, dialog, shell, type BrowserWindow } from 'electron';
import { updateStore, type Installation } from './updates.js';

export const dataDirectory = () =>
  process.env['OMNICODE_HOME']
    ? join(process.env['OMNICODE_HOME'], 'desktop')
    : join(app.getPath('appData'), 'OmniOperatorCode Desktop');

function installedStore() {
  if (!app.isPackaged) return;
  const { updates } = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')) as {
    updates?: Installation;
  };
  if (!updates) return;
  if (
    updates.platform !== process.platform + '-' + process.arch ||
    updates.version !== app.getVersion() ||
    updates.electron !== process.versions.electron
  )
    throw Error('VERSION');
  return updateStore(dataDirectory(), updates);
}

const info = (message: string, detail = '') =>
  dialog.showMessageBox({ type: 'info', title: 'OmniOperatorCode', message, detail });
async function confirm(message: string, detail: string, action: string) {
  const result = await dialog.showMessageBox({
    type: 'question',
    title: 'OmniOperatorCode',
    message,
    detail,
    buttons: ['取消', action],
    defaultId: 0,
    cancelId: 0,
  });
  return result.response === 1;
}

async function handOff(store: ReturnType<typeof updateStore>, rollback: boolean, failed = false) {
  const direction = rollback ? 'rollback' : 'install';
  const candidate = await store.installer(direction);
  if (!candidate) {
    await info(rollback ? '没有可用的上一版本。' : '还没有已验证的更新。');
    return;
  }
  const linux = process.platform === 'linux';
  const action = linux ? '显示安装包' : '打开安装包';
  const proceed = await confirm(
    (failed ? '新版启动检查没有通过。' : '') + (rollback ? '回退到 ' : '安装 ') + candidate.version + '？',
    '应用将退出。请先保存草稿。项目、会话和后台任务会保留。' +
      (linux ? '在文件管理器中将已验证的 AppImage 复制到应用目录后打开。' : '请按系统提示完成安装。'),
    action,
  );
  if (!proceed) return;
  const checked = await store.installer(direction);
  if (!checked || checked.path !== candidate.path) throw Error('INTEGRITY');
  if (linux) shell.showItemInFolder(checked.path);
  else if (await shell.openPath(checked.path)) throw Error('OPEN');
  app.quit();
}

function problem(error: unknown) {
  const code = error instanceof Error ? error.message : '';
  if (code === 'RECOVER') return '新版尚未通过启动检查。请先连接工作台或回退上一版本。';
  if (code === 'OPEN') return '系统无法打开安装程序。请检查安装权限。';
  if (['SIGNATURE', 'SIZE', 'INTEGRITY', 'INVALID', 'VERSION'].includes(code))
    return '更新签名、版本或文件校验失败。已停止安装。';
  return '更新不可用。请检查网络、磁盘空间和更新目录权限。';
}

// Called by the signed bootstrap even if the product kit cannot be loaded.
export async function recoverDamagedInstallation() {
  try {
    const store = installedStore();
    if (store && (await store.installer('rollback'))) {
      await handOff(store, true, true);
      return;
    }
  } catch {
    /* The installed product and recovery archive must verify independently. */
  }
  dialog.showErrorBox('OmniOperatorCode', '工作台文件不完整或已损坏。请重新安装经过验证的候选包。');
}

export function nativeUpdates(current: () => BrowserWindow | undefined) {
  let store: ReturnType<typeof installedStore>;
  let reported = false;
  let checking = false,
    active = false;
  let timer: NodeJS.Timeout | undefined;
  const lifetime = new AbortController();
  const progress = (value: number) => {
    const window = current();
    if (window && !window.isDestroyed()) window.setProgressBar(value);
  };
  async function invoke(action: 'check' | 'rollback' | 'install' | 'recover') {
    if (active || lifetime.signal.aborted) return;
    active = true;
    try {
      if (!store) {
        await info('当前版本 ' + app.getVersion(), '此构建未配置受信更新源，不会联网检查或自动安装。');
        return;
      }
      if (action !== 'check') return await handOff(store, action !== 'install', action === 'recover');
      progress(2);
      const next = await store.prepare(
        lifetime.signal,
        (version, bytes) =>
          confirm(
            '发现新版本 ' + version,
            '先保存当前版本，再下载并验证新版。最多需要 ' +
              Math.ceil(bytes / 1024 ** 2) +
              ' MiB。安装前会再次询问。',
            '下载',
          ),
        progress,
      );
      progress(-1);
      if (next === 'cancelled') return;
      if (!next) await info('已是最新版本 ' + app.getVersion());
      else await handOff(store, false);
    } catch (error) {
      if (!lifetime.signal.aborted) await info(problem(error));
    } finally {
      active = false;
      progress(-1);
    }
  }
  async function finish(healthy: boolean) {
    if (!checking) return;
    checking = !healthy;
    clearTimeout(timer);
    try {
      store?.complete(healthy);
    } catch {
      console.error('Update health record unavailable');
    }
    if (!healthy && !reported) {
      reported = true;
      await invoke('recover');
    }
  }
  return {
    begin() {
      try {
        store = installedStore();
        const state = store?.begin();
        if (state === 'checking' || state === 'failed') {
          checking = true;
          if (state === 'failed') {
            reported = true;
            void invoke('recover');
          }
        }
      } catch {
        console.error('Update recovery unavailable');
      }
    },
    displayed(online: boolean) {
      if (!checking) return;
      if (!online) void finish(false);
      else if (!timer) timer = setTimeout(() => void finish(false), 60000);
    },
    healthy() {
      void finish(true);
    },
    failed() {
      return finish(false);
    },
    stop() {
      clearTimeout(timer);
      lifetime.abort();
    },
    menu(): Electron.MenuItemConstructorOptions[] {
      return [
        { label: '检查更新…', click: () => void invoke('check') },
        { label: '安装已下载的更新…', enabled: !!store, click: () => void invoke('install') },
        { label: '回退到上一版本…', enabled: !!store, click: () => void invoke('rollback') },
      ];
    },
  };
}

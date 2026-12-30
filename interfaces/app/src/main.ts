import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  type IpcMainInvokeEvent,
  ipcMain,
  Menu,
  nativeImage,
  shell,
  Tray,
} from 'electron';
import { historyCache } from './cache.js';
import { capabilities, focus, handleHostRequest } from './host.js';
import { dataDirectory, nativeUpdates } from './installer.js';
import { offlineURL, serveCache } from './offline.js';
import { type Launch, sidecar, webBuild } from './sidecar.js';

const title = 'OmniOperatorCode';
const data = dataDirectory();
mkdirSync(data, { recursive: true, mode: 0o700 });
app.setPath('userData', data);
app.setPath('sessionData', data);
app.setName(title);
// The AppImage launcher can append --no-sandbox when unshare is unavailable.
// Never inherit that fallback, even if Chromium then cannot start.
if (process.platform === 'linux') app.commandLine.removeSwitch('no-sandbox');
app.enableSandbox();
const history = historyCache(data, webBuild);

let window: BrowserWindow | undefined;
const updates = nativeUpdates(() => window);
let service: ReturnType<typeof sidecar> | undefined;
let launch: Launch | undefined;
let quitting = false,
  opening = false,
  sequence = 0;
let tray: Tray | undefined;
function trustedPage(raw: string) {
  if (!launch) return raw === offlineURL;
  const url = new URL(raw);
  return (
    url.origin === launch.origin &&
    !url.username &&
    !url.password &&
    !url.search &&
    ['/', '/launch'].includes(url.pathname)
  );
}
function sender(event: IpcMainInvokeEvent) {
  const current = window;
  if (
    !current ||
    current.isDestroyed() ||
    event.sender !== current.webContents ||
    event.senderFrame !== event.sender.mainFrame ||
    !trustedPage(event.senderFrame.url)
  )
    throw Error('DENIED');
  return current;
}
function send(state: string) {
  if (!window || window.isDestroyed() || !trustedPage(window.webContents.getURL())) return;
  window.webContents.send('app-host.event', {
    protocol: 'app-host.v1',
    version: '1.0.0',
    sequence: ++sequence,
    topic: state === 'projects' ? 'window.changed' : 'connection.changed',
    value: { state },
  });
}
function external(raw: string) {
  try {
    const link = new URL(raw);
    if (
      !['https:', 'http:'].includes(link.protocol) ||
      link.username ||
      link.password ||
      raw.length > 4096 ||
      link.origin === launch?.origin
    )
      return;
    void shell.openExternal(link.href).catch(() => {});
  } catch {
    /* Only valid HTTP(S) links may leave this window. */
  }
}

async function display(grant?: Launch) {
  launch = grant;
  const doc = grant ? pathToFileURL(grant.file).href : offlineURL;
  const previous = window;
  const current = new BrowserWindow({
    title,
    width: 1440,
    height: 920,
    minWidth: 460,
    minHeight: 480,
    backgroundColor: '#f9f7f6',
    show: false,
    webPreferences: {
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      partition: 'omni-' + randomUUID(),
      devTools: !app.isPackaged,
    },
  });
  window = current;
  previous?.destroy();
  const contents = current.webContents;
  const session = contents.session;
  if (!grant) serveCache(session);
  session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  session.setPermissionCheckHandler(() => false);
  session.on('will-download', (event) => event.preventDefault());
  session.webRequest.onBeforeRequest((details, respond) => {
    const url = new URL(details.url);
    const allowed =
      launch === grant &&
      (details.url === doc ||
        (!grant && details.url.startsWith(offlineURL + 'assets/')) ||
        (grant !== undefined &&
          url.origin === grant.origin &&
          !url.username &&
          !url.password &&
          (details.resourceType !== 'mainFrame' || trustedPage(details.url))));
    respond({ cancel: !allowed });
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.on('will-navigate', (event, raw) => {
    if (grant && contents.getURL() === doc && raw === grant.origin + '/launch') return;
    event.preventDefault();
  });
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (grant && trustedPage(contents.getURL()) && current.isFocused()) external(url);
    return { action: 'deny' };
  });
  contents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) sequence = 0;
  });
  current.on('close', (event) => {
    if (!quitting && tray) {
      event.preventDefault();
      current.hide();
    }
  });
  current.on('closed', () => {
    if (window === current) window = undefined;
  });
  current.once('ready-to-show', () => focus(current));
  // loadFile re-encodes the path differently for short Windows names
  // (RUNNER~1) and literal percent escapes. Navigate to the exact URL
  // pinned by the request and navigation guards above.
  await current.loadURL(doc);
  updates.displayed(!!grant);
}

async function start(directory?: string) {
  if (quitting || opening) return;
  opening = true;
  try {
    const child = sidecar(
      directory,
      () => {
        if (service !== child || quitting) return;
        send('offline');
        launch = undefined;
        service = undefined;
        void display().catch(() => dialog.showErrorBox(title, '离线工作台加载失败。'));
      },
      () => {
        history.clear();
        send('locked');
      },
    );
    service = child;
    const grant = await child.ready;
    if (quitting || service !== child) return;
    await display(grant);
  } catch (error) {
    await service?.close();
    service = undefined;
    if (quitting) return;
    const code = error instanceof Error ? error.message : 'UNAVAILABLE';
    if (code !== 'CANCELLED') await updates.failed();
    if (code !== 'CANCELLED')
      console.error(
        'Desktop startup failed',
        ['UNAVAILABLE', 'VERSION', 'DENIED', 'CONFLICT', 'INVALID'].includes(code) ? code : 'UNKNOWN',
      );
    if (code === 'UNAVAILABLE' || code === 'CONFLICT') {
      await display();
      return;
    }
    if (code !== 'CANCELLED')
      dialog.showErrorBox(
        '无法打开工作台',
        code === 'VERSION'
          ? '无法验证工作台版本。请重新打开应用，若仍有问题，请检查安装包是否完整。'
          : '连接本机工作台失败，请检查项目目录和权限。',
      );
    if (!window) app.quit();
  } finally {
    opening = false;
  }
}
function show() {
  if (window) focus(window);
  else void start();
}
async function reopen(path?: string) {
  if (opening || quitting) return;
  if (window && launch && service) {
    window.webContents.reload();
    return;
  }
  const old = service;
  service = undefined;
  launch = undefined;
  await old?.close();
  await start(path);
}
function installMenu() {
  const pick = () => {
    show();
    send('projects');
  };
  const menu: Electron.MenuItemConstructorOptions[] = [
    { label: '显示工作台', accelerator: 'CmdOrCtrl+Shift+O', click: show },
    { label: '打开项目…', accelerator: 'CmdOrCtrl+O', click: () => void pick() },
    { label: '重新连接', accelerator: 'CmdOrCtrl+Shift+R', click: () => void reopen() },
    {
      label: '清除离线记录',
      click: () => {
        history.clear();
        if (!launch) window?.webContents.reload();
      },
    },
    { type: 'separator' },
    ...updates.menu(),
    { type: 'separator' },
    { label: '退出', role: 'quit', accelerator: 'CmdOrCtrl+Q' },
  ];
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: title, submenu: menu },
      { role: 'editMenu' },
      {
        label: '视图',
        submenu: [
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
        ],
      },
      { role: 'windowMenu' },
    ]),
  );
  const icon = nativeImage
    .createFromPath(join(app.getAppPath(), 'icon.png'))
    .resize({ width: 18, height: 18 });
  if (!icon.isEmpty()) {
    tray = new Tray(icon);
    tray.setToolTip(title);
    tray.setContextMenu(Menu.buildFromTemplate(menu));
    tray.on('click', show);
  }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', show);
  app.on('activate', () => {
    if (app.isReady()) show();
  });
  app.on('window-all-closed', () => {
    if (!tray && !opening) app.quit();
  });
  app.on('before-quit', (event) => {
    if (quitting) return;
    quitting = true;
    updates.stop();
    tray?.destroy();
    const child = service;
    if (child) {
      event.preventDefault();
      void child.close().finally(() => app.quit());
    }
  });
  void app
    .whenReady()
    .then(() => {
      ipcMain.handle('app-host.capabilities', (event) => capabilities(webBuild, String(sender(event).id)));
      ipcMain.handle('app-host.request', (event, raw) => {
        const result = handleHostRequest(raw, sender(event), !!launch, history, () => void reopen());
        // Acknowledged layout/history data requires a working, paired WB session.
        if (launch && result.ok && raw.capability === 'cache' && raw.action === 'remember') updates.healthy();
        return result;
      });
      updates.begin();
      installMenu();
      return start();
    })
    .catch(async () => {
      await updates.failed();
      console.error('Desktop initialization failed');
      dialog.showErrorBox(title, '无法初始化桌面工作台，请检查安装文件与本机档案权限。');
      app.quit();
    });
}

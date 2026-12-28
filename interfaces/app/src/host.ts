import {
  appHostError,
  type AppHostCapabilities,
  type AppHostRequest,
  type AppHostResponse,
  validateAppHostRequest,
} from '@omnioperator/protocols/app-host-v1';
import { type BrowserWindow, clipboard, Notification } from 'electron';

export function capabilities(appBuild: string, windowId: string): AppHostCapabilities {
  const platform = process.platform;
  return {
    protocol: '1.0.0',
    platform: platform === 'darwin' || platform === 'win32' || platform === 'linux' ? platform : 'unknown',
    hostBuild: process.versions.electron,
    appBuild,
    windowId,
    capabilities: [
      'window',
      'clipboard',
      'file-dialog',
      'menu',
      'shortcut',
      'tray',
      'external-link',
      'diagnostics',
      'cache',
      ...(Notification.isSupported() ? ['notifications' as const] : []),
    ],
  };
}

let lastNotice = 0;
export function focus(window: BrowserWindow) {
  if (window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
export function handleHostRequest(
  raw: unknown,
  window: BrowserWindow,
  online: boolean,
  cache: ReturnType<typeof import('./cache.js').historyCache>,
  reconnect: () => void,
): AppHostResponse {
  let request: AppHostRequest;
  const base = { protocol: 'app-host.v1', version: '1.0.0' } as const;
  try {
    request = validateAppHostRequest(raw);
  } catch (error) {
    return {
      ...base,
      id: 'invalid',
      ok: false,
      error: appHostError(error instanceof Error && error.message === 'VERSION' ? 'VERSION' : 'INVALID'),
    };
  }
  const header = { ...base, id: request.id };
  const ok = (value: unknown): AppHostResponse => ({ ...header, ok: true, value });
  switch (request.capability) {
    case 'cache':
      if (request.action === 'clear') {
        cache.clear();
        return ok({ cleared: true });
      }
      if (!online && request.action === 'read') return ok(cache.get());
      if (online && request.action === 'remember') {
        cache.remember(request.args['view']);
        return ok({ saved: true });
      }
      break;
    case 'window':
      if (request.action === 'reconnect') {
        if (online) break;
        setImmediate(reconnect);
        return ok({ starting: true });
      }
      if (request.action === 'focus') focus(window);
      if (request.action === 'minimize') window.minimize();
      if (request.action === 'maximize') {
        if (window.isMaximized()) window.unmaximize();
        else window.maximize();
      }
      if (request.action === 'close') window.hide();
      return ok({ visible: window.isVisible() });
    case 'clipboard':
      if (!window.isFocused()) break;
      clipboard.writeText(String(request.args['text']));
      return ok({ written: true });
    case 'notifications': {
      if (!online || !Notification.isSupported() || window.isFocused() || Date.now() - lastNotice < 10000)
        break;
      lastNotice = Date.now();
      const notice = new Notification({ title: 'OmniOperatorCode', body: '工作台有需要你处理的请求。' });
      notice.once('click', () => focus(window));
      notice.show();
      return ok({ shown: true });
    }
    case 'diagnostics':
      return ok({ platform: process.platform, electron: process.versions.electron, online });
  }
  return { ...header, ok: false, error: appHostError('DENIED') };
}

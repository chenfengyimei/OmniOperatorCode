const electron = require('electron') as typeof import('electron');
const { contextBridge, ipcRenderer } = electron;
import type {
  AppHostCapabilities,
  AppHostEvent,
  AppHostRequest,
  AppHostResponse,
} from '@omnioperator/protocols/app-host-v1';

const api = Object.freeze({
  capabilities(): Promise<AppHostCapabilities> {
    return ipcRenderer.invoke('app-host.capabilities');
  },
  invoke(request: AppHostRequest): Promise<AppHostResponse> {
    return ipcRenderer.invoke('app-host.request', request);
  },
  onEvent(listener: (event: AppHostEvent) => void) {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
      if (value && typeof value === 'object') listener(value as AppHostEvent);
    };
    ipcRenderer.on('app-host.event', handler);
    return () => ipcRenderer.removeListener('app-host.event', handler);
  },
});

if (
  process.sandboxed &&
  process.isMainFrame &&
  ((location.protocol === 'http:' && location.hostname === '127.0.0.1') ||
    location.href === 'omni-cache://local/')
)
  contextBridge.exposeInMainWorld('omniHost', api);

export type OmniHostApi = typeof api;

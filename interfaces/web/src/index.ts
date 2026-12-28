import { mountWorkbench } from '@omnioperator/workbench-ui';
import { connectHost, type NativeBridge } from '@omnioperator/workbench-client';
import { BrowserPending } from './browser-access.ts';
import { start, manualPairing, nativePairing } from './channel.js';

async function mount(root: HTMLElement) {
  const api = (window as Window & { omniHost?: NativeBridge }).omniHost;
  const host =
    api &&
    (await connectHost(
      api,
      document.querySelector<HTMLMetaElement>('meta[name=workbench]')?.content ?? '',
      () => crypto.randomUUID(),
    ));
  if (host) {
    const controller = new AbortController();
    window.addEventListener('pagehide', () => controller.abort(), { once: true });
    void host.client.observeHost(controller.signal).catch(() => controller.abort());
  }
  mountWorkbench(root, {
    ...(host && {
      onProjects: (open: () => void) =>
        host.client.subscribe((event) => {
          if (event.topic === 'window.changed' && (event.value as { state?: string })?.state === 'projects')
            open();
        }),
    }),
    start,
    manualPairing,
    nativePairing,
    watchPending: (error, retry) => (error instanceof BrowserPending ? error.watch(retry) : undefined),
    writeText: async (text) => {
      if (host) await host.client.hostInvoke('clipboard', 'writeText', { text });
      else await navigator.clipboard.writeText(text);
    },
    ...(host?.capabilities.capabilities.includes('notifications') && {
      notify: async (reason: 'approval' | 'decision') => {
        await host.client.hostInvoke('notifications', 'show', { reason });
      },
    }),
  });
}
const root = document.getElementById('root');
if (root)
  void mount(root).catch(() => {
    root.textContent = '无法核对桌面工作台版本，请重新打开应用。';
  });

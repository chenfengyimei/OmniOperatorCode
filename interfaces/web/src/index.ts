import { mountWorkbench } from '@omnioperator/workbench-ui';
import { BrowserPending } from './browser-access.ts';
import { start, manualPairing, nativePairing } from './channel.js';
const root = document.getElementById('root');
if (root)
  mountWorkbench(root, {
    start,
    manualPairing,
    nativePairing,
    watchPending: (error, retry) => (error instanceof BrowserPending ? error.watch(retry) : undefined),
    writeText: async (text) => navigator.clipboard.writeText(text),
  });

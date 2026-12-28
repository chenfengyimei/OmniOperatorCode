import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../interfaces/app/package.json', import.meta.url));
const app = fileURLToPath(new URL('../interfaces/app/', import.meta.url));
const child = spawn(require('electron'), [app], {
  // The desktop app is a GUI process. Do not create or keep a terminal window
  // merely because the developer launched it from a shell. Diagnostics remain
  // available through the app's own failure dialog and desktop logs.
  stdio: 'ignore',
  windowsHide: true,
  detached: false,
  env: { ...process.env, OMNICODE_DEVELOPMENT_NODE: process.execPath },
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});

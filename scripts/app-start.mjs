import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../interfaces/app/package.json', import.meta.url));
const app = fileURLToPath(new URL('../interfaces/app/', import.meta.url));
const child = spawn(require('electron'), [app], {
  stdio: 'inherit',
  env: { ...process.env, OMNICODE_DEVELOPMENT_NODE: process.execPath },
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});

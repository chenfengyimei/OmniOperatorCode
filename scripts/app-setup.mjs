// Deliberate developer-only download. Normal installs, tests and CI do not run lifecycle scripts.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const require = createRequire(new URL('../interfaces/app/package.json', import.meta.url));
execFileSync(process.execPath, [join(require.resolve('electron/package.json'), '..', 'install.js')], {
  stdio: 'inherit',
});

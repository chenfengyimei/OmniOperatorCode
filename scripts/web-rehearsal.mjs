import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';

assert(process.argv.length === 3, 'Expected verified, unpacked package for this machine');
const kit = realpathSync(process.argv[2]);
const node = join(kit, 'bin', process.platform === 'win32' ? 'node.exe' : 'node');
const env = { ...process.env };
for (const key of [
  'OPENCODE_GO_API_KEY',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNI_CONTAINER_FIXTURE',
  'NODE_OPTIONS',
  'NODE_PATH',
  'OMNICODE_HOME',
])
  delete env[key];
function run(program, ...args) {
  execFileSync(program, args, { stdio: 'inherit', windowsHide: true, env, timeout: 120000 });
}
run(node, join(kit, 'verify.mjs'));
run(node, join(kit, 'verify-web.mjs'));
run(node, 'scripts/web-startup.mjs', kit);
run(process.execPath, 'scripts/product-backpressure.test.mjs', kit);
run(process.execPath, 'scripts/product-install.test.mjs', kit, '--interrupt-upgrade');
console.log('Local verification, web, backpressure, upgrade, rollback and uninstall checks passed');

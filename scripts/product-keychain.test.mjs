// The runner is disposable. Never change the user's default keychain on a developer machine.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { credential, provision } from '../services/daemon/dist/vault.js';
const env = process.env;
assert(
  process.platform === 'darwin' &&
    env.GITHUB_ACTIONS === 'true' &&
    env.OMNI_RUNNER_KIND === 'github-hosted' &&
    env.RUNNER_TEMP &&
    env.GITHUB_REF === 'refs/heads/main',
);
const home = mkdtempSync(join(env.RUNNER_TEMP, 'private-vault-'));
const store = join(home, 'test.keychain-db');
const random = () => randomBytes(24).toString('hex');
const security = (args, input = '') => {
  const result = spawnSync('/usr/bin/security', args, { input, encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, 'Keychain command failed');
  return result.stdout.trim();
};
assert(/^\/[a-zA-Z0-9._/-]+$/.test(store));
const getDefault = () => security(['default-keychain', '-d', 'user']).replaceAll('"', '');
const original = getDefault();
let created = false;
try {
  const pass = random();
  security(
    ['-i'],
    'create-keychain -p ' + pass + ' ' + store + '\nunlock-keychain -p ' + pass + ' ' + store + '\n',
  );
  created = true;
  security(['default-keychain', '-d', 'user', '-s', store]);
  assert.equal(getDefault(), store);
  for (let i = 0; i < 2; i++) {
    const value = random();
    assert(provision(home, 'set', value).configured);
    assert(!readFileSync(join(home, 'go.vault'), 'utf8').includes(value));
    assert(credential(home) === value, 'Keychain round trip');
  }
  // The host's test profile is pinned to this disposable runner keychain.
  // Interrupt just the child changing the marker. Reopen the actual system
  // item twice, with no secret on argv, in a log or in a profile file.
  const vault = new URL('../services/daemon/dist/vault.js', import.meta.url).href;
  function child(action, value) {
    assert.equal(getDefault(), store);
    const source = `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      import { spawnSync } from 'node:child_process';
      const [home, store, vault, action] = process.argv.slice(1);
      const current = spawnSync('/usr/bin/security',['default-keychain','-d','user'],{encoding:'utf8'});
      if(current.status || current.stdout.trim().replaceAll('"','')!==store)process.exit(5);
      const value = fs.readFileSync(0,'utf8');
      const rename = fs.renameSync;
      fs.renameSync = (from,to) => {
        if(to!==home+'/go.vault')return rename(from,to);
        if(action==='before')process.exit(72);
        rename(from,to);
        process.exit(73);
      };
      syncBuiltinESMExports();
      const { provision, credential } = await import(vault);
      if(action==='read'){
        if(credential(home)!==value)process.exit(6);
      } else {
        provision(home,'set',value);
        process.exit(7);
      }
    `;
    const result = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', source, home, store, vault, action],
      {
        cwd: home,
        input: value,
        encoding: 'utf8',
        timeout: 20000,
        env: { HOME: env.HOME, PATH: '/usr/bin:/bin', LANG: 'C' },
      },
    );
    assert(!String(result.stdout + result.stderr).includes(value));
    assert.equal(result.status, action === 'before' ? 72 : action === 'after' ? 73 : 0);
  }
  for (const point of ['before', 'after']) {
    const value = random();
    child(point, value);
    // Rotation updates the item in place. The original marker remains
    // a reference to that same keychain item even before rename.
    for (let n = 0; n < 2; n++) child('read', value);
    assert(!readFileSync(join(home, 'go.vault'), 'utf8').includes(value));
  }
  assert(!provision(home, 'remove').configured);
  assert(credential(home) === undefined);
  console.log(
    'macOS temporary Keychain provision, rotate with two crash cuts, double reopen and remove passed',
  );
} finally {
  if (created) {
    try {
      security(['default-keychain', '-d', 'user', '-s', original]);
    } finally {
      security(['delete-keychain', store]);
    }
  }
  rmSync(home, { recursive: true, force: true });
}

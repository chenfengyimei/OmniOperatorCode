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
  assert(!provision(home, 'remove').configured);
  assert(credential(home) === undefined);
  console.log('macOS temporary Keychain provision, read, rotate and remove passed');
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

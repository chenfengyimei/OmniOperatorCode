import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guestUpgradeScript, installedGuest } from './product-guest-runtime.mjs';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omni-guest-upgrade-')));
const hash = (s) => createHash('sha256').update(s).digest('hex');
const node = hash('linux-node');
const worker = 'lib/node_modules/@omnioperator/product-host/dist/build-files.js';
const schema = 'lib/node_modules/@omnioperator/rt-contracts/dist/schemas/rt.json';
const browser = 'lib/node_modules/@omnioperator/omnicode/dist/web/assets/main.js';
const target = { 'bin/node': node, [worker]: hash('new'), [schema]: hash('schema') };
const manifest = { name: 'omnicode', platform: 'linux-arm64', node: process.versions.node, files: target };
const archive = join(dir, 'linux.tar.gz');
const copy = join(dir, 'linux-manifest.json');
const existing = { ...target, [worker]: hash('old') };
const pins = {
  'environment/linux.tar.gz': hash('kit'),
  'environment/linux-manifest.json': hash(JSON.stringify(manifest)),
};
const load = (files, overrides = {}) => installedGuest(dir, { ...pins, ...overrides }, files, node);
try {
  for (const bad of ['a', node + '\n', null, node + ' ; exit 0']) {
    assert.throws(() => guestUpgradeScript(bad, node, node));
    assert.throws(() => guestUpgradeScript(node, bad, node));
    assert.throws(() => guestUpgradeScript(node, node, bad));
  }
  if (process.platform === 'linux') verifyPublication();
  writeFileSync(archive, 'kit');
  writeFileSync(copy, JSON.stringify(manifest));
  assert.equal(load({ ...target, [browser]: hash('css'), [worker + '.d.ts']: hash('types') }), undefined);
  for (const files of [
    existing,
    { ...target, [worker + '.old']: hash('retired') },
    { 'bin/node': node, [worker]: target[worker] },
  ]) {
    const upgrade = load(files);
    assert.equal(upgrade.archive, archive);
    assert.equal(upgrade.manifestSha256, pins['environment/linux-manifest.json']);
    assert.equal(upgrade.sha, pins['environment/linux.tar.gz']);
  }
  assert.throws(() => load(existing, { 'environment/linux-manifest.json': hash('other') }));
  for (const stale of [
    { ...manifest, platform: 'linux-x64' },
    { ...manifest, files: { ...target, 'bin/node': hash('other') } },
    { ...manifest, node: '0.0.0' },
  ]) {
    const bytes = JSON.stringify(stale);
    writeFileSync(copy, bytes);
    assert.throws(() => load(existing, { 'environment/linux-manifest.json': hash(bytes) }));
  }
  writeFileSync(copy, JSON.stringify(manifest));
  writeFileSync(archive, 'wrong');
  assert.throws(() => load(existing));
  console.log(
    'Bundled VZ runtime compares code and schemas, skips UI and rejects stale pins, node or archive',
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

function verifyPublication() {
  const original = join(dir, 'omnicode-v2/bin/node');
  const build = join(dir, 'build');
  const shim = '#!/bin/sh\nexec "$TEST_NODE" "$@"\n';
  const pin = hash(shim);
  const cache = join(dir, '.omni-node-' + pin);
  mkdirSync(join(dir, 'omnicode-v2/bin'), { recursive: true });
  mkdirSync(join(build, 'bin'), { recursive: true });
  writeFileSync(original, shim, { mode: 0o700 });
  writeFileSync(join(build, 'bin/node'), shim, { mode: 0o700 });
  function fixture(version, contents = version) {
    const bytes = JSON.stringify({
      ...manifest,
      platform: 'linux-' + process.arch,
      files: { 'bin/node': pin, 'worker.js': hash(version) },
    });
    writeFileSync(join(build, 'manifest.json'), bytes);
    writeFileSync(join(build, 'worker.js'), contents);
    const data = execFileSync('tar', ['-czf', '-', '.'], { cwd: build });
    const script = guestUpgradeScript(hash(data), hash(bytes), pin);
    const kit = join(dir, 'omnicode-v2-' + hash(bytes));
    function run(success, input = data) {
      const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-ec', script], {
        input,
        env: { HOME: dir, PATH: '/usr/bin:/bin', TEST_NODE: process.execPath },
        timeout: 10000,
      });
      assert.ifError(result.error);
      assert.equal(result.status === 0, success, result.stderr.toString());
      assert(!readdirSync(dir).some((p) => p.startsWith('.kit-')));
    }
    return { kit, run, binary: join(kit, 'bin/node') };
  }
  const first = fixture('first');
  first.run(false, Buffer.from('incomplete'));
  assert(!existsSync(first.kit));
  const damaged = fixture('second', 'wrong');
  damaged.run(false);
  assert(!existsSync(damaged.kit) && !existsSync(cache));
  symlinkSync(original, cache);
  first.run(false);
  assert(!existsSync(first.kit));
  rmSync(cache);
  first.run(true);
  first.run(true);
  const second = fixture('second');
  second.run(true);
  assert.equal(statSync(original).nlink, 1);
  assert.equal(statSync(first.binary).ino, statSync(second.binary).ino);
  assert.equal(statSync(first.binary).mode & 0o777, 0o500);
  assert.notEqual(statSync(join(first.kit, 'worker.js')).ino, statSync(join(second.kit, 'worker.js')).ino);
  writeFileSync(join(second.kit, 'worker.js'), 'wrong');
  second.run(false);
  first.run(true);
  chmodSync(cache, 0o700);
  const third = fixture('third');
  third.run(false);
  assert(!existsSync(third.kit));
  console.log('Verified staged guest publication, cleanup, reuse, read-only deduplication and rollback.');
}

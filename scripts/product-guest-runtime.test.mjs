import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installedGuest } from './product-guest-runtime.mjs';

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

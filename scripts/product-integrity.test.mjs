// A tiny synthetic kit exercises the same verifier as install and both self-tests.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { verifyKit } from './product-integrity.mjs';
import { includeRuntimeFile } from './product-runtime-files.mjs';
import './product-runtime-files.test.mjs';
import './product-guest-runtime.test.mjs';
import './product-package-guides.test.mjs';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'oc-integrity-')));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const binary = process.platform === 'win32' ? 'bin/node.exe' : 'bin/node';
const cli = 'lib/node_modules/@omnioperator/omnicode/dist/index.js';
const files = {},
  entries = {};
const manifest = join(root, 'manifest.json');
const m = {
  name: 'omnicode',
  platform: process.platform + '-' + process.arch,
  node: process.versions.node,
  version: '1.0.0',
  compatibility: { protocol: '1.0.0', state: 1, bridge: 2 },
  packages: { '@omnioperator/omnicode': '1.0.0', '@omnioperator/pd-contracts': '1.0.0' },
  files,
  inventory: { version: 1, entries },
};
const save = (value) => {
  writeFileSync(manifest, JSON.stringify(value));
  return sha(readFileSync(manifest));
};
let refused = 0;
function reject(re, expected) {
  assert.throws(() => verifyKit(root, expected), re);
  refused++;
}
try {
  for (const name of [binary, cli, 'license.md']) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), 'fixture', { mode: name === binary ? 0o700 : 0o600 });
    files[name] = sha('fixture');
    entries[name] = [7, name === binary];
  }
  const original = save(m);
  assert.equal(verifyKit(root).id, original);
  for (const name of [
    '../escape',
    '/etc',
    'd:stream',
    'a\\x',
    'bin/./x',
    'con.txt',
    'aux',
    'lib/PrN.sys',
    'bin/lpt2',
    'bad?.js',
    'bad*',
    'bin//x',
    'bin/../x',
    'license.md.',
    'license.md ',
    'bad\nname',
    'BIN/other',
    'LICENSE.MD',
    cli + '/child',
    'manifest.json',
  ]) {
    save({
      ...m,
      files: { ...files, [name]: sha('fixture') },
      inventory: { version: 1, entries: { ...entries, [name]: [7, false] } },
    });
    reject(/kit path/i);
  }
  save({ ...m, inventory: { ...m.inventory, version: 2 } });
  reject(assert.AssertionError);
  save({ ...m, inventory: { ...m.inventory, entries: { ...entries, [binary]: [8, true] } } });
  reject(/size/);
  save({ ...m, inventory: { ...m.inventory, entries: { ...entries, [binary]: [7, true, true] } } });
  reject(/Invalid inventory/);
  const historic = save({ ...m, inventory: undefined });
  reject(/Missing inventory/);
  assert.equal(verifyKit(root, historic).id, historic);
  reject(assert.AssertionError, original);
  writeFileSync(join(root, 'previous.js'), 'extra');
  reject(/Unlisted/, historic);
  rmSync(join(root, 'previous.js'));
  save(m);
  const file = join(root, 'license.md');
  writeFileSync(file, 'another');
  reject(/content/);
  writeFileSync(file, 'fixture');
  const extra = join(root, 'bin', 'unused.js');
  writeFileSync(extra, 'extra');
  reject(/Unlisted/);
  rmSync(extra);
  mkdirSync(extra);
  reject(/Unlisted/);
  rmSync(extra, { recursive: true });
  const report = join(root, 'acceptance-1797300000000.json');
  writeFileSync(report, '{}', { mode: 0o600 });
  assert.equal(verifyKit(root).id, original);
  reject(/Unlisted/, original);
  rmSync(report);
  linkSync(file, report);
  reject(/regular file/);
  rmSync(report);
  if (process.platform !== 'win32') {
    chmodSync(file, 0o622);
    reject(/Unsafe/);
    chmodSync(file, 0o600);
    chmodSync(join(root, binary), 0o600);
    reject(/execute/);
    chmodSync(join(root, binary), 0o700);
    rmSync(file);
    symlinkSync(join(root, cli), file);
    reject(/regular file/);
    rmSync(file);
    writeFileSync(file, 'fixture', { mode: 0o600 });
  }
  assert.equal(verifyKit(root, original).id, original);
  for (const name of [
    'test',
    'tests',
    '__tests__',
    'spec',
    'benchmark',
    'node_modules',
    '.github',
    'code.js.map',
    'eslint.config.js',
  ])
    assert(!includeRuntimeFile(name));
  for (const name of ['LICENSE', 'test-governance', 'index.js', 'index.d.ts', 'package.json'])
    assert(includeRuntimeFile(name));
  console.log(
    'Kit integrity passed · ' + refused + ' refusals, accepted repeat reports and pinned previous version',
  );
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}

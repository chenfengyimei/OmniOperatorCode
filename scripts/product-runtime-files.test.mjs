// Exercise dependency closure without requiring an existing dist/ or an installed guest.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { guestRuntimeChanged, visitRuntime } from './product-runtime-files.mjs';

const root = mkdtempSync(join(tmpdir(), 'omni-kit-runtime-'));
const prefix = 'lib/node_modules/';
const local = prefix + '@omnioperator/';
const sha = (data) => createHash('sha256').update(data).digest('hex');
function write(path, bytes = 'fixture') {
  const file = join(root, 'node_modules', path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
}
try {
  for (const [pkg, deps] of Object.entries({
    omnicode: ['@omnioperator/storage', '@omnioperator/rt-loop'],
    'product-daemon': ['@omnioperator/rt-worker'],
    'product-delivery': ['@omnioperator/product-host'],
    storage: ['external'],
    'rt-loop': ['@omnioperator/rt-budget'],
    'rt-worker': ['@omnioperator/rt-composition', '@omnioperator/rt-loop'],
    'rt-composition': ['@omnioperator/rt-contracts'],
    'rt-budget': [],
    'product-host': [],
    'rt-contracts': [],
  })) {
    const name = '@omnioperator/' + pkg;
    write(
      name + '/package.json',
      JSON.stringify({
        name,
        version: '1.0.0',
        exports: { '.': { types: './src/index.ts', import: './dist/index.js' } },
        dependencies: Object.fromEntries(deps.map((dep) => [dep, '1.0.0'])),
      }),
    );
    write(name + '/src/index.ts');
    write(name + '/dist/index.js');
    write(name + '/dist/index.d.ts');
    write(name + '/dist/index.js.map');
  }
  const paths = [
    'storage/dist/coordination.js',
    'rt-loop/dist/batch.js',
    'rt-budget/dist/continuation-v1.js',
    'product-host/dist/engineering-capacity.js',
    'rt-contracts/dist/schemas/1.0.0/rt01.json',
  ];
  for (const path of paths) {
    write('@omnioperator/' + path);
    write('@omnioperator/' + path.replace('/dist/', '/src/').replace(/\.js$/, '.ts'));
  }
  for (const ext of ['js', 'd.ts', 'json']) write('@omnioperator/storage/dist/removed.' + ext);
  write('@omnioperator/omnicode/dist/web/assets/main.js');
  write('external/package.json', JSON.stringify({ name: 'external', version: '1.0.0' }));
  write('external/index.js');
  write('external/tests/index.js');

  const files = {};
  const { packages, edges } = visitRuntime(root, (name, read) => {
    assert(!Object.hasOwn(files, name));
    const bytes = read();
    if (name === local + 'storage/package.json')
      assert.equal(JSON.parse(bytes).exports['.'].types, './dist/index.d.ts');
    files[name] = sha(bytes);
  });
  assert.equal(packages.size, 11);
  assert(!Object.keys(files).some((name) => name.includes('/removed.')));
  assert.deepEqual(edges.get('@omnioperator/storage'), ['external']);
  assert(!Object.keys(files).some((name) => name.endsWith('.map') || name.includes('/tests/')));
  assert(!guestRuntimeChanged(root, files));
  for (const key of [
    ...paths.map((file) => local + file),
    local + 'rt-worker/dist/index.js',
    local + 'rt-composition/dist/index.js',
    local + 'rt-loop/package.json',
    prefix + 'external/index.js',
  ]) {
    assert(Object.hasOwn(files, key));
    assert(guestRuntimeChanged(root, { ...files, [key]: sha('changed') }), key);
    const missing = { ...files };
    delete missing[key];
    assert(guestRuntimeChanged(root, missing), key);
  }
  assert(guestRuntimeChanged(root, { ...files, [local + 'rt-loop/dist/retired.js']: sha('removed') }));
  for (const path of ['storage/dist/index.d.ts', 'omnicode/dist/web/assets/main.js']) {
    assert(Object.hasOwn(files, local + path));
    assert(!guestRuntimeChanged(root, { ...files, [local + path]: sha('host only') }));
  }
  write('@omnioperator/storage/src/new.ts');
  write('@omnioperator/storage/dist/new.js');
  assert(guestRuntimeChanged(root, files));
  console.log('Guest runtime closure, generated exports, content and membership checks passed');
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}

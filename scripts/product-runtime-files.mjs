// Build input shared by the archive writer and source-only guest synchronization.
// Paths always come from installed dependencies, never from the guest manifest.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

const prefix = 'lib/node_modules/';
const browser = prefix + '@omnioperator/omnicode/dist/web/';

export function includeRuntimeFile(file) {
  return (
    !file.startsWith('.') &&
    !file.endsWith('.map') &&
    !/^(?:node_modules|test|tests|__tests__|benchmark|spec|tsconfig\.json|eslint\.config\.js)$/.test(file)
  );
}

// tsc preserves outputs left behind by a move or deletion. Internal
// packages compile src/ to dist/ in place. Browser assets have a separate
// Vite manifest and third-party packages are already distributions.
function builtFromSource(dir, file) {
  if (/\.(?:js|d\.ts)$/.test(file)) {
    const stem = file.replace(/(?:\.d\.ts|\.js)$/, '');
    return existsSync(join(dir, stem + '.ts')) || existsSync(join(dir, stem + '.tsx'));
  }
  return !file.endsWith('.json') || existsSync(join(dir, file));
}

export function visitRuntime(root, emit) {
  const packages = new Map();
  const edges = new Map();
  function walk(dir, path, src) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const { name } = entry;
      if (src ? name.endsWith('.map') : !includeRuntimeFile(name)) continue;
      const source = join(dir, name);
      const key = path + '/' + name;
      if (entry.isDirectory()) walk(source, key, src && join(src, name));
      else {
        assert(entry.isFile(), 'Expected regular runtime file: ' + key);
        if (src && !key.startsWith(browser) && !builtFromSource(src, name)) continue;
        emit(key, () => readFileSync(source));
      }
    }
  }
  function dependency(name, parent) {
    assert(/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name));
    let base = parent;
    while (!existsSync(join(base, 'node_modules', name, 'package.json'))) {
      assert.notEqual(dirname(base), base, 'Missing ' + name);
      base = dirname(base);
    }
    const dir = realpathSync(join(base, 'node_modules', name));
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json')));
    assert.equal(pkg.name, name);
    if (packages.has(name)) {
      assert.equal(packages.get(name), pkg.version);
      return;
    }
    packages.set(name, pkg.version);
    const children = Object.keys(pkg.dependencies ?? {});
    edges.set(name, [...children].sort());
    const path = prefix + name;
    if (name.startsWith('@omnioperator/')) {
      const src = join(dir, 'src');
      for (const route of Object.values(pkg.exports)) {
        assert(
          existsSync(join(dir, route.types)) && existsSync(join(dir, route.import)),
          'Unbuilt export: ' + name,
        );
      }
      walk(join(dir, 'dist'), path + '/dist', src);
      const exports = Object.fromEntries(
        Object.entries(pkg.exports).map(([k, v]) => [
          k,
          { types: v.types.replace('./src/', './dist/').replace(/\.ts$/, '.d.ts'), import: v.import },
        ]),
      );
      emit(path + '/package.json', () =>
        JSON.stringify({ name, type: 'module', version: pkg.version, exports }),
      );
    } else walk(dir, path);
    for (const child of children) dependency(child, dir);
  }
  for (const name of ['omnicode', 'product-daemon', 'product-delivery'])
    dependency('@omnioperator/' + name, root);
  return { packages, edges };
}

function guestFile(key) {
  return key.startsWith(prefix) && !key.startsWith(browser) && !/\.d\.[cm]?ts$/.test(key);
}

export function guestRuntimeChanged(root, files) {
  const remaining = new Set(Object.keys(files).filter(guestFile));
  let changed = false;
  visitRuntime(root, (key, read) => {
    if (changed || !guestFile(key)) return;
    if (!remaining.delete(key) || createHash('sha256').update(read()).digest('hex') !== files[key])
      changed = true;
  });
  return changed || remaining.size !== 0;
}

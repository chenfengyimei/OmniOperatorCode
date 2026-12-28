// Copied verbatim into offline kits. Only use Node built-ins, before loading product modules.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const key = (name) => name.normalize('NFC').toLowerCase();
const supplemental = /^(?:acceptance(?:-[0-9]{13})?\.json|\.DS_Store)$/;

function regular(path) {
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.nlink === 1 && realpathSync(path) === path, 'Not a private regular file');
  return stat;
}

function checkedNames(files) {
  const directories = new Set();
  const seen = new Map();
  for (const name of ['manifest.json', ...Object.keys(files)]) {
    let prefix = '';
    const parts = name.split('/');
    for (const [i, part] of parts.entries()) {
      assert(
        part &&
          ![...part].some((c) => c.charCodeAt(0) < 32 || c === '\\' || c === ':') &&
          !/[. ]$/.test(part) &&
          !/[<>"|?*]/.test(part) &&
          !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part),
        'Invalid kit path',
      );
      prefix = prefix ? prefix + '/' + part : part;
      const known = seen.get(key(prefix));
      assert(
        !known || (known === prefix && i !== parts.length - 1 && directories.has(prefix)),
        'Ambiguous kit path',
      );
      seen.set(key(prefix), prefix);
      if (i !== parts.length - 1) directories.add(prefix);
    }
  }
  return directories;
}

function closedTree(base, files, allowReports) {
  const directories = checkedNames(files);
  function walk(dir, parent) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const relative = parent ? parent + '/' + item.name : item.name;
      const path = join(dir, item.name);
      if (item.isDirectory()) {
        assert(directories.has(relative) && realpathSync(path) === path, 'Unlisted kit directory');
        walk(path, relative);
      } else if (relative !== 'manifest.json' && !Object.hasOwn(files, relative)) {
        assert(allowReports && supplemental.test(relative), 'Unlisted kit file');
        const stat = regular(path);
        assert(process.platform === 'win32' || !(stat.mode & 0o111), 'Executable extra file');
      }
    }
  }
  walk(base, '');
}

export function verifyKit(directory, expected) {
  return inspectKit(directory, expected, process.platform + '-' + process.arch);
}

// Cross-build inspection only. Installed kits must always use verifyKit.
export function verifyPackagedKit(directory, expected, target) {
  assert.match(expected, /^[0-9a-f]{64}$/);
  assert(['darwin-arm64', 'win32-x64', 'linux-x64', 'linux-arm64'].includes(target));
  return inspectKit(directory, expected, target);
}

function inspectKit(directory, expected, target) {
  const base = resolve(directory);
  assert.equal(realpathSync(base), base);
  const manifest = join(base, 'manifest.json');
  regular(manifest);
  const bytes = readFileSync(manifest);
  const id = digest(bytes);
  if (expected) assert.equal(id, expected);
  const m = JSON.parse(bytes);
  assert.equal(m.platform, target);
  assert.equal(m.name, 'omnicode');
  // Electron verifies the separate product Node before the sidecar can execute.
  assert.equal(m.node, process.versions.electron ? '24.16.0' : process.versions.node);
  assert.equal(m.version, m.packages['@omnioperator/omnicode']);
  if (m.compatibility !== undefined)
    assert.deepEqual(m.compatibility, { protocol: '1.0.0', state: 1, bridge: 2 });
  else assert.equal(m.version, '1.0.0');
  const node = target === 'win32-x64' ? 'node.exe' : 'node';
  assert(m.files['bin/' + node] && m.files['lib/node_modules/@omnioperator/omnicode/dist/index.js']);
  if (m.inventory === undefined) {
    // Only admit historical installations by their pinned original manifest.
    assert(expected && m.packages['@omnioperator/pd-contracts'] === '1.0.0', 'Missing inventory');
    closedTree(base, m.files, false);
  } else {
    assert.equal(m.inventory.version, 1);
    assert.deepEqual(Object.keys(m.inventory.entries).sort(), Object.keys(m.files).sort());
    closedTree(base, m.files, !expected);
  }
  for (const [name, hash] of Object.entries(m.files)) {
    const file = join(base, name);
    const stat = regular(file);
    if (m.inventory) {
      const item = m.inventory.entries[name];
      assert(Array.isArray(item) && item.length === 2, 'Invalid inventory entry');
      const [size, executable] = item;
      assert.equal(stat.size, size, 'Kit file size mismatch');
      assert.equal(typeof executable, 'boolean');
      if (process.platform !== 'win32') {
        assert.equal(stat.mode & 0o7022, 0, 'Unsafe kit file mode');
        assert.equal(Boolean(stat.mode & 0o100), executable, 'Kit execute flag changed');
        assert(executable || !(stat.mode & 0o011), 'Unexpected executable');
      }
    }
    assert.equal(digest(readFileSync(file)), hash, 'Kit content mismatch');
  }
  return { m, id };
}

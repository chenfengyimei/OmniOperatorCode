// Build-time only. No toolchain, lockfile or host paths are needed at runtime.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const sha = (data) => createHash('sha256').update(data).digest('hex');
export function includeRuntimeFile(file) {
  // Discard development-only material while preserving distributable code,
  // metadata, type declarations and complete upstream licenses.
  return (
    !file.startsWith('.') &&
    !file.endsWith('.map') &&
    !/^(?:node_modules|test|tests|__tests__|benchmark|spec|tsconfig\.json|eslint\.config\.js)$/.test(file)
  );
}
function revision() {
  try {
    const git = (...args) =>
      execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const commit = git('rev-parse', 'HEAD');
    assert.match(commit, /^[a-f0-9]{40}$/);
    return { commit, modified: !!git('status', '--porcelain', '--untracked-files=normal') };
  } catch {
    return { commit: null, modified: null };
  }
}

export function inventory({ base, platform, packages, edges, web }) {
  const bytes = (path) => readFileSync(join(base, path));
  const read = (path) => JSON.parse(bytes(path));
  const write = (filename, obj) =>
    writeFileSync(join(base, filename), JSON.stringify(obj, null, 2) + '\n', { flag: 'wx' });
  const lockFile = readFileSync('pnpm-lock.yaml');
  const lock = parse(lockFile.toString());
  const meta = JSON.parse(readFileSync('package.json'));
  const components = [];
  const notices = [];
  const root = 'lib/node_modules/';
  const assets = root + '@omnioperator/omnicode/dist/web/';
  function license(name, version, licenseId, file) {
    const raw = bytes(file);
    assert(
      raw.length > 100 && typeof licenseId === 'string' && licenseId.length > 0,
      'Missing license for ' + name,
    );
    notices.push(name + ' ' + version + '  (' + licenseId + ')\n' + file + '\n\n' + raw.toString().trim());
    return { license: licenseId, notice: file, noticeSha256: sha(raw) };
  }
  const locked = (name, version) => {
    const integrity = lock.packages[name + '@' + version]?.resolution?.integrity;
    assert.match(integrity ?? '', /^sha512-[a-zA-Z0-9+/]+=*$/, 'Unpinned dependency ' + name);
    return integrity;
  };
  for (const [name, version] of [...packages].sort()) {
    const path = root + name;
    const pkg = read(path + '/package.json');
    assert.equal(pkg.name, name);
    assert.equal(pkg.version, version);
    const dependsOn = edges.get(name);
    assert(dependsOn.every((dep) => packages.has(dep)));
    const component = { name, version, scope: 'runtime', path, dependsOn };
    if (!name.startsWith('@omnioperator/')) {
      const file = readdirSync(join(base, path)).find((file) => /^license(?:\.md|\.txt)?$/i.test(file));
      assert(file, 'Missing third-party notice for ' + name);
      Object.assign(
        component,
        { integrity: locked(name, version) },
        license(name, version, pkg.license, path + '/' + file),
      );
    }
    components.push(component);
  }
  const browser = read(assets + 'licenses/components.json');
  assert.deepEqual(
    browser.map((r) => r.name),
    ['react', 'react-dom', 'scheduler'],
  );
  for (const { name, version, license: id, dependsOn } of browser) {
    assert(dependsOn.every((dep) => browser.some((r) => r.name === dep)));
    components.push({
      name,
      version,
      scope: 'browser',
      dependsOn,
      integrity: locked(name, version),
      ...license(name, version, id, assets + 'licenses/' + name + '.txt'),
    });
  }
  const nodeFile = platform === 'win32-x64' ? 'bin/node.exe' : 'bin/node';
  components.push({
    name: 'Node.js',
    version: process.versions.node,
    scope: 'runtime',
    path: nodeFile,
    sha256: sha(bytes(nodeFile)),
    ...license('Node.js', process.versions.node, 'Node.js and bundled licenses', 'LICENSE.node'),
  });
  if (!platform.startsWith('linux-')) {
    const path = 'environment/compiler';
    const { name, version, license: id } = read(path + '/package.json');
    assert.equal(name, 'typescript');
    const notice = path + '/ThirdPartyNoticeText.txt';
    components.push({
      name,
      version,
      scope: 'guest-bootstrap',
      path,
      integrity: locked(name, version),
      ...license(name, version, id, path + '/LICENSE.txt'),
      thirdPartyNotice: notice,
      thirdPartyNoticeSha256: sha(bytes(notice)),
    });
    notices.push(notice + '\n\n' + bytes(notice).toString().trim());
  }
  write('SBOM.json', { format: 1, platform, components });
  writeFileSync(
    join(base, 'THIRD-PARTY-NOTICES.txt'),
    notices.join('\n\n-----------------------------\n\n') + '\n',
    { flag: 'wx' },
  );
  const sources = [
    'scripts/web-build.mjs',
    'scripts/product-package.mjs',
    'scripts/product-package-guides.mjs',
    'docs/specifications/PRODUCT.md',
    'docs/specifications/WEB.md',
    'scripts/product-inventory.mjs',
    'scripts/product-integrity.mjs',
    'interfaces/web/src/index.ts',
    'interfaces/web/src/channel.ts',
    'interfaces/workbench-client/src/channel.ts',
    'interfaces/workbench-ui/src/workbench.tsx',
    'interfaces/workbench-ui/src/tokens.css',
    'interfaces/workbench-ui/src/ui.tsx',
    'interfaces/workbench-ui/src/workbench.css',
    'product/web/1.3.0.lock.json',
    'product/web/1.4.0.lock.json',
    'product/web/1.5.0.lock.json',
    'product/web/1.6.0.lock.json',
    'product/web/1.7.0.lock.json',
    'product/web/1.8.0.lock.json',
    'product/web/1.9.0.lock.json',
    'product/web/1.10.0.lock.json',
    'product/web/1.11.0.lock.json',
    'product/web/1.12.0.lock.json',
    'product/web/1.13.0.lock.json',
    'product/web/1.14.0.lock.json',
    'product/web/1.15.0.lock.json',
    'product/web/1.16.0.lock.json',
    'product/web/1.17.0.lock.json',
    'product/web/1.18.0.lock.json',
    'product/web/1.19.0.lock.json',
    'product/web/1.20.0.lock.json',
    'product/web/1.21.0.lock.json',
    'product/web/1.22.0.lock.json',
    'product/web/1.23.0.lock.json',
    'product/web/1.24.0.lock.json',
    'product/web/1.25.0.lock.json',
    'product/web/1.26.0.lock.json',
    'product/web/1.27.0.lock.json',
    'product/web/1.28.0.lock.json',
    'product/web/1.29.0.lock.json',
    'product/web/1.30.0.lock.json',
    'product/web/1.31.0.lock.json',
    'product/web/1.32.0.lock.json',
    'product/web/1.33.0.lock.json',
    'product/web/1.34.0.lock.json',
    'product/web/1.35.0.lock.json',
    'product/web/1.36.0.lock.json',
    'product/web/1.37.0.lock.json',
    'product/web/1.38.0.lock.json',
    'product/web/1.39.0.lock.json',
    'product/web/1.40.0.lock.json',
  ];
  write('BUILD.json', {
    format: 1,
    platform,
    revision: revision(),
    packageManager: meta.packageManager,
    node: process.versions.node,
    typescript: lock.importers['.'].devDependencies.typescript.version,
    vite: lock.importers['.'].devDependencies.vite.version.split('(')[0],
    web,
    lockSha256: sha(lockFile),
    inputs: Object.fromEntries(sources.map((file) => [file, sha(readFileSync(file))])),
    fonts: 'system',
    icons: 'inline SVG',
    sbomSha256: sha(bytes('SBOM.json')),
  });
}

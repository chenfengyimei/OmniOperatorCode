import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { catalogue, extendedCandidateLimits, latestWebVersion } from '../product/web/src/schema.ts';

const root = fileURLToPath(new URL('../interfaces/web/', import.meta.url));
const require = createRequire(join(root, '../workbench-ui/package.json'));
const outDir = join(root, '../cli/dist/web');
const hash = (b) => createHash('sha256').update(b).digest('hex');
const protocol = hash(
  readFileSync(join(root, '../../product/web/' + latestWebVersion + '.lock.json'), 'utf8').replaceAll(
    '\r\n',
    '\n',
  ),
);
const forms = catalogue
  .filter((c) => c.action.startsWith('ar.'))
  .map((c) => ({
    action: c.action.slice(3),
    write: c.write,
    fields: Object.entries(c.schema.properties).filter(([key]) => key !== 'action' && key !== 'key'),
    required: c.schema.required,
  }));
// HTML pattern uses Unicode Sets. A trailing literal hyphen in a JSON
// Schema character class needs escaping here, including in nested fields.
const browserForms = JSON.stringify(forms, (key, value) => {
  if (key !== 'pattern' || typeof value !== 'string') return value;
  const pattern = value.replaceAll(/(?<!\\)-\]/g, '\\x2d]');
  RegExp(pattern, 'v');
  return pattern;
});
const result = await build({
  root,
  resolve: { alias: { '@omnioperator/workbench-client': join(root, '../workbench-client/src/index.ts') } },
  publicDir: false,
  envDir: false,
  configFile: false,
  define: { __FORMS__: browserForms, __CANDIDATE__: JSON.stringify(extendedCandidateLimits) },
  build: {
    target: ['chrome110', 'safari17', 'firefox115', 'edge110'],
    outDir,
    emptyOutDir: true,
    assetsInlineLimit: 0,
    sourcemap: false,
    modulePreload: false,
    reportCompressedSize: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: 'react', test: /[/\\]node_modules[/\\](?:react|react-dom|scheduler)[/\\]/ }],
        },
      },
    },
  },
});
const used = new Set();
for (const roll of [result].flat())
  for (const chunk of roll.output) {
    if (chunk.type !== 'chunk') continue;
    for (const name of Object.keys(chunk.modules)) {
      const id = name.replaceAll('\\', '/');
      if (id.includes('/node_modules/')) used.add(id.split('/node_modules/').at(-1).split('/')[0]);
      if (
        /\/(kernel|services|product|interfaces\/sdk|runtime|testing|xuexi)\//.test(id) ||
        id.startsWith('node:')
      )
        throw Error('Host module in browser bundle: ' + id);
    }
  }
const files = {};
for (const name of readdirSync(join(outDir, 'assets')).sort()) {
  if (!/^[\w.-]+\.(js|css)$/.test(name)) throw Error('Unexpected browser artifact');
  files['assets/' + name] = hash(readFileSync(join(outDir, 'assets', name)));
}
const stamp = hash(JSON.stringify([protocol, files, hash(readFileSync(join(outDir, 'index.html')))]));
const shell = join(outDir, 'index.html');
writeFileSync(shell, readFileSync(shell, 'utf8').replace('WB_BUILD_NUMBER', stamp));
files['index.html'] = hash(readFileSync(shell));
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({ build: stamp, files }));
mkdirSync(join(outDir, 'licenses'), { recursive: true });
assert.deepEqual(
  [...used].sort(),
  ['react', 'react-dom', 'scheduler'],
  'Review actual browser package and license inputs',
);
const components = [];
for (const pkg of [...used].sort()) {
  const base = pkg === 'scheduler' ? createRequire(require.resolve('react-dom')) : require;
  const path = base.resolve(pkg + '/package.json');
  const { name, version, license, dependencies, peerDependencies } = JSON.parse(readFileSync(path));
  assert.equal(name, pkg);
  components.push({
    name,
    version,
    license,
    dependsOn: Object.keys({ ...dependencies, ...peerDependencies }).sort(),
  });
  writeFileSync(join(outDir, 'licenses', pkg + '.txt'), readFileSync(join(path, '../LICENSE')));
}
writeFileSync(join(outDir, 'licenses/components.json'), JSON.stringify(components, null, 2) + '\n');
console.log('Local workbench', stamp);

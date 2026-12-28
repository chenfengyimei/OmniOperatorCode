// Source checkout only. The packaged omnicode command already ships these
// files. Keep the current process and TTY when handing off to the CLI.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const modified = (file) => statSync(resolve(root, file), { throwIfNoEntry: false })?.mtimeMs ?? 0;
const sources = (dir) => readdirSync(resolve(root, dir), { recursive: true }).map((name) => dir + '/' + name);
// A checkout can already have an old launcher and a matching old UI on
// disk. Build both before handing off, including after a branch switch.
const manifest = modified('interfaces/cli/dist/web/manifest.json');
// Follow the same workspace dependencies as web:build. A hand-maintained
// partial list let an old runtime survive a server-only source change.
const packages = new Map();
for (const group of [
  'kernel',
  'sandbox',
  'runtime',
  'owa',
  'arcs',
  'domains',
  'models',
  'extensions',
  'coding',
  'product',
  'services',
  'interfaces',
  'infrastructure',
]) {
  for (const entry of readdirSync(resolve(root, group), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = group + '/' + entry.name;
    const file = resolve(root, dir, 'package.json');
    if (!modified(file)) continue;
    const pkg = JSON.parse(readFileSync(file, 'utf8'));
    packages.set(pkg.name, { dir, deps: Object.keys(pkg.dependencies ?? {}) });
  }
}
const dirs = new Set(['protocols/src']);
function include(name) {
  const pkg = packages.get(name);
  if (!pkg || dirs.has(pkg.dir + '/src')) return;
  dirs.add(pkg.dir + '/src');
  for (const dep of pkg.deps) include(dep);
}
include('@omnioperator/omnicode');
include('@omnioperator/product-daemon');
const stale = [...dirs].some((dir) =>
  sources(dir).some(
    (file) =>
      (file.endsWith('.ts') || file.endsWith('.json')) &&
      !file.endsWith('.d.ts') &&
      modified(file) > modified(file.replace('/src/', '/dist/').replace(/\.ts$/, '.js')),
  ),
);
if (
  !modified('services/daemon/dist/entry.js') ||
  !manifest ||
  stale ||
  [
    'scripts/web-build.mjs',
    'interfaces/web/index.html',
    ...sources('interfaces/web/src'),
    ...sources('interfaces/workbench-ui/src'),
    ...sources('interfaces/workbench-client/src'),
  ].some((file) => modified(file) > manifest)
) {
  const pnpm = process.env.npm_execpath;
  if (!pnpm) throw Error('Run pnpm run web:build in the source checkout first.');
  const script = /\.[cm]?js$/i.test(pnpm);
  console.error('正在构建本机工作台，完成后将自动启动…');
  const build = spawnSync(script ? process.execPath : pnpm, [...(script ? [pnpm] : []), 'run', 'web:build'], {
    encoding: 'utf8',
    cwd: root,
  });
  if (build.error) throw build.error;
  if (build.status !== 0) {
    console.error(build.stdout, build.stderr);
    process.exit(build.status ?? 1);
  }
}
// Keep explicit CLI subcommands intact. Starting this checkout with no
// subcommand, a project path or project options opens the workbench.
// pnpm 11 passes the optional separator in `pnpm start -- --project ...`.
const separator = ['cli', 'web', 'desktop'].includes(process.argv[2]) ? 3 : 2;
if (process.argv[separator] === '--') process.argv.splice(separator, 1);
const command = process.argv[2];
if (
  !command ||
  command.startsWith('-') ||
  ['start', 'status', 'stop'].includes(command) ||
  (!['cli', 'web', 'desktop'].includes(command) &&
    statSync(command, { throwIfNoEntry: false })?.isDirectory())
)
  process.argv.splice(2, 0, 'web');
await import('../interfaces/cli/dist/index.js');

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

import { includeRuntimeFile, inventory } from './product-inventory.mjs';
import { packageGuides } from './product-package-guides.mjs';

assert.equal(process.versions.node, '24.16.0');
const platform = process.env.OMNI_PRODUCT_PLATFORM ?? process.platform + '-' + process.arch;
const pinned = {
  'darwin-arm64': '1ee75375e33b94fc34b3b19aede049e11dae90efb63b374dc96d6bdace70c4b8',
  'linux-arm64': '3a988781edde7f1c76751f771cf402e0866fb4a81fbcd0852a2ce2f5bd2ccd37',
  'linux-x64': 'b2959781cc5a74c357ffa02367efa8a0330cbb1c9cb347732fdfaaaca381cbcd',
  'win32-x64': 'b3094d0b49f9ad602262a9921551737bb97637c05dd357a06ae98188d7290aa3',
};
assert(Object.hasOwn(pinned, platform), 'Unsupported platform');
const guides = packageGuides(
  readFileSync('docs/specifications/PRODUCT.md', 'utf8'),
  readFileSync('docs/specifications/WEB.md', 'utf8'),
);
const target = resolve(process.env.OMNI_PRODUCT_OUT || 'dist');
mkdirSync(target, { recursive: true });
const path = mkdtempSync(join(target, 'omnicode-' + platform + '-'));
const lib = join(path, 'lib', 'node_modules');
const bin = join(path, 'bin');
mkdirSync(bin, { recursive: true });
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const license = process.env.OMNI_NODE_LICENSE || join(target, 'node-license-' + process.versions.node);
if (!existsSync(license)) {
  const data = await fetch('https://raw.githubusercontent.com/nodejs/node/v24.16.0/LICENSE', {
    signal: AbortSignal.timeout(15000),
    redirect: 'error',
  });
  assert(data.ok);
  writeFileSync(license, Buffer.from(await data.arrayBuffer()), { flag: 'wx' });
}
assert.equal(hash(readFileSync(license)), '4573185d56580da2b890ba34a85a409257640f1c5632eade4300137266194d18');
copyFileSync(license, join(path, 'LICENSE.node'));
const windows = platform === 'win32-x64';
const runtime = join(bin, windows ? 'node.exe' : 'node');
const binary = process.env.OMNI_PRODUCT_NODE || process.execPath;
if (hash(readFileSync(binary)) === pinned[platform]) copyFileSync(binary, runtime);
else {
  assert(!process.env.OMNI_PRODUCT_NODE, 'Node digest mismatch');
  const file = windows
    ? 'win-x64/node.exe'
    : 'node-v24.16.0-' + platform + (platform.startsWith('linux-') ? '.tar.xz' : '.tar.gz');
  const response = await fetch('https://nodejs.org/dist/v24.16.0/' + file, {
    signal: AbortSignal.timeout(100000),
    redirect: 'error',
  });
  assert(response.ok);
  const data = Buffer.from(await response.arrayBuffer());
  if (windows) writeFileSync(runtime, data, { flag: 'wx' });
  else {
    const tar = join(path, 'runtime.archive');
    writeFileSync(tar, data, { flag: 'wx' });
    const raw = execFileSync('tar', ['-xOf', tar, 'node-v24.16.0-' + platform + '/bin/node'], {
      maxBuffer: 200000000,
    });
    writeFileSync(runtime, raw, { flag: 'wx' });
    unlinkSync(tar);
  }
}
assert.equal(hash(readFileSync(runtime)), pinned[platform], 'Node digest mismatch');
chmodSync(runtime, 0o755);
const installed = new Map();
const edges = new Map();
function dependency(name, parent) {
  let root = parent;
  while (!existsSync(join(root, 'node_modules', name, 'package.json'))) {
    assert.notEqual(dirname(root), root, 'Missing ' + name);
    root = dirname(root);
  }
  const dir = realpathSync(join(root, 'node_modules', name)),
    at = join(lib, name);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json')));
  if (installed.has(name)) {
    assert.equal(installed.get(name), pkg.version);
    return;
  }
  installed.set(name, pkg.version);
  edges.set(name, Object.keys(pkg.dependencies ?? {}).sort());
  mkdirSync(at, { recursive: true });
  if (name.startsWith('@omnioperator/')) {
    cpSync(join(dir, 'dist'), join(at, 'dist'), {
      recursive: true,
      filter: (file) => !file.endsWith('.map'),
    });
    const exports = Object.fromEntries(
      Object.entries(pkg.exports).map(([k, v]) => [
        k,
        { types: v.types.replace('./src/', './dist/').replace(/\.ts$/, '.d.ts'), import: v.import },
      ]),
    );
    writeFileSync(
      join(at, 'package.json'),
      JSON.stringify({ name, type: 'module', version: pkg.version, exports }),
    );
  } else {
    cpSync(dir, at, {
      recursive: true,
      dereference: true,
      filter: (file) => includeRuntimeFile(basename(file)),
    });
  }
  for (const k of Object.keys(pkg.dependencies ?? {})) dependency(k, dir);
}
for (const n of ['omnicode', 'product-daemon', 'product-delivery'])
  dependency('@omnioperator/' + n, process.cwd());
const cli = 'lib/node_modules/@omnioperator/omnicode/dist/index.js';
writeFileSync(
  join(bin, 'omnicode'),
  '#!/bin/sh\nset -eu\nunset NODE_OPTIONS NODE_PATH\nroot="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"\nexec "$root/bin/node" "$root/' +
    cli +
    '" "$@"\n',
  { mode: 0o755 },
);
writeFileSync(
  join(bin, 'omnicode.cmd'),
  '@echo off\r\nsetlocal\r\nset NODE_OPTIONS=\r\nset NODE_PATH=\r\n"%~dp0node.exe" "%~dp0..\\' +
    cli.replaceAll('/', '\\') +
    '" %*\r\n',
);
for (const [name, content] of Object.entries(guides))
  writeFileSync(join(path, name), content, { flag: 'wx' });
const webRoot = join(path, dirname(cli), 'web');
const web = JSON.parse(readFileSync(join(webRoot, 'manifest.json'), 'utf8'));
assert.match(web.build, /^[0-9a-f]{64}$/);
assert(Object.hasOwn(web.files, 'index.html') && Object.keys(web.files).length >= 3);
for (const [file, expected] of Object.entries(web.files)) {
  assert.match(file, /^(?:index\.html|assets\/[a-zA-Z0-9_.-]+\.(js|css))$/);
  assert.equal(hash(readFileSync(join(webRoot, file))), expected, 'Browser file digest mismatch');
}
assert(readFileSync(join(webRoot, 'index.html'), 'utf8').includes(web.build));
for (const id of ['react', 'react-dom', 'scheduler'])
  assert(readFileSync(join(webRoot, 'licenses', id + '.txt')).length > 100);
copyFileSync('scripts/product-system.mjs', join(path, 'system.mjs'));
copyFileSync('scripts/product-archive.mjs', join(path, 'archive.mjs'));
if (windows || platform === 'darwin-arm64') {
  const bootstrap = join(path, 'environment');
  mkdirSync(bootstrap);
  const guest = JSON.parse(
    execFileSync(process.execPath, [resolve('scripts/product-package.mjs')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        OMNI_PRODUCT_PLATFORM: windows ? 'linux-x64' : 'linux-arm64',
        OMNI_PRODUCT_NODE: process.env.OMNI_GUEST_NODE ?? '',
      },
    }),
  );
  const included = join(bootstrap, 'linux.tar.gz');
  copyFileSync(guest.archive, included);
  assert.equal(hash(readFileSync(included)), guest.sha);
  for (const file of [
    'product-environment.mjs',
    'product-pair.mjs',
    'product-guest.sh',
    'build-engineering-fixture.sh',
    'omnicode-vz.yaml',
  ]) {
    const bytes = readFileSync(join('scripts', file), 'utf8').replaceAll('\r\n', '\n');
    writeFileSync(join(bootstrap, file), bytes);
  }
  // The compiler runs only during dedicated image construction. Preserve the
  // upstream license and notices, and keep it outside executable lookup paths.
  const compiler = realpathSync('node_modules/typescript');
  assert.equal(JSON.parse(readFileSync(join(compiler, 'package.json'))).version, '6.0.3');
  for (const part of ['lib', 'package.json', 'LICENSE.txt', 'ThirdPartyNoticeText.txt']) {
    cpSync(join(compiler, part), join(bootstrap, 'compiler', part), { recursive: true });
  }
}
copyFileSync('scripts/product-integrity.mjs', join(path, 'product-integrity.mjs'));
copyFileSync('scripts/product-manage.mjs', join(path, 'manage.mjs'));
copyFileSync('scripts/web-kit.mjs', join(path, 'verify-web.mjs'));
copyFileSync('scripts/product-kit.mjs', join(path, 'verify.mjs'));
copyFileSync('interfaces/api/openapi.json', join(path, 'openapi.json'));
if (windows)
  writeFileSync(
    join(path, 'Verify.cmd'),
    '@echo off\r\nsetlocal\r\nset NODE_OPTIONS=\r\nset NODE_PATH=\r\n"%~dp0bin\\node.exe" "%~dp0verify.mjs" --record\r\nset "verify_exit=%errorlevel%"\r\nif "%verify_exit%"=="0" (echo PASSED) else (echo FAILED)\r\necho See the latest acceptance*.json in this folder.\r\nif /i not "%~1"=="--unattended" pause\r\nexit /b %verify_exit%\r\n',
  );
else
  writeFileSync(
    join(path, 'verify'),
    '#!/bin/sh\nset -eu\nunset NODE_OPTIONS NODE_PATH\nroot="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"\nexec "$root/bin/node" "$root/verify.mjs" "$@"\n',
    { mode: 0o755 },
  );
if (windows)
  writeFileSync(
    join(path, 'START-HERE.txt'),
    '\ufeff' +
      [
        'OmniOperatorCode · Windows x64 离线自检',
        '先在本地 NTFS 磁盘的短路径下完整解压，例如用户目录下的 OmniCheck。请勿在压缩包内直接运行。',
        '用普通用户双击 Verify.cmd。无需联网、管理员权限、独立安装 Node 或启用 WSL。',
        '自检会在临时目录试装、启动独立本机服务和模拟模型，结束后清理。不会写入真实项目或登录启动项。',
        '查看最新生成的 acceptance*.json。status 为 passed 只代表离线自检通过。',
        '如需反馈，只回传该 JSON。请勿发送密钥、私人配置或登录信息。',
        'SSH 非交互模式可执行 cmd.exe /d /c Verify.cmd --unattended，或 .\\bin\\node.exe .\\verify.mjs --record。',
        'WSL2 真实工程、外部模型和远端发布分别验收。此测试不会启动 WSL 或 Docker。',
        '',
      ].join('\r\n'),
  );
inventory({ base: path, platform, packages: installed, edges, web: web.build });
const files = {},
  entries = {};
function walk(d) {
  for (const f of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )) {
    const file = join(d, f.name);
    if (f.isDirectory()) walk(file);
    else {
      assert(f.isFile());
      const name = relative(path, file).replaceAll('\\', '/');
      const executable = [windows ? 'bin/node.exe' : 'bin/node', 'bin/omnicode', 'verify', cli].includes(
        name,
      );
      if (process.platform !== 'win32') chmodSync(file, executable ? 0o755 : 0o644);
      entries[name] = [lstatSync(file).size, executable];
      files[name] = hash(readFileSync(file));
    }
  }
}
walk(path);
writeFileSync(
  join(path, 'manifest.json'),
  JSON.stringify(
    {
      name: 'omnicode',
      version: installed.get('@omnioperator/omnicode'),
      compatibility: { protocol: installed.get('@omnioperator/pd-contracts'), state: 1, bridge: 2 },
      platform,
      node: process.versions.node,
      packages: Object.fromEntries(installed),
      inventory: { version: 1, entries },
      files,
    },
    null,
    2,
  ),
);
const archive = path + (windows ? '.zip' : '.tar.gz');
const partial = path + (windows ? '.tmp.zip' : '.tmp');
const env = { ...process.env, COPYFILE_DISABLE: '1' };
if (windows && process.platform !== 'win32')
  execFileSync('zip', ['-q', '-r', partial, '.'], { cwd: path, env });
else if (windows) execFileSync('tar', ['-a', '-cf', partial, '-C', path, '.'], { env });
else
  execFileSync(
    'tar',
    [
      ...(process.platform === 'darwin' ? ['--no-xattrs', '--no-mac-metadata'] : []),
      '-czf',
      partial,
      '-C',
      path,
      '.',
    ],
    { env },
  );
renameSync(partial, archive);
const sha = hash(readFileSync(archive));
writeFileSync(archive + '.sha256', sha + '  ' + basename(archive) + '\n');
console.log(
  JSON.stringify({
    path,
    archive,
    sha,
    manifestSha256: hash(readFileSync(join(path, 'manifest.json'))),
    web: web.build,
    packages: installed.size,
  }),
);

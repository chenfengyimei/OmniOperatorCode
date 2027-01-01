// Explicit candidate builds only. No publisher, release token or desktop profile.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign, createPrivateKey, createPublicKey } from 'node:crypto';
import {
  cpSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  statSync,
  existsSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve, basename, dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { build as bundle } from 'vite';
import {
  targets as supported,
  installerName,
  fileDigest,
  keyPin,
  readCandidate,
  updateFeed,
  checkFile,
} from '../interfaces/app/src/candidate.ts';
import { releaseSigningPreflight } from '../interfaces/app/src/release-signing.ts';
import { verifyPackagedKit } from './product-integrity.mjs';

const { values } = parseArgs({
  options: { platform: { type: 'string' }, dir: { type: 'boolean' }, sign: { type: 'boolean' } },
});
const target = values.platform ?? process.platform + '-' + process.arch;
const local = target === process.platform + '-' + process.arch;
assert(supported.includes(target));
assert.equal(process.versions.node, '24.16.0');
const [os, cpu] = target.split('-');
const signed = !!values.sign;
const signing = releaseSigningPreflight(target);
const feed = signed && process.env.OMNI_UPDATE_FEED ? updateFeed(process.env.OMNI_UPDATE_FEED) : undefined;
const mac = os === 'darwin',
  win = os === 'win32';
assert(!mac || process.platform === 'darwin', 'macOS candidates require a Mac');
assert(
  !signed || (local && process.env.OMNI_CANDIDATE_KEY && !values.dir),
  'Signing needs a native build and an explicit candidate key file.',
);
if (!signed) {
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  for (const key of ['CSC_LINK', 'WIN_CSC_LINK', 'CSC_KEY_PASSWORD', 'WIN_CSC_KEY_PASSWORD', 'CSC_NAME'])
    delete process.env[key];
}
if (signed && mac) assert(process.env.CSC_NAME, 'An explicit Developer ID identity is required');
if (signed && win)
  assert(process.env.WIN_CSC_LINK || process.env.CSC_LINK, 'Windows signing certificate required');
if (signed)
  assert(
    signing.releaseReady,
    'Formal release signing is unavailable for ' + target + ': ' + signing.blockers.join(', '),
  );
const key = signed
  ? createPrivateKey(readFileSync(process.env.OMNI_CANDIDATE_KEY))
  : generateKeyPairSync('ed25519').privateKey;
assert.equal(key.asymmetricKeyType, 'ed25519');
const publicKey = createPublicKey(key).export({ format: 'pem', type: 'spki' });
const shell = resolve('interfaces/app');
const require = createRequire(join(shell, 'package.json'));
const { build, Platform, Arch } = require('electron-builder');
const nsis = '1.2.1';

// On Windows the 3.12 bundle's .cmd wrapper passes quoted version keys
// through cmd.exe twice. Use the very same verified compiler directly via
// electron-builder's directory option. Leave the shared tool cache untouched.
async function nativeInstallerTools(directory) {
  if (!win || !local || values.dir || process.env.ELECTRON_BUILDER_NSIS_DIR) return;
  const fromBuilder = createRequire(require.resolve('electron-builder'));
  const { getMakeNsisPath, getNsisElevatePath } = fromBuilder('app-builder-lib/out/toolsets/windows');
  const bundle = dirname((await getMakeNsisPath(nsis)).path);
  const source = join(bundle, 'windows');
  const tools = join(directory, 'nsis');
  cpSync(source, tools, { recursive: true, errorOnExist: true, force: false });
  copyFileSync(await getNsisElevatePath(nsis), join(tools, 'elevate.exe'));
  process.env.ELECTRON_BUILDER_NSIS_DIR = tools;
  assert.equal((await getMakeNsisPath(nsis)).path, join(tools, 'Bin', 'makensis.exe'));
}
const { version, devDependencies } = require('./package.json');
const electron = devDependencies.electron;
if (local && !existsSync(join(shell, 'node_modules/electron/dist/version')))
  execFileSync(process.execPath, ['scripts/app-setup.mjs'], { stdio: 'inherit' });

const name = 'OmniOperatorCode';
const distro = resolve('dist');
mkdirSync(distro, { recursive: true });
const work = mkdtempSync(join(distro, 'candidate-work-'));
const output = mkdtempSync(join(distro, name + '-' + target + '-'));
try {
  const app = join(work, 'app');
  mkdirSync(app);
  const license = resolve('dist/node-license-24.16.0');
  const result = JSON.parse(
    execFileSync(process.execPath, ['scripts/product-package.mjs'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        OMNI_PRODUCT_PLATFORM: target,
        OMNI_PRODUCT_OUT: join(work, 'kits'),
        ...(existsSync(license) && !process.env.OMNI_NODE_LICENSE ? { OMNI_NODE_LICENSE: license } : {}),
      },
    }),
  );
  const pin = result.manifestSha256;
  verifyPackagedKit(result.path, pin, target);
  assert.equal(result.web, JSON.parse(readFileSync('interfaces/cli/dist/web/manifest.json')).build);
  // Roll the public host validator into main. Do not put the monorepo or its links in ASAR.
  await bundle({
    configFile: false,
    envDir: false,
    publicDir: false,
    logLevel: 'warn',
    ssr: { noExternal: ['@omnioperator/protocols'] },
    build: {
      ssr: true,
      emptyOutDir: false,
      outDir: app,
      target: 'node24',
      rolldownOptions: {
        input: { main: join(shell, 'dist/main.js'), installer: join(shell, 'dist/installer.js') },
        external: ['electron', /^node:/],
        output: { entryFileNames: '[name].js', chunkFileNames: '[name]-[hash].js' },
      },
    },
  });
  assert(
    !readFileSync(join(app, 'main.js'), 'utf8').includes('@omnioperator/'),
    'Unexpected external workspace dependency',
  );
  copyFileSync(join(shell, 'dist/preload.cjs'), join(app, 'preload.cjs'));
  copyFileSync(join(shell, 'icon.png'), join(app, 'icon.png'));
  copyFileSync('scripts/product-integrity.mjs', join(app, 'verify.mjs'));
  copyFileSync('LICENSE', join(app, 'LICENSE'));
  const metadata = {
    name: 'omnioperator-code',
    version,
    description: 'OmniOperatorCode local workbench',
    author: 'OmniOperatorCode contributors',
    license: 'MIT',
    type: 'module',
    main: 'bootstrap.mjs',
    desktopName: 'omnioperator-code.desktop',
    ...(feed && {
      updates: { feed, publicKey, version, platform: target, kit: pin, web: result.web, electron },
    }),
  };
  writeFileSync(join(app, 'package.json'), JSON.stringify(metadata));
  copyFileSync('pnpm-lock.yaml', join(app, 'pnpm-lock.yaml'));
  writeFileSync(
    join(app, 'bootstrap.mjs'),
    `import {verifyKit} from './verify.mjs';
import {join} from 'node:path';
import {app,dialog} from 'electron';
let stage='integrity';
try {
  verifyKit(join(process.resourcesPath,'product'),'${pin}');
  stage='desktop';
  await import('./main.js');
} catch {
  console.error('Cannot initialize application',stage);
  app.whenReady().then(async()=>{
    try {
      const {recoverDamagedInstallation} = await import('./installer.js');
      await recoverDamagedInstallation();
    } catch {
      dialog.showErrorBox('OmniOperatorCode','工作台文件已损坏。请重新安装经过验证的候选包。');
    } finally { app.exit(1); }
  });
}
`,
  );
  const platform = mac ? Platform.MAC : win ? Platform.WINDOWS : Platform.LINUX;
  const targets = platform.createTarget(
    values.dir ? 'dir' : mac ? 'dmg' : win ? 'nsis' : 'AppImage',
    Arch[cpu],
  );
  const icon = join(shell, 'icon.png');
  const includedKit = (ctx) =>
    join(ctx.appOutDir, mac ? name + '.app/Contents/Resources' : 'resources', 'product');
  const config = {
    appId: 'io.omnioperator.code',
    artifactName: installerName(target, version),
    productName: name,
    asar: true,
    npmRebuild: false,
    electronVersion: electron,
    publish: null,
    forceCodeSigning: signed && (win || mac),
    directories: { output },
    toolsets: { appimage: '1.0.3', nsis },
    appImage: { executableArgs: [] },
    ...(local && { electronDist: join(shell, 'node_modules/electron/dist') }),
    files: ['**/*', '!pnpm-lock.yaml'],
    electronFuses: {
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: !signed,
      onlyLoadAppFromAsar: true,
      enableEmbeddedAsarIntegrityValidation: mac || win,
    },
    mac: {
      category: 'public.app-category.developer-tools',
      icon,
      identity: signed ? process.env.CSC_NAME : '-',
      signIgnore: ['/Resources/product/'],
      notarize: false,
      hardenedRuntime: signed,
    },
    // Keep the macOS image familiar. The application is copied to Applications
    // with one drag, so users do not need to remember the mounted image later.
    dmg: {
      title: name,
      window: { width: 640, height: 420 },
      contents: [
        { x: 170, y: 210, type: 'file' },
        { x: 470, y: 210, type: 'link', path: '/Applications' },
      ],
    },
    win: { icon, signAndEditExecutable: local || signed },
    // A normal assisted installer is required for a first-class Windows
    // install. It lets a user keep the safe per-user default or choose another
    // drive, creates both common launch entries and starts the app once the
    // wizard finishes. Upgrades keep the existing installation directory.
    nsis: {
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: name,
      runAfterFinish: true,
      installerLanguages: ['en_US', 'zh_CN'],
      deleteAppDataOnUninstall: false,
    },
    linux: { syncDesktopName: true, category: 'Development', icon, executableName: 'omnioperator-code' },
    async afterPack(ctx) {
      const kit = includedKit(ctx);
      cpSync(result.path, kit, { recursive: true });
      verifyPackagedKit(kit, pin, target);
    },
    async afterSign(ctx) {
      verifyPackagedKit(includedKit(ctx), pin, target);
    },
  };
  await nativeInstallerTools(work);
  const artifacts = await build({ targets, projectDir: app, config, publish: 'never' });
  const candidates = artifacts.filter((f) => /\.(?:exe|dmg|AppImage)$/.test(f));
  if (values.dir) {
    console.log(JSON.stringify({ output, kit: pin, web: result.web }));
  } else {
    assert.equal(candidates.length, 1, 'Expected one platform installer');
    const [file] = candidates;
    assert.equal(basename(file), installerName(target, version));
    const manifest = {
      format: 1,
      product: name,
      version,
      platform: target,
      electron,
      node: process.versions.node,
      web: result.web,
      kit: pin,
      signing: signed ? 'release-key' : 'local-test',
      file: basename(file),
      bytes: statSync(file).size,
      sha256: await fileDigest(file),
    };
    const signature = sign(null, Buffer.from(JSON.stringify(manifest)), key).toString('base64');
    const envelope = JSON.stringify({ manifest, signature }, null, 2);
    writeFileSync(join(output, 'candidate.json'), envelope);
    writeFileSync(join(output, 'candidate.pub'), publicKey);
    await checkFile(file, readCandidate(envelope, publicKey, target, !signed));
    console.log(JSON.stringify({ output, pin: keyPin(publicKey), manifest }));
  }
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 3 });
}

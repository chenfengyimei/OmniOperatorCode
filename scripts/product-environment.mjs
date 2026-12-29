// Local launcher and owner tool. Only creates a new, dedicated guest; never selects the
// default WSL distribution or an existing Docker context.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const windows = process.platform === 'win32';
const script = dirname(fileURLToPath(import.meta.url));
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const [action, dest, archive, expected, ...extra] = process.argv.slice(2);
assert(!process.env.CI && action === 'install' && !extra.length && process.versions.node === '24.16.0');
assert(windows ? process.arch === 'x64' : process.platform === 'darwin' && process.arch === 'arm64');
assert(
  isAbsolute(dest) && isAbsolute(archive) && /^[a-f0-9]{64}$/.test(expected) && lstatSync(archive).isFile(),
);
assert.equal(sha(archive), expected, 'Check Linux package digest against the trusted release');
const source = join(script, 'compiler');
const compiler = realpathSync(existsSync(source) ? source : join(script, '../node_modules/typescript'));
assert.equal(JSON.parse(readFileSync(join(compiler, 'package.json'))).version, '6.0.3');
const directory = join(
  realpathSync(dirname(dest)),
  resolve(dest)
    .split(windows ? '\\' : '/')
    .at(-1),
);
mkdirSync(directory, { mode: 0o700 });
const instance = 'omnicode-' + randomBytes(6).toString('hex');
const staged = mkdtempSync(join(directory, 'stage-'));
const publish = (file, data) =>
  writeFileSync(join(directory, file), data, { flag: 'wx', mode: 0o600, flush: true });
const sys = windows ? join(process.env.SystemRoot, 'System32') : '/usr/bin';
const program = windows ? join(sys, 'wsl.exe') : join(directory, 'lima/bin/limactl');
const home = join(directory, 'vms');
const env = { ...process.env, COPYFILE_DISABLE: '1', LIMA_HOME: home };
delete env.WSLENV;
delete env.TAR_OPTIONS;
delete env.SSH_AUTH_SOCK;
if (!windows) env.PATH = dirname(program) + ':/usr/bin:/bin:/usr/sbin:/sbin';
const run = (file, args, opts = {}) =>
  execFileSync(file, args, {
    env,
    cwd: directory,
    stdio: ['ignore', 'inherit', 'inherit'],
    windowsHide: true,
    ...opts,
  });
const ctl = (args, opts) => run(program, args, opts);
const tar = (...args) => run(join(sys, windows ? 'tar.exe' : 'tar'), args);
function bundle(variable, url, digest, file) {
  const local = process.env[variable];
  const target = join(directory, file);
  if (local) copyFileSync(local, target);
  else
    run(join(sys, windows ? 'curl.exe' : 'curl'), [
      '-q',
      '-fsSL',
      '--proto',
      '=https',
      '--proto-redir',
      '=https',
      '--retry',
      '2',
      '--max-time',
      '600',
      '-o',
      file,
      url,
    ]);
  assert.equal(sha(target), digest, 'Unverified bootstrap archive');
  return target;
}
function guest(command, options, user = 'omnicode') {
  const prefix = windows
    ? ['--distribution', instance, '--user', user, '--cd', '/tmp', '--exec']
    : ['shell', '--workdir', '/tmp', instance, '--'];
  return ctl([...prefix, '/bin/bash', '--noprofile', '--norc', '-euc', command], options);
}
let imported = false,
  attempted = false;
try {
  const kit = join(staged, 'kit');
  mkdirSync(kit);
  const copy = join(staged, 'linux.tar.gz');
  copyFileSync(archive, copy);
  assert.equal(sha(copy), expected);
  // cwd already points at the private installation directory. Keep the
  // user's path out of archive tools that decode argv with a legacy code page.
  const stage = basename(staged);
  tar('-xzf', join(stage, 'linux.tar.gz'), '-C', join(stage, 'kit'));
  const manifest = join(kit, 'manifest.json');
  assert.equal(JSON.parse(readFileSync(manifest)).platform, windows ? 'linux-x64' : 'linux-arm64');
  const key = randomBytes(32);
  writeFileSync(join(staged, 'bridge.key'), key, { mode: 0o600, flag: 'wx' });
  cpSync(compiler, join(staged, 'compiler'), { recursive: true });
  for (const [name, file] of [
    ['product-guest.sh', 'provision.sh'],
    ['build-engineering-fixture.sh', 'fixture.sh'],
  ]) {
    writeFileSync(join(staged, file), readFileSync(join(script, name), 'utf8').replaceAll('\r\n', '\n'), {
      flag: 'wx',
    });
  }
  const payload = join(directory, 'payload.tar');
  tar(
    '-cf',
    'payload.tar',
    '-C',
    stage,
    'linux.tar.gz',
    'bridge.key',
    'compiler',
    'fixture.sh',
    'provision.sh',
  );
  let profile;
  const begin = () => {
    publish('instance.json', JSON.stringify({ instance, program, home }));
    attempted = true;
  };
  if (windows) {
    const root = bundle(
      'OMNI_WSL_ARCHIVE',
      'https://cloud-images.ubuntu.com/wsl/releases/24.04/current/ubuntu-noble-wsl-amd64-24.04lts.rootfs.tar.gz',
      '2a790896740b14d637dbdc583cce1ba081ac53b9e9cdb46dc09a2f73abbd9934',
      'ubuntu.tgz',
    );
    mkdirSync(home);
    begin();
    ctl(['--import', instance, home, root, '--version', '2']);
    imported = true;
    guest(
      `test ! -e /home/omnicode
# Only the newly imported, dedicated WSL2 distribution uses the Hyper-V
# host clock as its single time source. Leave every existing system alone.
install -d /etc/systemd/system/systemd-timesyncd.service.d
printf '[Unit]\\nConditionVirtualization=!wsl\\n' > /etc/systemd/system/systemd-timesyncd.service.d/zz-omnicode-clock.conf
useradd -m -s /bin/bash omnicode
install -m440 /dev/null /etc/sudoers.d/oc-install
echo 'omnicode ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/oc-install
printf '[boot]\\nsystemd=true\\n[automount]\\nenabled=false\\n[interop]\\nenabled=false\\nappendWindowsPath=false\\n' > /etc/wsl.conf`,
      {},
      'root',
    );
    ctl(['--terminate', instance]);
  } else {
    const lima = bundle(
      'OMNI_LIMA_ARCHIVE',
      'https://github.com/lima-vm/lima/releases/download/v2.3.0/lima-2.3.0-Darwin-arm64.tar.gz',
      'b7af444bd8f91d3c307477e562f2cf3bd7595d62b9429185e4fa841563578cfc',
      'lima.tgz',
    );
    mkdirSync(home, { mode: 0o700 });
    mkdirSync(join(directory, 'lima'));
    tar('-xzf', lima, '-C', join(directory, 'lima'));
    begin();
    ctl(['start', '--tty=false', '--name=' + instance, join(script, 'omnicode-vz.yaml')]);
    profile = sha(join(home, instance, 'lima.yaml'));
  }
  const input = openSync(payload, 'r');
  try {
    guest(
      `umask 077
cd "$HOME"; mkdir .om-install; cd .om-install
trap 'cd "$HOME"; rm -rf -- .om-install' EXIT
tar xf -
echo '${expected}  linux.tar.gz' | sha256sum --check -
mkdir kit; tar xzf linux.tar.gz -C kit
chmod 755 kit/bin/node
bash provision.sh --dedicated-ubuntu-24.04`,
      { stdio: [input, 'inherit', 'inherit'] },
    );
  } finally {
    closeSync(input);
  }
  const summary = guest(
    `cd "$HOME"; sha256sum /etc/machine-id omnicode-v2/manifest.json .omnicode-v2/bridge.key | cut -d ' ' -f1
cat /proc/sys/kernel/random/boot_id
cat .omnicode-v2/image.json`,
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  )
    .trim()
    .split(/\r?\n/);
  const [machine, packageDigest, secretHash, boot, ...rest] = summary;
  assert.equal(packageDigest, sha(manifest));
  assert.equal(secretHash, createHash('sha256').update(key).digest('hex'));
  const { image, executableDigest } = JSON.parse(rest.join('\n'));
  assert.equal(executableDigest, sha(join(kit, 'bin/node')));
  assert(
    /^[a-f0-9]{64}$/.test(machine) && /^[a-f0-9-]{36}$/.test(boot) && /^sha256:[a-f0-9]{64}$/.test(image),
  );
  if (imported) {
    guest('rm -f /etc/sudoers.d/oc-install; test ! -e /etc/sudoers.d/oc-install', {}, 'root');
    imported = false;
  }
  publish('bridge.key', key);
  publish(
    'bridge.json',
    JSON.stringify({
      instance,
      program,
      launcher: sha(program),
      home,
      profile,
      machine,
      boot,
      packageDigest,
    }),
  );
  publish('fixture.json', JSON.stringify({ directory, image, executableDigest }));
  console.log(JSON.stringify({ instance, packageDigest, image, fixture: join(directory, 'fixture.json') }));
} finally {
  rmSync(staged, { recursive: true, force: true });
  rmSync(join(directory, 'payload.tar'), { force: true });
  if (imported) guest('rm -f /etc/sudoers.d/oc-install', {}, 'root');
  // The installer created this new directory. Only preflight failures (e.g.
  // a refused download) can be discarded. Keep all evidence after launch.
  if (!attempted) rmSync(directory, { recursive: true, force: true });
}

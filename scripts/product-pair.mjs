// Re-verify a dedicated guest after reboot. Only the local auto-installer
// uses --resume to start a verified, stopped instance and reuse a live pair.
// Never update a project's active approval, receipt or prior pairing in place.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

const [source, dest, ...extra] = process.argv.slice(2);
const sync = extra.length === 3 && extra[2] === '--sync-runtime' && process.platform === 'darwin';
const resume = (extra.length === 2 || sync) && extra[0] === '--resume' && isAbsolute(extra[1]);
assert((!extra.length || resume) && !process.env.CI && isAbsolute(source) && isAbsolute(dest));
const windows = process.platform === 'win32';
assert(windows ? process.arch === 'x64' : process.platform === 'darwin' && process.arch === 'arm64');
const directory = realpathSync(source);
function read(name, parent = directory) {
  const file = join(parent, name);
  const st = lstatSync(file);
  assert(
    st.isFile() &&
      st.nlink === 1 &&
      st.size <= 8192 &&
      (windows || (st.uid === process.getuid() && !(st.mode & 0o077))),
  );
  return readFileSync(file);
}
const hash = (data) => createHash('sha256').update(data).digest('hex');
const old = JSON.parse(read('bridge.json'));
// A runtime update must retain the registered compiler image, including
// independently upgraded JDKs. Never silently return to the installer's
// original toolchain after a reboot. Verify the exact ID in the guest below.
const initial = JSON.parse(read('fixture.json'));
const currentDirectory = resume ? realpathSync(extra[1]) : directory;
const {
  directory: bound,
  image,
  executableDigest,
} = resume ? JSON.parse(read('fixture.json', currentDirectory)) : initial;
assert(executableDigest === initial.executableDigest && (!resume || bound === currentDirectory));
const secret = read('bridge.key');
const { instance, home, program } = old;
assert(!Object.hasOwn(old, 'versioned'));
assert(secret.length === 32 && /^omnicode-[a-f0-9]{12}$/.test(instance));
assert(/^sha256:[0-9a-f]{64}$/.test(image) && /^[a-f0-9]{64}$/.test(executableDigest));
const expected = windows
  ? join(process.env.SystemRoot, 'System32', 'wsl.exe')
  : join(directory, 'lima/bin/limactl');
assert(
  program === expected &&
    home === join(directory, 'vms') &&
    realpathSync(expected) === expected &&
    hash(readFileSync(expected)) === old.launcher,
);
if (!windows) assert(hash(readFileSync(join(home, instance, 'lima.yaml'))) === old.profile);
const env = windows
  ? { SystemRoot: process.env.SystemRoot }
  : { HOME: process.env.HOME, LIMA_HOME: home, PATH: dirname(program) + ':/usr/bin:/bin:/usr/sbin:/sbin' };
if (resume && !windows) {
  const status = execFileSync(program, ['list', '--format={{.Status}}', instance], {
    encoding: 'utf8',
    env,
    timeout: 15000,
  }).trim();
  assert(['Running', 'Stopped'].includes(status));
  if (status === 'Stopped')
    execFileSync(program, ['start', '--tty=false', instance], { env, timeout: 180000 });
}
const prefix = windows
  ? ['--distribution', instance, '--user', 'omnicode', '--cd', '/tmp', '--exec']
  : ['shell', '--workdir', '/tmp', instance, '--'];
const info = execFileSync(
  program,
  [
    ...prefix,
    '/bin/bash',
    '--noprofile',
    '--norc',
    '-ec',
    `
cd "$HOME"
test "$(id -u)" != 0
test ! -e /etc/sudoers.d/oc-install
sha256sum /etc/machine-id omnicode-v2/manifest.json .omnicode-v2/bridge.key omnicode-v2/bin/node | cut -d ' ' -f1
cat /proc/sys/kernel/random/boot_id
/usr/bin/sg docker -c 'exec /usr/bin/docker --host=unix:///var/run/docker.sock image inspect --format "{{.Id}}" ${image}'
`,
  ],
  { encoding: 'utf8', env, timeout: 45000, windowsHide: true },
)
  .trim()
  .split(/\r?\n/);
const [machine, packageDigest, keyDigest, executable, boot, observed] = info;
assert(machine === old.machine && packageDigest === old.packageDigest && keyDigest === hash(secret));
assert(executable === executableDigest && observed === image && /^[a-f0-9-]{36}$/.test(boot));
// A WSL resume can briefly move CLOCK_REALTIME backwards. Do not issue a
// fresh pairing during a correction. K16 still guards every actual operation.
if (windows) {
  const check = `
const start=Date.now(), anchor=performance.now();
let prior=start;
const sample=setInterval(()=>{
 const wall=Date.now(), elapsed=performance.now()-anchor;
 if (wall<prior||Math.abs(wall-start-elapsed)>250) process.exit(2);
 prior=wall;
 if(elapsed>=2500){clearInterval(sample);console.log(wall)}
},25);
`;
  const before = Date.now();
  const end = Number(
    execFileSync(program, [...prefix, '/home/omnicode/omnicode-v2/bin/node', '-'], {
      input: check,
      encoding: 'utf8',
      env,
      timeout: 8500,
      windowsHide: true,
    }).trim(),
  );
  const after = Date.now();
  assert(
    Number.isSafeInteger(end) &&
      after >= before + 2400 &&
      end >= before + 2000 &&
      end <= after + 500 &&
      after - end < 1250,
    'UNAVAILABLE: unstable guest clock',
  );
}
// Source builds can advance the trusted Worker independently of the
// desktop UI. Keep the VM, immutable installation and old receipts intact.
const guest = (script, input) =>
  execFileSync(
    program,
    [...prefix, '/bin/bash', '--noprofile', '--norc', '-ec', 'set -o pipefail\ncd "$HOME"\n' + script],
    { env, input, timeout: 120000, maxBuffer: 2 * 1024 * 1024 },
  );
function manifest(pair) {
  assert(typeof pair.packageDigest === 'string' && /^[a-f0-9]{64}$/.test(pair.packageDigest));
  const kit = pair.versioned ? 'omnicode-v2-' + pair.packageDigest : 'omnicode-v2';
  const raw = guest('test "$(realpath ' + kit + ')" = "$HOME/' + kit + '" && cat ' + kit + '/manifest.json');
  assert.equal(hash(raw), pair.packageDigest);
  const m = JSON.parse(raw);
  assert.equal(m.files['bin/node'], executableDigest);
  assert.equal(m.platform, 'linux-arm64');
  return m;
}
function stale(m) {
  const source = dirname(import.meta.dirname);
  return [
    ['infrastructure/execution', 'execution', 'index'],
    ['infrastructure/execution', 'execution', 'qualification-v1'],
    ['kernel/composition', 'composition', 'qualification-v1'],
    ['kernel/composition', 'composition', 'development-v1'],
    ['runtime/contracts', 'rt-contracts', 'tool-policy-v1'],
    ['runtime/contracts', 'rt-contracts', 'rejection-v1'],
    ['runtime/contracts', 'rt-contracts', 'observation-v1'],
    ['runtime/context', 'rt-context', 'index'],
    ['runtime/loop', 'rt-loop', 'attempt'],
    ['runtime/providers', 'rt-providers', 'failures'],
    ['runtime/providers', 'rt-providers', 'transport'],
    ['runtime/providers', 'rt-providers', 'replay'],
    ['runtime/gateway', 'rt-gateway', 'observation-v1'],
    ['runtime/core', 'rt-core', 'index'],
    ['runtime/loop', 'rt-loop', 'index'],
    ['runtime/composition', 'rt-composition', 'managed-v1'],
    ['runtime/composition', 'rt-composition', 'worker-slots'],
    ['runtime/composition', 'rt-composition', 'dispatch-v1'],
    ['runtime/composition', 'rt-composition', 'dispatch-binding'],
    ['runtime/recovery', 'rt-recovery', 'index'],
    ['owa/adapters', 'owa-adapters', 'dispatch-v1'],
    ['owa/adapters', 'owa-adapters', 'capacity'],
    ['owa/adapters', 'owa-adapters', 'channel-binding'],
    ['owa/adapters', 'owa-adapters', 'facts-v1'],
    ['arcs/sdk', 'arcs-sdk', 'index'],
    ['arcs/sdk', 'arcs-sdk', 'dependencies'],
    ['arcs/sdk', 'arcs-sdk', 'governance'],
    ['owa/composition', 'owa-composition', 'relationships'],
    ['owa/composition', 'owa-composition', 'notice-state'],
    ['owa/composition', 'owa-composition', 'delivery'],
    ['owa/core', 'owa-core', 'main'],
    ['owa/adapters', 'owa-adapters', 'index'],
    ['owa/composition', 'owa-composition', 'index'],
    ['owa/composition', 'owa-composition', 'reporting'],
    ['owa/composition', 'owa-composition', 'summary-prompt'],
    ['owa/composition', 'owa-composition', 'intervention'],
    ['owa/composition', 'owa-composition', 'handoff'],
    ['runtime/tools', 'rt-tools', 'projection-v2'],
    ['runtime/tools', 'rt-tools', 'parameters'],
    ['runtime/tools', 'rt-tools', 'index'],
    ['coding/core', 'cp-core', 'development-limits'],
    ['coding/core', 'cp-core', 'operations'],
    ['coding/host', 'engineering-host', 'result'],
    ['product/composition', 'product-host', 'turn-approval'],
    ['coding/core', 'cp-core', 'tree'],
    ['coding/core', 'cp-core', 'scope'],
    ['coding/core', 'cp-core', 'path-matcher'],
    ['coding/host', 'engineering-host', 'candidate-scope'],
    ['coding/host', 'engineering-host', 'workspace-v1'],
    ['coding/host', 'engineering-host', 'ledger'],
    ['product/persistence', 'product-store', 'sqlite'],
    ['coding/host', 'engineering-host', 'snapshot-v1'],
    ['infrastructure/project-store', 'project-store', 'vault'],
    ['infrastructure/project-store', 'project-store', 'sqlite'],
    ['sandbox/providers', 'sb-providers', 'input-limits'],
    ['runtime/budget', 'rt-budget', 'index'],
    ['runtime/budget', 'rt-budget', 'input-v1'],
    ['runtime/providers', 'rt-providers', 'catalogue-v1'],
    ['runtime/providers', 'rt-providers', 'catalogue'],
    ...['definition', 'official', 'china', 'aggregators', 'cloud', 'compatible'].map((section) => [
      'runtime/providers',
      'rt-providers',
      'catalogue/' + section,
    ]),
    ['sandbox/providers', 'sb-providers', 'container'],
    ['owa/composition', 'owa-composition', 'module-progress'],
    ['owa/composition', 'owa-composition', 'progress'],
    ['owa/composition', 'owa-composition', 'work-store'],
    ['owa/composition', 'owa-composition', 'receipt-pages'],
    ['sandbox/providers', 'sb-providers', 'engine'],
    ['coding/host', 'engineering-host', 'diagnostics'],
    ['coding/host', 'engineering-host', 'index'],
    ['sandbox/providers', 'sb-providers', 'development-guest'],
    ['product/composition', 'product-host', 'diagnostics'],
    ['owa/core', 'owa-core', 'scheduler'],
    ['owa/core', 'owa-core', 'index'],
    ['owa/contracts', 'ow-contracts', 'record-v1'],
    ['owa/core', 'owa-core', 'registry'],
    ['owa/core', 'owa-core', 'graph'],
    ['owa/core', 'owa-core', 'policy'],
    ['owa/composition', 'owa-composition', 'evidence'],
    ['owa/composition', 'owa-composition', 'communication'],
    ['protocols', 'protocols', 'json'],
    ['protocols', 'protocols', 'record-v1'],
    ['owa/core', 'owa-core', 'proposals'],
    ['owa/core', 'owa-core', 'repair'],
    ['owa/core', 'owa-core', 'capacity'],
    ['owa/core', 'owa-core', 'watchdog'],
    ['owa/core', 'owa-core', 'intervention-request'],
    ['owa/composition', 'owa-composition', 'control-store'],
    ['product/web', 'wb-contracts', 'schema'],
    ['product/composition', 'product-host', 'bridge'],
    ['product/composition', 'product-host', 'candidate-transfer'],
    ['product/composition', 'product-host', 'guest'],
    ['product/composition', 'product-host', 'link'],
    ['product/composition', 'product-host', 'turn-budget'],
    ['product/composition', 'product-host', 'model-context'],
    ['product/composition', 'product-host', 'verification'],
    ['product/composition', 'product-host', 'engineering'],
    ['product/composition', 'product-host', 'build-files'],
    ['product/composition', 'product-host', 'build-target'],
    ['product/composition', 'product-host', 'worker-steps'],
    ['product/composition', 'product-host', 'worker-receipts'],
    ['product/composition', 'product-host', 'worker-directory'],
    ['product/composition', 'product-host', 'worker-repair'],
    ['product/composition', 'product-host', 'worker-model'],
    ['product/composition', 'product-host', 'worker-progress'],
    ['product/composition', 'product-host', 'subagent'],
    ['product/composition', 'product-host', 'development-team'],
    ['product/composition', 'product-host', 'module-read'],
    ['product/composition', 'product-host', 'module-tools'],
    ['product/composition', 'product-host', 'module-view'],
    ['product/composition', 'product-host', 'module-search'],
    ['product/composition', 'product-host', 'module-proposal'],
    ['product/composition', 'product-host', 'dispatch-budget'],
    ['product/composition', 'product-host', 'module-progress'],
    ['product/composition', 'product-host', 'harness-prompts'],
    ['product/composition', 'product-host', 'team-tasks'],
    ['product/composition', 'product-host', 'main'],
    ['product/composition', 'product-host', 'review'],
  ].some(
    ([src, name, file]) =>
      hash(readFileSync(join(source, src, 'dist', file + '.js'))) !==
      m.files['lib/node_modules/@omnioperator/' + name + '/dist/' + file + '.js'],
  );
}
function upgrade() {
  const source = dirname(import.meta.dirname);
  assert.equal(import.meta.dirname, join(source, 'scripts'));
  const built = JSON.parse(
    execFileSync(process.execPath, [join(import.meta.dirname, 'product-package.mjs')], {
      encoding: 'utf8',
      cwd: source,
      timeout: 165000,
      env: {
        ...env,
        OMNI_PRODUCT_PLATFORM: 'linux-arm64',
        OMNI_PRODUCT_NODE: process.env.OMNI_GUEST_NODE ?? '',
      },
    }),
  );
  const { sha, manifestSha256: digest } = built;
  const archive = readFileSync(built.archive);
  assert.equal(hash(archive), sha);
  assert(/^[a-f0-9]{64}$/.test(digest));
  assert.equal(hash(readFileSync(join(built.path, 'manifest.json'))), digest);
  const pair = { ...old, boot, versioned: true, packageDigest: digest };
  guest(
    `
umask 077
kit="omnicode-v2-${digest}"
if [[ ! -e "$kit" && ! -L "$kit" ]]; then
  stage="$(mktemp -d "$HOME/.kit-XXXXXXXX")"
  cat > "$stage/kit.tgz"
  cd "$stage"
  echo '${sha}  kit.tgz' | sha256sum --check --status
  mkdir kit
  tar -xzf kit.tgz -C kit --no-same-owner
  cd kit
  echo '${digest}  manifest.json' | sha256sum --check --status
  mv -Tn "$stage/kit" "$HOME/$kit"
  unlink "$stage/kit.tgz"
  rmdir "$stage"
else
  cat >/dev/null
fi
cd "$HOME/$kit"
echo '${digest}  manifest.json' | sha256sum --check --status
"$HOME/omnicode-v2/bin/node" --input-type=module <<'CHECK'
import { readFileSync,realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const m=JSON.parse(readFileSync('manifest.json'));
assert.equal(m.platform,'linux-'+process.arch);
assert.equal(m.node,process.versions.node);
for(const [name,sha] of Object.entries(m.files)){
 const file=resolve(name);
 assert(file.startsWith(process.cwd()+'/') && realpathSync(file)===file);
 assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),sha);
}
CHECK
`,
    archive,
  );
  assert(!stale(manifest(pair)));
  return pair;
}
let pairing = { ...old, boot };
let updated = false,
  previousBoot = old.boot;
if (resume) {
  const current = JSON.parse(read('bridge.json', currentDirectory));
  assert.equal(hash(read('bridge.key', currentDirectory)), keyDigest);
  previousBoot = current.boot;
  if (current.versioned === true) {
    assert(!windows);
    pairing = { ...pairing, versioned: true, packageDigest: current.packageDigest };
  }
  assert.deepEqual({ ...pairing, boot: current.boot }, current);
  if (current.versioned || sync) {
    const existing = manifest(current);
    if (sync && stale(existing)) {
      pairing = upgrade();
      updated = true;
    }
  }
  if (current.boot === boot && !updated) {
    console.log(JSON.stringify({ instance, changedBoot: false }));
    process.exit(0);
  }
}
mkdirSync(dest, { mode: 0o700 });
const next = realpathSync(dest);
function write(name, bytes) {
  writeFileSync(join(next, name), bytes, { flag: 'wx', flush: true, mode: 0o600 });
}
write('bridge.key', secret);
write('bridge.json', JSON.stringify(pairing));
write('fixture.json', JSON.stringify({ directory: next, image, executableDigest }));
console.log(
  JSON.stringify({
    instance,
    changedBoot: previousBoot !== boot,
    updated,
    fixture: join(next, 'fixture.json'),
  }),
);

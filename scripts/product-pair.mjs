// Re-verify a dedicated guest after reboot. Only the local auto-installer
// uses --resume to start a verified, stopped instance and reuse a live pair.
// Never update a project's active approval, receipt or prior pairing in place.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

const [source, dest, ...extra] = process.argv.slice(2);
const resume = extra.length === 2 && extra[0] === '--resume' && isAbsolute(extra[1]);
assert((!extra.length || resume) && !process.env.CI && isAbsolute(source) && isAbsolute(dest));
const windows = process.platform === 'win32';
assert(windows ? process.arch === 'x64' : process.platform === 'darwin' && process.arch === 'arm64');
const directory = realpathSync(source);
function read(name) {
  const file = join(directory, name);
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
const { image, executableDigest } = JSON.parse(read('fixture.json'));
const secret = read('bridge.key');
const { instance, home, program } = old;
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
if (resume) {
  const current = JSON.parse(readFileSync(join(extra[1], 'bridge.json'), 'utf8'));
  assert.equal(hash(readFileSync(join(extra[1], 'bridge.key'))), keyDigest);
  assert.equal(JSON.stringify({ ...old, boot: current.boot }), JSON.stringify(current));
  if (current.boot === boot) {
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
write('bridge.json', JSON.stringify({ ...old, boot }));
write('fixture.json', JSON.stringify({ directory: next, image, executableDigest }));
console.log(
  JSON.stringify({ instance, changedBoot: resume || boot !== old.boot, fixture: join(next, 'fixture.json') }),
);

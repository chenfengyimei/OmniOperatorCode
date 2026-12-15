// Explicit short credential crash lab. Only the child in the temporary
// profile gets the filesystem hook. No credentials or switches in the kit.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const win = process.platform === 'win32';
if (import.meta.main) main();
function main() {
  assert(win || process.platform === 'linux');
  const kit = realpathSync(process.argv[2]);
  const boundaries = process.argv[3] === '--boundaries';
  assert.equal(process.argv.length, boundaries ? 4 : 3);
  const bin = join(kit, 'bin', win ? 'node.exe' : 'node');
  const vault = pathToFileURL(join(kit, 'lib/node_modules/@omnioperator/product-daemon/dist/vault.js'));
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omni-vault-')));
  const env = {
    HOME: dir,
    USERPROFILE: dir,
    XDG_RUNTIME_DIR: join(dir, 'runtime'),
    OMNICODE_HOME: join(dir, 'profile'),
    ...(win ? { SystemRoot: process.env.SystemRoot, TMP: dir, TEMP: dir } : { PATH: '/usr/bin:/bin' }),
  };
  try {
    mkdirSync(env.XDG_RUNTIME_DIR, { mode: 0o700 });
    const cut = join(dir, 'cut.mjs');
    writeFileSync(
      cut,
      `
    import fs from 'node:fs';
    import { join } from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (to !== join(process.env.OMNICODE_HOME, 'go.vault')) return rename(from, to);
      if (process.env.CUT === 'before') process.exit(72);
      rename(from, to);
      process.exit(73);
    };
    syncBuiltinESMExports();
  `,
      { flag: 'wx', mode: 0o600 },
    );
    // Linux runs the entire test in a newly created bus, home and keyring.
    // No existing DBUS_SESSION_BUS_ADDRESS, XDG or login keychain is inherited.
    const probe = join(dir, 'probe.mjs');
    writeFileSync(
      probe,
      `
    import { credential } from ${JSON.stringify(vault.href)};
    import {readFileSync} from 'node:fs';
    const wanted = readFileSync(0,'utf8');
    if(credential(process.env.OMNICODE_HOME) !== (wanted || undefined)) process.exit(4);
  `,
      { flag: 'wx', mode: 0o600 },
    );
    const task = join(dir, 'exercise.mjs');
    writeFileSync(
      task,
      `import { exercise } from ${JSON.stringify(import.meta.url)};
    exercise(${JSON.stringify(join(kit, 'system.mjs'))},${boundaries});
  `,
      { flag: 'wx', mode: 0o600 },
    );
    const result = win
      ? spawnSync(bin, [task], { cwd: dir, env, timeout: 90000 })
      : spawnSync(
          '/usr/bin/dbus-run-session',
          [
            '--',
            '/bin/sh',
            '-ec',
            'gnome-keyring-daemon --unlock --components=secrets >/dev/null; gnome-keyring-daemon --start --components=secrets >/dev/null; exec "$@"',
            'test',
            bin,
            task,
          ],
          { cwd: dir, env, timeout: 90000, input: `${randomBytes(24).toString('hex')}\n` },
        );
    assert.equal(result.status, 0, 'rotation or recovery failed');
    console.log(
      JSON.stringify({
        platform: process.platform,
        beforeSwitch: win ? 'old' : 'new',
        afterSwitch: 'new',
        reopens: 2,
        removed: true,
        ...(boundaries && !win ? { lockedTest: 'separate item discarded with private bus and HOME' } : {}),
        ...(boundaries
          ? { rejections: win ? ['corrupt-ciphertext'] : ['no-session-bus', 'locked-keyring'] }
          : {}),
      }),
    );
  } finally {
    rmSync(dir, { force: true, recursive: true, maxRetries: 4 });
  }
}
export function exercise(system, boundaries = false) {
  const lab = realpathSync(process.cwd());
  const profile = join(lab, 'profile');
  assert.equal(process.env.HOME, lab);
  assert.equal(process.env.XDG_RUNTIME_DIR, join(lab, 'runtime'));
  assert.equal(process.argv[1], join(lab, 'exercise.mjs'));
  assert(!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY);
  assert(profile === process.env.OMNICODE_HOME);
  assert(!win || process.env.SystemRoot);
  const keys = Array.from({ length: 3 }, () => randomBytes(24).toString('hex'));
  function run(args, input = '', cut = '') {
    const r = spawnSync(process.execPath, args, {
      env: { ...process.env, CUT: cut },
      input,
      timeout: 12000,
      encoding: 'utf8',
    });
    assert(!keys.some((k) => (r.stdout + r.stderr).includes(k)));
    assert.equal(r.status, cut === 'before' ? 72 : cut === 'after' ? 73 : 0);
  }
  run([system, 'credential', 'set'], keys[0]);
  run(['probe.mjs'], keys[0]);
  for (const point of ['before', 'after']) {
    const next = keys[point === 'before' ? 1 : 2];
    run(['--import', './cut.mjs', system, 'credential', 'set'], next, point);
    for (let i = 0; i < 2; i++) {
      run([system, 'credential', 'status']);
      run(['probe.mjs'], win && point === 'before' ? keys[0] : next);
    }
    for (const file of readdirSync(profile)) {
      const bytes = readFileSync(join(profile, file));
      assert(!keys.some((k) => bytes.includes(k)));
    }
  }
  function refused(env) {
    const before = readFileSync(join(profile, 'go.vault'));
    for (let n = 0; n < 2; n++) {
      const result = spawnSync(process.execPath, [system, 'credential', 'status'], {
        env,
        encoding: 'utf8',
        timeout: 16000,
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /^Refused\./);
      assert.equal(result.stdout, '');
      assert(!keys.some((k) => result.stderr.includes(k)));
      assert(readFileSync(join(profile, 'go.vault')).equals(before));
    }
  }
  if (boundaries && win) {
    const file = join(profile, 'go.vault');
    const original = readFileSync(file);
    const changed = Buffer.from(original.toString('utf8'), 'base64');
    assert(changed.length > 32);
    changed[Math.floor(changed.length / 2)] ^= 1;
    writeFileSync(file, changed.toString('base64'));
    refused(process.env);
    writeFileSync(file, original);
    run(['probe.mjs'], keys[2]);
  }
  if (boundaries && !win) {
    assert(process.platform === 'linux' && process.env.DBUS_SESSION_BUS_ADDRESS);
    // No display, service auto-start or fallback to the caller's login bus.
    const empty = { ...process.env };
    delete empty.DBUS_SESSION_BUS_ADDRESS;
    empty.XDG_RUNTIME_DIR = join(profile, 'missing-runtime');
    refused(empty);
    run(['probe.mjs'], keys[2]);
  }
  run([system, 'credential', 'remove']);
  run(['probe.mjs']);
  if (boundaries && !win) {
    // A second isolated binding for the lock case. No unlocking, prompting
    // or deleting a locked item. The outer lab discards this temporary HOME.
    run([system, 'credential', 'set'], keys[2]);
    const base = '/org/freedesktop/secrets';
    const collection = base + '/collection/login';
    function call(path, method, ...args) {
      const r = spawnSync(
        '/usr/bin/gdbus',
        [
          'call',
          '--session',
          '--dest',
          'org.freedesktop.secrets',
          '--object-path',
          path,
          '--method',
          method,
          ...args,
        ],
        { encoding: 'utf8', timeout: 5000 },
      );
      assert.equal(r.status, 0);
      return r.stdout.trim();
    }
    const locked = () =>
      call(collection, 'org.freedesktop.DBus.Properties.Get', 'org.freedesktop.Secret.Collection', 'Locked');
    assert.equal(locked(), '(<false>,)');
    call(base, 'org.freedesktop.Secret.Service.Lock', "[objectpath '" + collection + "']");
    assert.equal(locked(), '(<true>,)');
    refused(process.env);
    assert.equal(locked(), '(<true>,)');
  }
}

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
    exercise(${JSON.stringify(join(kit, 'system.mjs'))});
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
      }),
    );
  } finally {
    rmSync(dir, { force: true, recursive: true, maxRetries: 4 });
  }
}
export function exercise(system) {
  const profile = join(realpathSync(process.cwd()), 'profile');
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
  run([system, 'credential', 'remove']);
  run(['probe.mjs']);
}

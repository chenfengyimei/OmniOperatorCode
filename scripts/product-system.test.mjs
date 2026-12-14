// Isolated profiles only. Never load a login item or contact a user's keyring.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { realpathSync, mkdtempSync, readFileSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
const kit = realpathSync(process.argv[2]),
  win = process.platform === 'win32';
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'omni-system-')));
const target = join(temp, 'installed app'),
  profile = join(temp, 'profile');
const binary = join(kit, 'bin', win ? 'node.exe' : 'node');
const secret = randomBytes(24).toString('hex');
const exec = (file, args, fail = false, input = '') => {
  const r = spawnSync(binary, [join(kit, file + '.mjs'), ...args], {
    cwd: temp,
    input,
    encoding: 'utf8',
    timeout: 20000,
    env: {
      HOME: temp,
      USERPROFILE: temp,
      APPDATA: join(temp, 'Roaming'),
      LOCALAPPDATA: join(temp, 'Local'),
      XDG_CONFIG_HOME: join(temp, 'xdg'),
      OMNICODE_HOME: profile,
      ...(win ? { SystemRoot: process.env.SystemRoot } : {}),
    },
  });
  assert(!String(r.stdout + r.stderr).includes(secret));
  assert.equal(r.status, fail ? 1 : 0, JSON.stringify([file, args, r.status, r.stderr]));
  if (!fail) return JSON.parse(r.stdout);
};
try {
  exec('manage', ['install', target]);
  const login = (action, fail = false) => exec('system', ['login', action, target], fail);
  const preview = login('plan');
  const rel = relative(temp, preview.file);
  assert(!isAbsolute(rel) && !rel.startsWith('..') && !preview.enabled);
  assert(!existsSync(preview.file));
  const entry = join(target, 'bin', 'start.mjs');
  const original = readFileSync(entry);
  writeFileSync(entry, 'throw Error()');
  login('enable', true);
  assert(!existsSync(preview.file));
  writeFileSync(entry, original);
  const active = login('enable');
  assert(active.enabled && active.sha256 === preview.sha256);
  assert.deepEqual(login('enable'), active);
  assert.deepEqual(login('status'), active);
  const body = readFileSync(preview.file, 'utf8');
  assert(body.includes('daemon') && body.includes('start') && !body.includes('OPENCODE_GO_API_KEY'));
  if (process.platform === 'darwin')
    assert.equal(spawnSync('/usr/bin/plutil', ['-lint', preview.file]).status, 0);
  writeFileSync(preview.file, 'foreign');
  login('disable', true);
  login('enable', true);
  assert.equal(readFileSync(preview.file, 'utf8'), 'foreign');
  writeFileSync(preview.file, body);
  assert(!login('disable').enabled && !login('disable').enabled);
  assert.equal(exec('system', ['credential', 'status']).configured, false);
  exec('system', ['credential', 'set'], true, 'x\nsecond');
  if (win) {
    const file = join(profile, 'go.vault');
    assert(exec('system', ['credential', 'set'], false, secret).configured);
    assert(!readFileSync(file, 'utf8').includes(secret));
    const before = readFileSync(file, 'utf8');
    assert(exec('system', ['credential', 'set'], false, secret + '2').configured);
    assert(readFileSync(file, 'utf8') !== before);
    assert(!exec('system', ['credential', 'remove']).configured && !existsSync(file));
  }
  exec('manage', ['uninstall', target]);
  console.log(
    JSON.stringify({
      platform: process.platform,
      login: 'isolated registration, conflict and removal',
      sessionStart: false,
      credential: win ? 'DPAPI store, read, rotate, remove' : 'missing and invalid input',
    }),
  );
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 4 });
}

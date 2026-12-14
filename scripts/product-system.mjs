// Owner-only packaged utility. No IPC method can provision credentials or opt into login.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  lstatSync,
  realpathSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  linkSync,
  unlinkSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, isAbsolute, dirname } from 'node:path';
import { home } from './lib/node_modules/@omnioperator/product-transport/dist/index.js';
import { exclusive } from './lib/node_modules/@omnioperator/product-store/dist/index.js';
import { provision } from './lib/node_modules/@omnioperator/product-daemon/dist/vault.js';
const hash = (x) => createHash('sha256').update(x).digest('hex');
const windows = process.platform === 'win32';
function trusted(path) {
  const st = lstatSync(path);
  assert(st.isFile() && st.nlink === 1 && st.size < 180000000 && realpathSync(path) === path);
  assert(windows || (st.uid === process.getuid() && !(st.mode & 0o022)));
  return readFileSync(path);
}
function render(profile, installation, removing) {
  assert(installation && isAbsolute(installation));
  const base = realpathSync(installation);
  const launcher = join(base, 'bin', windows ? 'omnicode.cmd' : 'omnicode');
  if (!removing) {
    const meta = JSON.parse(trusted(join(base, 'installation.json')));
    assert(meta.format === 1 && /^[a-f0-9]{64}$/.test(meta.current));
    assert(hash(trusted(join(base, 'bin', windows ? 'node.exe' : 'node'))) === meta.bootstrap);
    assert(
      hash(trusted(launcher)) === meta.launcher &&
        hash(trusted(join(base, 'bin', 'start.mjs'))) === meta.entry,
    );
    assert(hash(trusted(join(base, 'versions', meta.current, 'manifest.json'))) === meta.current);
  }
  const tag = 'org.omnioperator.omnicode.' + hash(profile).slice(0, 24);
  assert(!/\p{Cc}/u.test(profile + launcher));
  if (process.platform === 'darwin') {
    const xml = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return [
      join(homedir(), 'Library', 'LaunchAgents', tag + '.plist'),
      '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Label</key><string>' +
        tag +
        '</string>' +
        '<key>ProgramArguments</key><array><string>' +
        xml(launcher) +
        '</string><string>daemon</string><string>start</string></array>' +
        '<key>EnvironmentVariables</key><dict><key>OMNICODE_HOME</key><string>' +
        xml(profile) +
        '</string></dict>' +
        '<key>AbandonProcessGroup</key><true/><key>RunAtLoad</key><true/></dict></plist>\n',
    ];
  }
  assert(!/[%!"$&\x60\\^|<>]/.test(windows ? (profile + launcher).replaceAll('\\', '') : profile + launcher));
  if (windows) {
    const app = process.env.APPDATA;
    assert(app && isAbsolute(app));
    return [
      join(app, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', tag + '.cmd'),
      '@echo off\r\nchcp 65001 >nul\r\nsetlocal DisableDelayedExpansion\r\nset "OMNICODE_HOME=' +
        profile +
        '"\r\n"' +
        launcher +
        '" daemon start\r\n',
    ];
  }
  assert.equal(process.platform, 'linux');
  const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  assert(isAbsolute(xdg));
  return [
    join(xdg, 'autostart', tag + '.desktop'),
    '[Desktop Entry]\nType=Application\nName=OmniOperatorCode\nTerminal=false\nExec=/usr/bin/env "OMNICODE_HOME=' +
      profile +
      '" "' +
      launcher +
      '" daemon start\n',
  ];
}
function login(profile, action, installation) {
  assert(['enable', 'disable', 'status', 'plan'].includes(action));
  const [path, body] = render(profile, installation, action === 'disable');
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing) assert(trusted(path).equals(Buffer.from(body)), 'CONFLICT');
  if (action === 'enable' && !existing) {
    const parent = dirname(path);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    assert(realpathSync(parent) === parent);
    const st = lstatSync(parent);
    assert(windows || (st.uid === process.getuid() && !(st.mode & 0o022)));
    const temp = join(parent, '.omnicode-' + randomUUID());
    writeFileSync(temp, body, { mode: 0o600, flag: 'wx', flush: true });
    try {
      linkSync(temp, path);
    } finally {
      unlinkSync(temp);
    }
  } else if (action === 'disable' && existing) unlinkSync(path);
  return { file: path, sha256: hash(body), enabled: !!lstatSync(path, { throwIfNoEntry: false }) };
}
async function input() {
  assert(!process.stdin.isTTY);
  const parts = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    assert(length <= 514);
    parts.push(chunk);
  }
  return Buffer.concat(parts)
    .toString('utf8')
    .replace(/\r?\n$/, '');
}
try {
  process.umask(0o077);
  const [kind, action, path, ...extra] = process.argv.slice(2);
  assert(!extra.length);
  const root = home();
  const release = exclusive(join(root, 'registry.sqlite.lock'));
  try {
    if (kind === 'login') console.log(JSON.stringify(login(root, action, path)));
    else {
      assert(kind === 'credential' && !path && ['set', 'remove', 'status'].includes(action));
      console.log(JSON.stringify(provision(root, action, action === 'set' ? await input() : '')));
    }
  } finally {
    release();
  }
} catch {
  console.error(
    'Refused. Stop this profile and check the system store, ownership and installation. Use credential set|status|remove or login plan|enable|status|disable <installed-directory>.',
  );
  process.exitCode = 1;
}

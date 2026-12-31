import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inbox, requestWindow, windowRequests } from '../services/web/dist/reopen.js';
import { desktopSpawnOptions, desktopTarget, launchDocument } from '../services/web/src/desktop.ts';
import {
  backend,
  decodeSelection,
  pendingDirectory,
  directories,
  chooseEngine,
  engineRegistration,
} from '../services/web/src/directory.ts';

for (const platform of ['win32', 'darwin', 'linux']) {
  const env = { DISPLAY: ':9', SystemRoot: 'C:\\Windows' };
  assert(backend(platform, true, env, () => true));
  const ordinary = desktopTarget(platform, true, false, env, () => true);
  assert(ordinary && !ordinary.app);
  assert(desktopTarget(platform, true, true, env, () => true)?.app);
  assert.deepEqual(
    desktopTarget(platform, true, true, env, (file) => file === ordinary.file),
    ordinary,
  );
  assert(!desktopTarget(platform, false, true, env, () => true));
  assert(!desktopTarget(platform, true, true, env, () => false));
  for (const key of ['CI', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY'])
    assert(!desktopTarget(platform, true, true, { ...env, [key]: 'test' }, () => true));
  for (const key of ['CI', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']) {
    assert(!backend(platform, true, { ...env, [key]: 'test' }, () => true));
  }
  assert(!backend(platform, false, env, () => true));
  assert(!backend(platform, true, env, () => false));
}
assert(!desktopTarget('linux', true, true, {}, () => true));
assert(!desktopTarget('win32', true, true, { SystemRoot: 'C:\\temp' }, () => true));
assert.deepEqual(desktopSpawnOptions('win32'), {
  stdio: 'ignore',
  detached: true,
  shell: false,
  windowsHide: true,
});
assert.equal(desktopSpawnOptions('darwin').windowsHide, false);
const token = 'a'.repeat(64);
assert.throws(() => launchDocument('https://other.invalid', token));
assert.throws(() => launchDocument('http://127.0.0.1:12345/', token));
assert.throws(() => launchDocument('http://127.0.0.1:12345', '123456'));
const html = launchDocument('http://127.0.0.1:12345', token);
assert.equal(html.split(token).length, 2);
assert(html.includes('action="http://127.0.0.1:12345/launch" method="post"'));
assert(!backend('linux', true, {}, () => true));
assert(!backend('win32', true, { SystemRoot: 'D:\\custom' }, () => true));
assert.equal(
  backend('linux', true, { WAYLAND_DISPLAY: 'wayland-0' }, (p) => p === '/usr/bin/zenity')?.file,
  '/usr/bin/zenity',
);
assert.equal(backend('darwin', true, {}, () => true)?.file, '/usr/bin/osascript');
assert(!backend('unknown', true, {}, () => true));
assert.equal(decodeSelection(''), '');
assert.equal(decodeSelection('\r\n', true), '');
assert.throws(() => decodeSelection('relative\n'));
const root = realpathSync(mkdtempSync(join(tmpdir(), 'oc-pick-')));
try {
  const unknownEngine = join(root, 'unknown-engine');
  mkdirSync(unknownEngine, { mode: 0o700 });
  writeFileSync(
    join(unknownEngine, 'fixture.json'),
    JSON.stringify({
      kind: 'unknown-v2',
      image: 'sha256:' + 'a'.repeat(64),
      executableDigest: 'b'.repeat(64),
    }),
    { mode: 0o600 },
  );
  assert.throws(() => engineRegistration(unknownEngine), /INVALID/);
  // A Windows filesystem timestamp can lead the process clock by a tick.
  // Move only the test clock. Exercise the real marker and response paths.
  for (const scenario of ['tick', 'future', 'expired', 'replaced', 'changed', 'revoked', 'late']) {
    const instance = randomUUID(),
      project = randomUUID();
    const dir = inbox(root, instance);
    const marker = () => join(dir, readdirSync(dir)[0]);
    const wall = Date.now;
    let opened = 0,
      checks = 0,
      now;
    const requests = windowRequests(
      root,
      instance,
      async (id, revision) => {
        assert.equal(id, project);
        assert.equal(revision, 2);
        checks++;
        if (scenario === 'replaced') {
          const path = marker();
          renameSync(path, join(root, 'old-marker'));
          writeFileSync(path, '');
        }
        if (scenario === 'changed') writeFileSync(marker(), 'changed');
        if (scenario === 'late') now += 8000;
        if (scenario === 'revoked') throw Error('LOCKED');
      },
      (id, path) => {
        assert.equal(id, project);
        opened++;
        writeFileSync(path, 'one-use test document', { flag: 'wx' });
      },
    );
    try {
      const result = requestWindow(root, instance, project, 2).catch((error) => error);
      const stamp = Math.floor(lstatSync(marker()).mtimeMs);
      now =
        stamp +
        (scenario === 'tick' ? -12 : scenario === 'future' ? -3000 : scenario === 'expired' ? 8000 : 0);
      Date.now = () => now;
      if (scenario === 'tick') {
        const pending = requests.poll();
        assert.equal(checks, 0);
        now = stamp;
        await pending;
        assert.equal(checks, 1);
        assert.equal(opened, 1);
        assert.equal(typeof (await result), 'string');
      } else {
        await assert.rejects(requests.poll());
        assert.equal(checks, ['expired', 'future'].includes(scenario) ? 0 : 1);
        assert.equal(opened, 0);
        assert.equal((await result).message, 'UNAVAILABLE');
      }
      await requests.poll();
      assert.deepEqual(readdirSync(dir), []);
    } finally {
      Date.now = wall;
      requests.close();
    }
  }
  console.log('Window handoff: one clock tick waited, stale, altered and untrusted requests rejected');
  const path = join(root, '演示 work'),
    second = join(root, '第二');
  mkdirSync(path);
  mkdirSync(second);
  assert.equal(decodeSelection(path + '\r\n', true), path);
  for (const extra of ['\nextra', '\r', '\u202e', '\u001b[0m'])
    assert.throws(() => decodeSelection(path + extra + '\n'));
  const abort = new AbortController();
  const panels = [];
  const native = directories(async (signal, info) => {
    assert.equal(signal, abort.signal);
    panels.push(info?.message);
    return info ? 'ok' : path;
  });
  const selected = await native.choose(second, abort.signal);
  assert.equal(selected.path, path);
  selected.check(path);
  assert(panels[1].includes(path) && panels[1].includes(second));
  await native.show(second, abort.signal);
  assert.equal(panels[2], second);
  assert.equal(
    await chooseEngine(abort.signal, async (_signal, info, engine) => {
      assert(!info && engine);
      return '';
    }),
    undefined,
  );
  abort.abort();
  assert.equal(await native.choose(second, abort.signal), undefined);
  const choice = pendingDirectory(path, 100);
  assert.throws(() => choice.confirm('bad', 101));
  assert.throws(() => choice.confirm(choice.code, 102));
  const expired = pendingDirectory(path, 100);
  assert.throws(() => expired.confirm(expired.code, 90100));
  const backward = pendingDirectory(path, 100);
  assert.throws(() => backward.confirm(backward.code, 99));
  const input = join(root, 'entry');
  symlinkSync(path, input, process.platform === 'win32' ? 'junction' : 'dir');
  const alias = pendingDirectory(input, 100);
  assert.equal(alias.path, path);
  rmSync(input);
  symlinkSync(second, input, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => alias.confirm(alias.code, 101));
  const valid = pendingDirectory(path, 101);
  const check = valid.confirm(valid.code, 102);
  check(path);
  assert.throws(() => check(second));
  assert.throws(() => valid.confirm(valid.code, 103));
  const before = pendingDirectory(path, 100);
  renameSync(path, join(root, 'old'));
  mkdirSync(path);
  assert.throws(() => before.confirm(before.code, 120));
  assert.throws(() => check(path));
  console.log(
    'Web picker passed · desktop gates, cancellation, path controls, alias changes, one-time confirmation and physical replacement',
  );
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}

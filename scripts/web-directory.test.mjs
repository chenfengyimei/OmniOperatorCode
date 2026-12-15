import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backend, pendingDirectory, decodeSelection } from '../services/web/src/directory.ts';

for (const platform of ['win32', 'darwin', 'linux']) {
  const env = { DISPLAY: ':9', SystemRoot: 'C:\\Windows' };
  assert(backend(platform, true, env, () => true));
  for (const key of ['SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']) {
    assert(!backend(platform, true, { ...env, [key]: 'test' }, () => true));
  }
  assert(!backend(platform, false, env, () => true));
  assert(!backend(platform, true, env, () => false));
}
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
  const path = join(root, '演示 work'),
    second = join(root, '第二');
  mkdirSync(path);
  mkdirSync(second);
  assert.equal(decodeSelection(path + '\r\n', true), path);
  for (const extra of ['\nextra', '\r', '\u202e', '\u001b[0m'])
    assert.throws(() => decodeSelection(path + extra + '\n'));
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

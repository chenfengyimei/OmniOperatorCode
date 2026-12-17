// No host, guest, engine or project is started by these guard checks.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { entry, instrument } from './web-wsl-handoff.mjs';

const dir = mkdtempSync(join(tmpdir(), 'oc-observer-'));
try {
  const args = {
    instance: 'omnicode-123456abcdef',
    program: 'C:\\Windows\\System32\\wsl.exe',
    calls: join(dir, 'calls'),
    phase: 'before',
    expected: 'f'.repeat(64),
    guest: '/home/omnicode/web-handoff.0123ABCdef',
  };
  const original = '/home/omnicode/omnicode-v2/lib/node_modules/@omnioperator/product-host/dist/guest.js';
  const src = `launch('/usr/bin/bwrap', '--unshare-net', '${original}');`;
  assert.throws(() => instrument(src + src));
  assert.throws(() => instrument(src.replace('guest.js', 'other.js')));
  assert(instrument(src).includes("launch('/usr/bin/bwrap', '--unshare-net', ..."));
  const call = (override = {}) => entry(args.instance, args.program, { ...args, ...override });
  for (const wrong of [
    { instance: 'omnicode-123456abcde0' },
    { program: 'wsl.exe' },
    { expected: 'missing' },
    { phase: 'unknown' },
    { guest: '/tmp/web-handoff.0123ABCdef' },
    { guest: args.guest + '/..' },
  ])
    assert.throws(() => call(wrong));
  assert.deepEqual(call(), [args.guest + '/stop.mjs', 'before', args.expected]);
  assert.deepEqual(call(), [original]);
  assert.throws(() => call());
  assert.equal(readFileSync(args.calls, 'utf8'), '111');
  const timing = { calls: join(dir, 'timing'), phase: 'timing' };
  assert.deepEqual(call(timing), [args.guest + '/stop.mjs', 'timing', args.expected]);
  for (let i = 1; i < 8; i++) assert.deepEqual(call(timing), [original]);
  assert.throws(() => call(timing));
  assert.throws(() => instrument(src, true));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

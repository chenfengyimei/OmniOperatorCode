// No host, guest, engine or project is started by these guard checks.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkCutTrace, entry, instrument } from './web-wsl-handoff.mjs';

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
  const cut = { calls: join(dir, 'receipt-cut'), phase: 'receipt-cut' };
  assert.deepEqual(call(cut), [args.guest + '/stop.mjs', 'receipt-cut', args.expected]);
  assert.deepEqual(call(cut), [original]);
  assert.throws(() => call(cut));
  const trace = (...events) => events.map((event, i) => [event, i]);
  const host = trace('ready', 'renew', 'model', 'exit-0', 'receipt', 'exit-0');
  const guest = trace('ready', 'probe', 'renew', 'qualified', 'model', 'receipt-cut', 'exit-0');
  checkCutTrace(host, guest);
  for (const invalid of [
    host.filter(([name]) => name !== 'receipt'),
    host.with(1, ['committed', 1]),
    host.with(2, ['model', 4]),
    host.with(3, ['exit-3', 3]),
    host.concat([['model', 6]]),
  ])
    assert.throws(() => checkCutTrace(invalid, guest));
  for (const invalid of [
    guest.with(5, ['committed', 5]),
    guest.with(6, ['exit-3', 6]),
    guest.filter(([name]) => name !== 'qualified'),
    guest.filter(([name]) => name !== 'model'),
  ])
    assert.throws(() => checkCutTrace(host, invalid));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

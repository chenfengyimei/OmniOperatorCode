import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { diagnosticArguments, prepareCommand } from '@omnioperator/cp-core';
import { diagnosticCommandArgs } from '../coding/host/dist/diagnostics.js';
// Only the standalone decoder is called here. The guest entry point runs
// exclusively in its own process, with the original platform checks intact.
import { diagnosticArgs, windowsPackageCommand } from '../sandbox/providers/dist/development-guest.js';

test('Windows package arguments are literal tokens, never reparsed shell fragments', () => {
  assert.deepEqual(windowsPackageCommand('NODE.EXE --run=check:app'), { name: 'check:app', suffix: '' });
  assert.deepEqual(windowsPackageCommand('node --run build -- --mode=dev "前端 App" \'one two\' ""'), {
    name: 'build',
    suffix: ' "--mode=dev" "前端 App" "one two" ""',
  });
  assert.deepEqual(windowsPackageCommand('node --run check -- src\\app.js .\\'), {
    name: 'check',
    suffix: ' "src\\app.js" ".\\\\"',
  });
  for (const text of [
    'node --run test | echo other',
    'node --run missing -- "$(echo 42)"',
    'node --run build -- %TEMP%',
    'node --run check -- first; second',
    'node --run name -- "..&whoami"',
    'node --run verify -- "unfinished',
    'node --run test -- un"quoted',
    'node --run test -- a\nnext',
  ])
    assert.equal(windowsPackageCommand(text), undefined, text);
});

for (const windows of [false, true]) {
  const shell = windows ? 'PowerShell' : 'Bash';
  const prefix = windows
    ? ['-NoLogo', '-NoProfile', '-NonInteractive']
    : ['--noprofile', '--norc', '-o', 'pipefail'];
  const flag = windows ? '-Command' : '-c';
  const prepare = (args) =>
    prepareCommand(
      { program: 'bash', shell: true, args, cwd: 'src', timeoutMs: 30000, environmentRefs: [] },
      ['bash'],
      [],
      true,
    ).command;
  test(shell + ' CP12 round trip preserves script boundaries and keeps stdin separate', () => {
    for (const size of [1, 4096, 4097, 8192, 8193, 12000]) {
      for (const symbol of ['x', '界', '🌾']) {
        const line = size === 1 ? '' : '\n"\\双引号"\r\n';
        const command = symbol.repeat(size - Array.from(line).length) + line;
        const input = diagnosticArguments({
          command,
          cwd: 'src',
          stdin: 'private input 🌊',
          timeoutMs: 30000,
        });
        const args = prepare(diagnosticCommandArgs(windows, input.command)).args;
        assert(args.every((a) => Array.from(a).length <= 4096));
        assert(!args.join('').includes('private input'));
        if (size <= 4096) assert.deepEqual(args, [...prefix, flag, command]);
        else {
          assert.equal(args[prefix.length], '--omni-script-v1');
          assert.equal(args[prefix.length + 1], createHash('sha256').update(command).digest('hex'));
          assert.equal(args.length, prefix.length + 2 + Math.ceil(size / 4096));
          assert.throws(() => prepare([...prefix, flag, command]));
        }
        assert.deepEqual(diagnosticArgs(args, windows), [...prefix, flag, command]);
      }
    }
    assert.throws(() => diagnosticCommandArgs(windows, '🌾'.repeat(12001)));
  });
  test(shell + ' refuses damaged script records before dispatch', () => {
    const a = 'a'.repeat(4096),
      b = '界'.repeat(4096),
      c = '🌾'.repeat(3808);
    const good = diagnosticCommandArgs(windows, a + b + c);
    const head = good.slice(0, -3);
    const long = a + b + c + 'x';
    for (const args of [
      [],
      null,
      [flag, 'x'],
      ['-extra', ...good.slice(1)],
      [...prefix, flag, a + b],
      [...prefix, flag, 'x', 'y'],
      [...prefix, flag, '\0'],
      [...prefix, flag, '\ud800'],
      [...prefix, flag, '   '],
      [...prefix, '--omni-script-v2', ...good.slice(prefix.length + 1)],
      [...head, a],
      [...head, a, b],
      [...head, b, a, c],
      [...head, a, a, c],
      [...head, a, b, c, c],
      [...head, a, b, c + 'x'],
      [...head, a, b, ''],
      [...head, a, false],
      [...head, a.slice(1), 'a' + b, c],
      [...head, a + '界', b.slice(1), c],
      [...prefix, '--omni-script-v1', '0'.repeat(64), a, b, c],
      [...prefix, '--omni-script-v1', createHash('sha256').update(long).digest('hex'), a, b, c + 'x'],
    ])
      assert.throws(() => diagnosticArgs(args, windows));
  });
}

// F-C. Only the test harness may prepare these fixed files in a new project.
// The host never executes the code. A real build needs the isolated engineering path.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
export function amountFixture(path: string, home: string, profile: string) {
  const pin = JSON.parse(readFileSync(profile, 'utf8'));
  assert(pin.name === '尘风' && pin.email && isAbsolute(pin.program));
  assert.equal(hash(readFileSync(pin.program)), pin.sha256);
  assert.deepEqual(readdirSync(path), []);
  const git = (...args: string[]) =>
    execFileSync(pin.program, args, {
      encoding: 'utf8',
      cwd: path,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: dirname(pin.program),
        LANG: 'C',
        HOME: home,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        ...(process.platform === 'win32' && { SystemRoot: process.env['SystemRoot'] }),
      },
    }).trim();
  const file = 'packages/fees/index.mjs';
  const test = 'amount.test.mjs';
  const rule = 'RATES.md';
  const files: Record<string, string> = {
    'package.json': '{"private":true,"workspaces":["packages/*"]}\n',
    'packages/amount/package.json': '{"name":"amount","private":true,"exports":"./index.mjs"}\n',
    'packages/amount/index.mjs':
      'export function signedAmount(cents, refund) {\n  return refund ? cents : cents;\n}\n',
    'packages/fees/package.json': '{"name":"fees","private":true,"exports":"./index.mjs"}\n',
    [test]: [
      "import { strictEqual } from 'node:assert';",
      "import test from 'node:test';",
      "import { signedAmount } from './packages/amount/index.mjs';",
      "import { withFee } from './packages/fees/index.mjs';",
      "test('refund sign', () => strictEqual(signedAmount(120, true), -120));",
      "test('payment sign', () => strictEqual(signedAmount(120, false), 120));",
      "test('add fee', () => strictEqual(withFee(120, 5), 125));",
      "test('zero fee', () => strictEqual(withFee(85, 0), 85));",
      '',
    ].join('\n'),
    [rule]: 'Refunds are negative. Add the fee in cents. FIXTURE_PRIVATE_RULE\n',
  };
  function change(version: number) {
    assert([1, 2, 3, 4].includes(version));
    const before = [
      '// UNSELECTED_BEFORE',
      ...Array.from({ length: version - 1 }, (_, i) => '// moved ' + (i + 1)),
    ];
    const selected = 'export function withFee(cents, fee) { // revision ' + version;
    const text = [...before, selected, '  return cents - fee;', '}', '// UNSELECTED_AFTER', ''].join('\r\n');
    files[file] = text;
    writeFileSync(join(path, file), text);
    return { file, line: before.length + 1, selected, digest: hash(text) };
  }
  git('init', '-q', '-b', 'development');
  git('config', '--local', 'user.name', pin.name);
  git('config', '--local', 'user.email', pin.email);
  git('config', '--local', 'core.autocrlf', 'false');
  for (const who of ['AUTHOR', 'COMMITTER'])
    assert(git('var', 'GIT_' + who + '_IDENT').startsWith(pin.name + ' <' + pin.email + '> '));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(path, name)), { recursive: true });
    writeFileSync(join(path, name), text, { flag: 'wx' });
  }
  chmodSync(join(path, rule), 0o444);
  function commit(message: string) {
    git('add', '--', ...Object.keys(files));
    git('commit', '-q', '-m', message);
    assert.equal(git('status', '--porcelain'), '');
    return git('rev-parse', 'HEAD');
  }
  const first = change(1);
  const parent = commit('Synthetic amount baseline');
  const fingerprint = hash(JSON.stringify(files));
  return {
    first,
    fingerprint,
    initial: Object.freeze({ ...files }),
    advance() {
      const next = change(2);
      assert.notEqual(commit('Move the fee function in the synthetic workspace'), parent);
      assert.equal(git('rev-parse', 'HEAD^'), parent);
      return next;
    },
    change,
    check() {
      assert.equal(git('remote'), '');
      assert.equal(git('diff', '--cached', '--name-only'), '');
      assert.equal(git('diff', '--name-only'), file);
      for (const [name, text] of Object.entries(files))
        assert.equal(readFileSync(join(path, name), 'utf8'), text);
      assert.equal(statSync(join(path, rule)).mode & 0o222, 0);
      return {
        files: Object.keys(files).length,
        fingerprint,
        final: hash(JSON.stringify(files)),
        readOnly: true,
        crlf: true,
        remotes: 0,
      };
    },
  };
}

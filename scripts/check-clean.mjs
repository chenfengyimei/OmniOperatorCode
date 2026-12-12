/** Exercise the actual CI command in an exported commit. Never inject faults in the working tree. */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { parseArgs, stripVTControlCharacters } from 'node:util';

const { values } = parseArgs({ options: { 'fresh-store': { type: 'boolean', default: false } } });
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const temp = mkdtempSync(join(tmpdir(), 'omni-clean-'));
const cwd = join(temp, 'source');
const archive = join(temp, 'source.tar');
const env = { ...process.env, CI: 'true' };
const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
env[pathKey] = (env[pathKey] ?? '')
  .split(delimiter)
  .filter((part) => !/[\\/]node_modules[\\/]\.bin[\\/]?$/.test(part))
  .join(delimiter);
if (values['fresh-store']) env.pnpm_config_store_dir = join(temp, 'store');

function pnpm(args, expected) {
  // All command arguments are constants, including on Windows where pnpm can be a .cmd shim.
  const win = process.platform === 'win32';
  const result = spawnSync(win ? 'cmd.exe' : 'pnpm', win ? ['/d', '/c', 'pnpm', ...args] : args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: expected ? 'pipe' : 'inherit',
    timeout: 300000,
  });
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  if (!expected) {
    assert.equal(result.status, 0, `pnpm ${args.join(' ')} failed`);
    return;
  }
  const output = stripVTControlCharacters(result.stdout + result.stderr);
  assert.ok(result.status > 0 && output.includes(expected), `Expected rejection: ${expected}\n${output}`);
  console.log(`Correctly rejected ${expected} (exit ${result.status})`);
}

function reject(file, source, expected) {
  const target = join(cwd, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, source, { flag: 'wx' });
  try {
    pnpm(['run', 'verify'], expected);
  } finally {
    unlinkSync(target);
  }
}

try {
  console.log(
    `Snapshot ${revision}, ${process.platform}/${process.arch}, ${process.version}, fresh store: ${values['fresh-store']}`,
  );
  mkdirSync(cwd);
  execFileSync('git', ['archive', '--format=tar', '-o', archive, revision]);
  execFileSync('tar', ['-xf', archive, '-C', cwd]);
  const lock = join(cwd, 'pnpm-lock.yaml');
  const original = readFileSync(lock);
  pnpm(['install', '--frozen-lockfile', '--ignore-scripts']);
  pnpm(['run', 'verify']);
  reject('tests/unit/n02-probe.ts', "export const n: number = 'incorrect';\n", 'TS2322');
  reject(
    'kernel/core/src/n02-probe.ts',
    "import 'node:sqlite';\n",
    '[storage-only] kernel/core/src/n02-probe.ts',
  );
  reject(
    'tests/unit/n02-probe.test.ts',
    `import { test } from 'vitest';

test('gate probe', () => {
  throw new Error('N02 injected failure');
});
`,
    'Error: N02 injected failure',
  );
  pnpm(['run', 'verify']);
  assert.ok(readFileSync(lock).equals(original), 'Lockfile changed');
  console.log('Clean verification and all three rejection checks passed. Lockfile unchanged.');
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

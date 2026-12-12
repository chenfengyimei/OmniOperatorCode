import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const entry = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
const suite = process.argv.includes('--runtime')
  ? 'tests/runtime/integration'
  : process.argv.includes('--integration')
    ? 'tests/integration'
    : 'tests/isolation';
const result = spawnSync(process.execPath, [entry, 'run', suite], {
  stdio: 'inherit',
  env: { ...process.env, OMNI_REQUIRE_ISOLATION: '1' },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

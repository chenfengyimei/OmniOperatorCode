import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
if (process.platform !== 'linux' || !process.env.OMNI_CONTAINER_FIXTURE) {
  console.error('UNTESTED: dedicated Linux container and protected OMNI_CONTAINER_FIXTURE required');
  process.exitCode = 2;
} else {
  const entry = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
  const child = spawnSync(process.execPath, [entry, 'run', 'tests/owa/integration'], {
    stdio: 'inherit',
    env: { ...process.env, OMNI_REQUIRE_ISOLATION: '1' },
  });
  process.exitCode = child.status ?? 1;
}

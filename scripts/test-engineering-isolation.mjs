import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
const fixture = process.env.OMNI_CONTAINER_FIXTURE;
if (process.platform !== 'linux' || !fixture || !existsSync(fixture)) {
  console.error('Real engineering tests require the dedicated Linux Docker fixture. No fallback.');
  process.exitCode = 1;
} else {
  const entry = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
  const r = spawnSync(
    process.execPath,
    [
      entry,
      'run',
      'tests/engineering',
      'tests/integration/isolated.test.ts',
      'tests/integration/isolated-gateway.test.ts',
    ],
    { stdio: 'inherit', env: { ...process.env, OMNI_REQUIRE_ISOLATION: '1', OMNI_ENGINEERING_MATRIX: '1' } },
  );
  if (r.error) throw r.error;
  process.exitCode = r.status ?? 1;
}

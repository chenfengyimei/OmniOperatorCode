import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
const fixture = process.env.OMNI_CONTAINER_FIXTURE;
const bridge = process.env.OMNI_PRODUCT_BRIDGE === '1' && ['darwin', 'win32'].includes(process.platform);
const hosted =
  process.env.OMNI_PRODUCT_ACCEPTANCE === 'hosted-ubuntu-x64' &&
  process.env.GITHUB_ACTIONS === 'true' &&
  process.env.OMNI_RUNNER_KIND === 'github-hosted' &&
  process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
  (process.env.GITHUB_REF === 'refs/heads/main' ||
    (process.env.GITHUB_REF === 'refs/heads/optimize' &&
      process.env.GITHUB_JOB === 'product_linux_recheck')) &&
  process.env.RUNNER_OS === 'Linux' &&
  process.env.RUNNER_ARCH === 'X64' &&
  process.platform === 'linux' &&
  process.arch === 'x64' &&
  !process.env.OPENCODE_GO_API_KEY &&
  !process.env.DEEPSEEK_API_KEY &&
  !process.env.OMNI_GIT_PROFILE;
// The shell checks this same policy before touching any runner resources.
if (process.argv[2] === '--check-host') {
  process.exitCode = hosted && !fixture ? 0 : 3;
} else if (
  ((process.env.CI || process.env.GITHUB_ACTIONS) && !hosted) ||
  !fixture ||
  (!bridge && process.platform !== 'linux') ||
  !existsSync(fixture) ||
  (!bridge && !existsSync('/usr/bin/docker'))
) {
  console.error(
    'UNTESTED · Requires a dedicated Linux Docker host or pinned bridge and OMNI_CONTAINER_FIXTURE. No host execution fallback.',
  );
  process.exitCode = 3;
} else {
  const runner = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
  const child = spawnSync(process.execPath, [runner, 'run', 'tests/product/platform.test.ts'], {
    env: { ...process.env, OMNI_PRODUCT_LAB: bridge ? 'bridge' : 'linux' },
    stdio: 'inherit',
  });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
}

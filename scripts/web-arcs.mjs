// Explicit UI run in a synthetic project. Never part of offline verify.
import { execFileSync } from 'node:child_process';

const env = { ...process.env, OMNI_WEB_TEST_FORMS: '1' };
for (const k of [
  'OPENCODE_GO_API_KEY',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNICODE_HOME',
  'OMNI_CONTAINER_FIXTURE',
])
  delete env[k];
execFileSync(
  process.execPath,
  ['node_modules/vitest/vitest.mjs', 'run', 'tests/product/collaboration.test.ts', '-t', 'via browser'],
  { env, stdio: 'inherit' },
);

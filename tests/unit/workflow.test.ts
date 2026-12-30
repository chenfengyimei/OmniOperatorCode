import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
const job = workflow.jobs.verify;
const nativeOnly =
  "github.ref == 'refs/heads/optimize' && inputs.windows_native && !inputs.product_linux && !inputs.linux_recheck && !inputs.windows_recheck";
const linuxOnly =
  "github.ref == 'refs/heads/optimize' && inputs.product_linux && inputs.linux_recheck && !inputs.windows_native && !inputs.windows_install && !inputs.windows_recheck";
const superTest = 'node scripts/app-default-workspace.test.mjs --super';
const occupiedTest = 'node scripts/app-default-workspace.test.mjs --occupied';

test('remote CI is manual only and serializes acceptance runs', () => {
  expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
  expect(workflow.on.workflow_dispatch.inputs.product_linux).toMatchObject({
    type: 'boolean',
    required: false,
    default: false,
  });
  expect(workflow.concurrency).toEqual({
    group: `\${{ github.ref == 'refs/heads/optimize' && inputs.windows_native && 'windows-native-check' || ${linuxOnly} && 'linux-lab-check' || 'engineering-checks' }}`,
    'cancel-in-progress': false,
  });
});

test('each promised runner builds and tests the same frozen workspace', () => {
  expect(job.strategy['fail-fast']).toBe(false);
  expect(job.strategy.matrix.include).toEqual([
    { runner: 'macos-15', platform: 'darwin', arch: 'arm64' },
    { runner: 'ubuntu-24.04', platform: 'linux', arch: 'x64' },
    { runner: 'windows-2025', platform: 'win32', arch: 'x64' },
  ]);
  expect(workflow.on.workflow_dispatch.inputs.macos_26).toMatchObject({
    type: 'boolean',
    required: false,
    default: false,
  });
  expect(job['runs-on']).toBe(
    `\${{ matrix.platform == 'darwin' && github.ref == 'refs/heads/optimize' && inputs.macos_26 && 'macos-26' || matrix.runner }}`,
  );
  expect(job.steps.slice(-7)).toEqual([
    { run: 'pnpm install --frozen-lockfile --ignore-scripts' },
    { run: 'pnpm run verify' },
    { name: 'Standalone kernel', run: 'node testing/dist/standalone.js' },
    {
      name: 'Default Windows Super session',
      if: "matrix.platform == 'win32' && github.ref == 'refs/heads/optimize'",
      run: superTest,
    },
    {
      name: 'Preserve occupied Windows directories',
      if: "matrix.platform == 'win32' && github.ref == 'refs/heads/optimize'",
      run: occupiedTest,
    },
    {
      name: 'Disposable macOS Keychain and local TLS MCP faults',
      if: "matrix.platform == 'darwin' && github.ref == 'refs/heads/main'",
      env: { OMNI_RUNNER_KIND: expect.stringMatching(/^\$\{\{ runner\.environment \}\}$/) },
      run: 'node scripts/product-keychain.test.mjs\nnode scripts/product-mcp.test.mjs\n',
    },
    {
      name: 'Dedicated Linux x64 product acceptance',
      if: "inputs.product_linux && matrix.platform == 'linux' && (github.ref == 'refs/heads/main' || (github.ref == 'refs/heads/optimize' && github.job == 'product_linux_recheck'))",
      env: {
        OMNI_PRODUCT_ACCEPTANCE: 'hosted-ubuntu-x64',
        OMNI_RUNNER_KIND: expect.stringMatching(/^\$\{\{ runner\.environment \}\}$/),
      },
      run: 'bash scripts/product-ubuntu.sh',
    },
  ]);
});

test('CI reads the repository with pinned actions and no stored credentials', () => {
  expect(workflow.permissions).toEqual({ contents: 'read' });
  expect(job.steps[0].with['persist-credentials']).toBe(false);
  expect(job.steps[1].with['node-version-file']).toBe('.node-version');
  for (const step of job.steps) {
    if (step.uses) expect(step.uses).toMatch(/^[-\w]+\/[-\w]+@[0-9a-f]{40}$/);
  }
});

test('the optional Linux recheck shares every verification step and preserves the default matrix', () => {
  expect(workflow.on.workflow_dispatch.inputs.linux_recheck).toMatchObject({
    type: 'boolean',
    default: false,
    required: false,
  });
  const repeat = workflow.jobs.product_linux_recheck;
  expect(job.if.replace(/\s+/g, ' ')).toBe(
    `!(${nativeOnly}) && !(${linuxOnly}) && (github.ref != 'refs/heads/main' || (inputs.windows_recheck && (inputs.product_linux || inputs.linux_recheck)) || (!inputs.windows_recheck && (!inputs.product_linux || !inputs.linux_recheck)))`,
  );
  expect(repeat.if).toBe(
    `(${linuxOnly}) || (inputs.linux_recheck && inputs.product_linux && !inputs.windows_recheck && github.ref == 'refs/heads/main')`,
  );
  expect(repeat['runs-on']).toBe('ubuntu-24.04');
  expect(repeat.strategy.matrix.include).toEqual([job.strategy.matrix.include[1]]);
  expect(repeat.steps).toEqual(job.steps);
});

test('the disposable Linux lab refuses untrusted runner contexts before accessing Docker', () => {
  const probe = (changes: Record<string, string> = {}) =>
    spawnSync(process.execPath, ['scripts/product-platform-lab.mjs', '--check-host'], {
      env: {
        CI: 'true',
        GITHUB_ACTIONS: 'true',
        GITHUB_EVENT_NAME: 'workflow_dispatch',
        GITHUB_REF: 'refs/heads/optimize',
        GITHUB_JOB: 'product_linux_recheck',
        OMNI_RUNNER_KIND: 'github-hosted',
        OMNI_PRODUCT_ACCEPTANCE: 'hosted-ubuntu-x64',
        RUNNER_OS: 'Linux',
        RUNNER_ARCH: 'X64',
        ...changes,
      },
      windowsHide: true,
      timeout: 5000,
    }).status;
  const host = process.platform === 'linux' && process.arch === 'x64' ? 0 : 3;
  expect(probe()).toBe(host);
  expect(probe({ GITHUB_REF: 'refs/heads/main', GITHUB_JOB: 'verify' })).toBe(host);
  for (const [key, value] of Object.entries({
    GITHUB_REF: 'refs/heads/dev',
    GITHUB_JOB: 'verify',
    GITHUB_EVENT_NAME: 'push',
    OMNI_RUNNER_KIND: 'self-hosted',
    OMNI_CONTAINER_FIXTURE: 'occupied',
    DEEPSEEK_API_KEY: 'test',
    OPENCODE_GO_API_KEY: 'test',
    OMNI_GIT_PROFILE: 'test',
    RUNNER_ARCH: 'ARM64',
  }))
    expect(probe({ [key]: value }), key).toBe(3);
});

test('only an explicit optimize diagnostic can replace the full matrix with native Windows', () => {
  expect(workflow.on.workflow_dispatch.inputs.windows_native).toMatchObject({
    type: 'boolean',
    required: false,
    default: false,
  });
  const native = workflow.jobs.windows_native;
  expect(workflow.on.workflow_dispatch.inputs.windows_install).toMatchObject({
    type: 'boolean',
    required: false,
    default: false,
  });
  expect(native.if.replace(/\s+/g, ' ')).toBe(nativeOnly);
  expect(native['runs-on']).toBe('windows-2025');
  expect(native.steps.slice(0, 3)).toEqual(job.steps.slice(0, 3));
  expect(native.steps.slice(3)).toEqual([
    { run: 'pnpm install --frozen-lockfile --ignore-scripts' },
    { run: 'pnpm run build' },
    { run: 'node scripts/windows-transport.test.mjs' },
    { run: 'node scripts/windows-native-smoke.mjs' },
    { run: superTest },
    { run: occupiedTest },
    { run: 'node scripts/app-default-workspace.test.mjs --packaged --super' },
    {
      name: 'Temporary per-user installer and Electron Super session',
      if: 'inputs.windows_install',
      env: {
        OMNI_RUNNER_KIND: expect.stringMatching(/^\$\{\{ runner\.environment \}\}$/),
        OMNI_WINDOWS_INSTALL: 'hosted-install',
      },
      run: 'node scripts/windows-install.test.mjs',
    },
  ]);
});

test('a Windows-only verification is opt-in on main and never changes the checks', () => {
  expect(workflow.on.workflow_dispatch.inputs.windows_recheck).toMatchObject({
    type: 'boolean',
    required: false,
    default: false,
  });
  const repeat = workflow.jobs.windows_recheck;
  expect(repeat.if).toBe(
    "inputs.windows_recheck && !inputs.product_linux && !inputs.linux_recheck && github.ref == 'refs/heads/main'",
  );
  expect(repeat['runs-on']).toBe('windows-2025');
  expect(repeat.strategy.matrix.include).toEqual([job.strategy.matrix.include[2]]);
  expect(repeat.steps).toEqual(job.steps);
});

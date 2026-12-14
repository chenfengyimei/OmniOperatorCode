import { defineConfig } from 'vitest/config';

const measurements = 'tests/performance/**/*.test.ts';
// On Windows runners the archive, terminal and signed web suites compete
// for process startup and named pipes. Limit parallel test files, not coverage.
const hostedWindows = process.platform === 'win32' && process.env['GITHUB_ACTIONS'] === 'true';

export default defineConfig({
  test: {
    environment: 'node',
    // Preserve the fixed-load measurements in the same test run as the acceptance suite.
    reporters: process.env['GITHUB_ACTIONS'] === 'true' ? ['verbose'] : ['default'],
    // Keep SQLite timing samples separate from one another and from the crash/restart suite.
    projects: [
      {
        extends: true,
        test: { name: 'checks', include: ['tests/**/*.test.ts'], exclude: [measurements] },
      },
      {
        extends: true,
        test: { name: 'performance', include: [measurements], sequence: { groupOrder: 1 }, maxWorkers: 1 },
      },
    ],
    testTimeout: 15000,
    hookTimeout: 15000,
    passWithNoTests: false,
    // The real Docker suites independently compare before/after engine inventories.
    maxWorkers: process.env['OMNI_CONTAINER_FIXTURE'] ? 1 : hostedWindows ? 2 : 4,
  },
});

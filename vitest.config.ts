import { defineConfig } from 'vitest/config';

const measurements = 'tests/performance/**/*.test.ts';
const continuation = 'tests/runtime/continuation.test.ts';
const collaboration = 'tests/product/collaboration.test.ts';
const storageTrials = ['tests/web/budget.test.ts', 'tests/web/long-queue.test.ts'];
// On Windows runners the archive, terminal and signed web suites compete
// for process startup and named pipes. Limit parallel test files, not coverage.
const hostedWindows = process.platform === 'win32' && process.env['GITHUB_ACTIONS'] === 'true';

export default defineConfig({
  test: {
    environment: 'node',
    // Preserve the fixed-load measurements in the same test run as the acceptance suite.
    reporters: process.env['GITHUB_ACTIONS'] === 'true' ? ['verbose'] : ['default'],
    // The full CLI/IPC collaboration suite holds several project hosts and
    // a terminal open. Keep it apart from deadline-sensitive loopback I/O,
    // then measure SQLite with no other projects running.
    projects: [
      {
        extends: true,
        test: {
          name: 'checks',
          include: ['tests/**/*.test.ts'],
          exclude: [measurements, continuation, collaboration, ...storageTrials],
        },
      },
      {
        // Six project journals across restarts and two full queues compete
        // for disk syncs on hosted runners. Run both fixtures in isolation.
        extends: true,
        test: { name: 'web-storage', include: storageTrials, sequence: { groupOrder: 1 }, maxWorkers: 1 },
      },
      {
        extends: true,
        test: { name: 'collaboration', include: [collaboration], sequence: { groupOrder: 2 } },
      },
      {
        // Run the 513-tool replay fixture away from timing-sensitive provider
        // and IPC suites. Keep its full workload and original deadline.
        extends: true,
        test: { name: 'continuation', include: [continuation], sequence: { groupOrder: 3 } },
      },
      {
        extends: true,
        test: { name: 'performance', include: [measurements], sequence: { groupOrder: 4 }, maxWorkers: 1 },
      },
    ],
    // The Windows suite opens several independent project hosts in one
    // test. Keep each product RPC timeout and two-file parallelism intact.
    testTimeout: hostedWindows ? 45000 : 15000,
    hookTimeout: 15000,
    passWithNoTests: false,
    // The real Docker suites independently compare before/after engine inventories.
    maxWorkers: process.env['OMNI_CONTAINER_FIXTURE'] ? 1 : hostedWindows ? 2 : 4,
  },
});

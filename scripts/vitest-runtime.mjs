import { defineConfig } from 'vitest/config';

// The two real isolation suites run via test:runtime-integration and the full verify matrix.
// Keep this entry usable before any kernel or sandbox implementation has been built.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/runtime/**/*.test.ts'],
    exclude: ['tests/runtime/integration.test.ts', 'tests/runtime/integration-crash.test.ts'],
    passWithNoTests: false,
    testTimeout: 15000,
    maxWorkers: 4,
  },
});

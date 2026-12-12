import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Preserve the fixed-load measurements in the same test run as the acceptance suite.
    reporters: process.env['GITHUB_ACTIONS'] === 'true' ? ['verbose'] : ['default'],
    include: ['tests/**/*.test.ts'],
    testTimeout: 15000,
    hookTimeout: 15000,
    passWithNoTests: false,
    maxWorkers: 4,
  },
});

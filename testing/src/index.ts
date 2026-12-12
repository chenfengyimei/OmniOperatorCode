import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Give each test its own directory and wait for asynchronous cleanup before returning. */
export async function withTempDirectory<T>(run: (directory: string) => Promise<T> | T): Promise<T> {
  const directory = mkdtempSync(join(tmpdir(), 'omni 测试-'));
  try {
    return await run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
export * from './fixtures.js';
export * from './contracts.js';
export { ManualSignal, ManualClock, TestIdentity, testConfiguration } from './controls.js';
export * from './memory.js';
export * from './backend.js';
export * from './store-contracts.js';
export * from './recovery.js';
export * from './delivery.js';
export * from './lifecycle.js';
export * from './invocation.js';
export * from './backend-contracts.js';
export * from './kernel.js';

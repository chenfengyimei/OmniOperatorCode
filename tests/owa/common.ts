import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll } from 'vitest';

// `disk()` is called from inside individual tests, so registering an
// `afterEach` hook from that function is too late for Vitest's test lifecycle
// in some runners. Keep a suite-level registry and clean every workspace once
// the OWA suite finishes. The exit handler also covers a runner that aborts
// before Vitest can invoke `afterAll`.
const temporaryDirectories = new Set<string>();
const cleanupTemporaryDirectories = () => {
  for (const directory of temporaryDirectories) rmSync(directory, { recursive: true, force: true });
  temporaryDirectories.clear();
};
afterAll(cleanupTemporaryDirectories);
process.once('exit', cleanupTemporaryDirectories);
export const project = { owner: 'alice', projectId: 'project' };
export const budget = { tokens: 50000, costMicros: 500000, tools: 8, steps: 12 };
export const spec = {
  objective: 'objective',
  criteria: 'ok',
  deadline: 4000000000000,
  priority: 'normal' as const,
  budget,
};
export function proposal(local: string, requires: string[] = [], profile = local) {
  return { local, objective: 'test ' + local, criteria: 'ok', requires, profile };
}
export function disk() {
  const directory = mkdtempSync(join(tmpdir(), 'owa-'));
  temporaryDirectories.add(directory);
  return { ...project, directory };
}

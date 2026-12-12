import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach } from 'vitest';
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
  afterEach(() => rmSync(directory, { recursive: true, force: true }));
  return { ...project, directory };
}

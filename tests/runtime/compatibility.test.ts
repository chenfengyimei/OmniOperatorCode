import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, expect } from 'vitest';
test('RT compatibility rejects transition drift and prohibits lock replacement', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'rt-lock-'));
  try {
    for (const file of [
      'protocols/src/schemas',
      'runtime/contracts/src',
      'runtime/contracts/baselines',
      'runtime/contracts/package.json',
      'biome.json',
      '.gitignore',
    ])
      cpSync(file, join(cwd, file), { recursive: true });
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [resolve('scripts/sandbox-contracts.mjs'), '--runtime', ...args], {
        cwd,
        encoding: 'utf8',
        timeout: 10000,
      });
    expect(run().status).toBe(0);
    expect(run('--initialize').stderr).toContain('EEXIST');
    const state = join(cwd, 'runtime/contracts/src/transitions.json');
    const before = readFileSync(state, 'utf8');
    writeFileSync(state, JSON.stringify({ ...JSON.parse(before), completed: ['running'] }));
    expect(run().stderr).toContain('Runtime compatibility drift');
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 4 });
  }
}, 30000);

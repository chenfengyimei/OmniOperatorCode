import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

// No kernel or testing barrel in this suite. Exercise the generator against files outside the checkout.
test('an isolated generation is reproducible and rejects stale types, external refs and baseline replacement', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'sb-契约 '));
  try {
    for (const file of [
      'protocols/src/schemas',
      'sandbox/contracts/src',
      'sandbox/contracts/baselines',
      'sandbox/contracts/package.json',
      'biome.json',
      '.gitignore',
    ])
      cpSync(file, join(cwd, file), { recursive: true });
    function run(...args: string[]) {
      const r = spawnSync(process.execPath, [resolve('scripts/sandbox-contracts.mjs'), ...args], {
        cwd,
        encoding: 'utf8',
        timeout: 10000,
      });
      expect(r.error).toBeUndefined();
      return r;
    }
    function reject(reason: string, ...args: string[]) {
      const r = run(...args);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(reason);
    }
    const root = join(cwd, 'sandbox/contracts');
    const types = join(root, 'src/generated.ts');
    const input = readFileSync(types, 'utf8');
    const baseline = join(root, 'baselines/1.0.0.json');
    const original = readFileSync(baseline, 'utf8');
    writeFileSync(types, input + '// stale');
    reject('Outdated sandbox types');
    expect(run('--generate').status).toBe(0);
    expect(readFileSync(types, 'utf8')).toEqual(input);
    reject('EEXIST', '--initialize');
    const states = join(root, 'src/transitions.json');
    const table = JSON.parse(readFileSync(states, 'utf8'));
    table.destroyed = ['ready'];
    writeFileSync(states, JSON.stringify(table));
    reject('Sandbox compatibility drift');
    const schema = join(root, 'src/schemas/1.0.0/sb03.json');
    const policy = JSON.parse(readFileSync(schema, 'utf8'));
    policy.$defs.Policy.properties.workspace.$ref = 'https://invalid.example/other.json';
    writeFileSync(schema, JSON.stringify(policy));
    reject('invalid.example', '--generate');
    expect(readFileSync(baseline, 'utf8')).toEqual(original);
    expect(readFileSync(types, 'utf8')).toEqual(input);
  } finally {
    rmSync(cwd, { force: true, recursive: true, maxRetries: 5 });
  }
}, 30000);

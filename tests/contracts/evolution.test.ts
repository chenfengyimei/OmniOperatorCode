import { spawnSync } from 'node:child_process';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test, expect } from 'vitest';
import { withTempDirectory } from '@omnioperator/testing';

function snapshot(cwd: string) {
  for (const file of ['protocols/src', 'protocols/baselines', 'docs/protocols', 'biome.json', '.gitignore']) {
    cpSync(file, join(cwd, file), { recursive: true });
  }
  return (script: string, args: string[] = []) => {
    const result = spawnSync(process.execPath, [resolve('scripts', script), ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(result.error).toBeUndefined();
    return result;
  };
}

test('generation is reproducible, checks are read-only, and a stale type or external reference is rejected', () =>
  withTempDirectory((dir) => {
    const run = snapshot(dir);
    const file = join(dir, 'protocols/src/generated.ts');
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, original + '// stale\n');
    const drift = run('generate-protocols.mjs', ['--check']);
    expect(drift.status).toBe(1);
    expect(drift.stderr).toContain('drifted');
    expect(readFileSync(file, 'utf8')).not.toEqual(original);
    const rebuilt = run('generate-protocols.mjs');
    expect(rebuilt.status, rebuilt.stderr).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(original);
    const schema = join(dir, 'protocols/src/schemas/1.0.0/p02.json');
    writeFileSync(
      schema,
      readFileSync(schema, 'utf8').replace(
        'p01.json#/$defs/Id',
        'https://unregistered.invalid/external.json',
      ),
    );
    const refused = run('generate-protocols.mjs');
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('unregistered.invalid');
    expect(readFileSync(file, 'utf8')).toBe(original);
  }));

test('the profile admits documentation and rejects constraint, state and port changes with exact owners', () =>
  withTempDirectory((dir) => {
    const run = snapshot(dir);
    const file = join(dir, 'protocols/src/schemas/1.0.0/p07.json');
    const schema = JSON.parse(readFileSync(file, 'utf8'));
    schema.$defs.Request.description = 'A descriptive clarification';
    writeFileSync(file, JSON.stringify(schema));
    const compatible = run('check-compatibility.mjs');
    expect(compatible.status, compatible.stderr).toBe(0);
    schema.$defs.Request.properties.timeoutMs.maximum = 2000;
    writeFileSync(file, JSON.stringify(schema));
    const spec = join(dir, 'docs/protocols/P07.md');
    writeFileSync(
      spec,
      readFileSync(spec, 'utf8').replace(
        '| review | 已核实效果 | settled |',
        '| review | 已核实效果 | intent |',
      ),
    );
    const ports = join(dir, 'protocols/src/ports.ts');
    writeFileSync(
      ports,
      readFileSync(ports, 'utf8').replace('interface Execution', 'interface OtherExecution'),
    );
    const broken = run('check-compatibility.mjs');
    expect(broken.status).toBe(1);
    for (const key of ['p07.Request', 'p07.edges', 'ports']) expect(broken.stderr).toContain(key);
    const overwrite = run('check-compatibility.mjs', ['--initialize']);
    expect(overwrite.status).toBe(1);
    expect(overwrite.stderr).toContain('Cannot overwrite');
  }));

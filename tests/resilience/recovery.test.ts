import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { recoveryContracts, withTempDirectory, type RecoveryDriver } from '@omnioperator/testing';
const child = fileURLToPath(new URL('./crash-child.mjs', import.meta.url));
const drive: RecoveryDriver = (cut) =>
  withTempDirectory((dir) => {
    for (const stage of ['0', '1', '2']) {
      const run = spawnSync(process.execPath, [child, dir, cut, stage], { encoding: 'utf8', timeout: 12000 });
      expect(run.error).toBeUndefined();
      if (stage === '2') {
        expect(run.status, run.stderr).toBe(0);
        break;
      }
      if (process.platform === 'win32') expect(run.status, run.stderr).toBe(1);
      else expect(run.signal, run.stderr).toBe('SIGKILL');
      expect(readFileSync(join(dir, 'cut-' + stage), 'utf8')).toBe(stage === '0' ? cut : 'restart');
    }
    return JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'));
  });
for (const test of recoveryContracts()) it('SQLite process ' + test.name, () => test.run(drive), 40000);

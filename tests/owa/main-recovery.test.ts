import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { openProject } from '@omnioperator/owa-composition';
import { sqlite } from '@omnioperator/rt-persistence';
import { hash } from '@omnioperator/rt-contracts';
import { agents, cap, profiles } from './agents.js';
import { options } from './system.js';
import { disk, budget } from './common.js';

it('an interrupted Main request stays charged once and a new question survives two restarts', async () => {
  const home = disk();
  const directory = join(home.directory, 'runtime');
  const child = spawnSync(process.execPath, [resolve('tests/owa/main-cut.mjs')], {
    input: JSON.stringify({ ...home, budget, profiles, perRun: cap }),
    encoding: 'utf8',
    timeout: 10000,
  });
  expect(child.error, child.stderr).toBeUndefined();
  if (process.platform === 'win32') expect(child.status, child.stderr).not.toBe(0);
  else expect(child.signal, child.stderr).toBe('SIGKILL');
  const key = readFileSync(join(home.directory, 'sent'), 'utf8');
  const seen: string[] = [];
  for (let n = 0; n < 2; n++) {
    const runtime = agents((profile) => {
      seen.push(profile);
      return 'new answer';
    }, directory);
    const p = openProject(options({ ...home, runtime }));
    try {
      await p.ready;
      const client = p.connect();
      await expect(client.submit('lost', { kind: 'consult', text: 'initial question' })).rejects.toThrow(
        'REVIEW',
      );
      expect(await client.submit('fresh', { kind: 'consult', text: 'next question' })).toBe('new answer');
      expect(seen).toEqual(['main']);
      expect(p.usage().tokens).toBe(cap.tokens + 12);
    } finally {
      await p.close();
    }
    const store = sqlite(directory);
    try {
      const old = store.read(hash(['worker', key, key]));
      expect(old?.runs[0]).toMatchObject({
        view: { state: 'failed', reason: 'INTERRUPTED' },
        attempts: [{ state: 'unknown' }],
        charges: [{ status: 'unknown' }],
        intents: [],
      });
      expect(old?.audit.filter((x) => x.kind === 'recovery')).toHaveLength(1);
    } finally {
      store.close();
    }
  }
});

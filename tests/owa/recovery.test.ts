import { it, expect } from 'vitest';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { scheduler, mainAgent } from '@omnioperator/owa-core';
import { openProject } from '@omnioperator/owa-composition';
import { openStore, vault } from '@omnioperator/project-store';
import { disk, budget, spec, proposal } from './common.js';
import { profiles, cap, agents, output } from './agents.js';
import { options, until } from './system.js';
const gate = () => ({ budget: cap, policies: [], contracts: [], relations: [], reasons: [] });
it('F18 corrupt checkpoint checksum blocks automatic adoption', () => {
  const home = disk(),
    db = openStore(home);
  const cp = db.checkpoint();
  db.close();
  const path = join(home.directory, 'owa.sqlite'),
    bytes = readFileSync(path);
  const index = bytes.indexOf(cp.digest);
  expect(index).toBeGreaterThan(0);
  bytes[index] = 0x78;
  writeFileSync(path, bytes);
  expect(() => openStore(home)).toThrow('CHECKPOINT_CORRUPT');
});
it('F16 orphan file is swept, committed content remains immutable', () => {
  const v = vault(disk().directory);
  const a = v.write('valid'),
    b = v.write('uncommitted');
  v.sweep(new Set([a.digest]));
  expect(v.read(a.digest)).toBe('valid');
  expect(() => v.read(b.digest)).toThrow();
});
it('F06 unknown model admission is not retried when reopened', async () => {
  const home = disk();
  let count = 0;
  for (let i = 0; i < 3; i++) {
    const db = openStore(home),
      s = scheduler(db, profiles, budget, gate);
    try {
      const main = mainAgent(db, s, profiles, cap, async () => {
        count++;
        throw Error('lost');
      });
      await expect(main.ask('same', 'hello', spec.deadline)).rejects.toThrow(i ? 'REVIEW' : 'lost');
      expect(s.accounts.usage().tokens).toBe(cap.tokens);
    } finally {
      db.close();
    }
  }
  expect(count).toBe(1);
});
for (const lost of [false, true])
  it('F03 F04 F20 stable reservation, missing admitted Runtime has no automatic replay ' + lost, async () => {
    const home = disk();
    const db = openStore(home),
      s = scheduler(db, profiles, budget, gate);
    const g = s.reg.createGoal('g', spec);
    s.reg.commitPlan('plan', g.id, 1, 0, [proposal('a')]);
    const a = s.reserve();
    if (!a) throw Error();
    if (lost) s.start(a.id, 'linked');
    db.close();
    let count = 0;
    const p = openProject(
      options({
        ...home,
        runtime: agents(() => {
          count++;
          return JSON.stringify(output);
        }),
      }),
    );
    try {
      await p.ready;
      const c = p.connect();
      await until(() => c.getTask(a.taskId).state === (lost ? 'waiting-review' : 'completed'));
      expect(count).toBe(lost ? 0 : 1);
      expect(p.allocations().map((v) => v.id)).toEqual([a.id]);
      expect(p.usage().tokens).toBe(lost ? cap.tokens : 12);
    } finally {
      await p.close();
    }
  });
it('F02 unauthorized last item aborts all tasks and workflow projections', async () => {
  const p = openProject(options({ authorize: (p) => p.id === 'a' }));
  try {
    const c = p.connect(),
      g = c.createGoal('g', spec);
    expect(() => p.commitPlan('plan', g.id, 1, 0, [proposal('a'), proposal('b')])).toThrow('DENIED');
    expect(c.listTasks()).toEqual([]);
    expect(c.getPlan(g.id)).toBeUndefined();
  } finally {
    await p.close();
  }
});

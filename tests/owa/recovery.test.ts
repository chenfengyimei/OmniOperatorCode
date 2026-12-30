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
it('F17 verifies once if authorization disappears after publishing evidence, then resumes acceptance', async () => {
  const home = disk();
  let authorized = true,
    calls = 0,
    verified = 0;
  let id = '';
  for (let i = 0; i < 3; i++) {
    const base = options(home);
    const p = openProject({
      ...base,
      authorize: () => authorized,
      runtime: agents(() => {
        calls++;
        return JSON.stringify(output);
      }),
      validator: {
        ...base.validator,
        verify(input) {
          verified++;
          if (!i) authorized = false;
          return base.validator.verify(input);
        },
      },
    });
    try {
      await p.ready;
      const c = p.connect();
      if (!i) {
        const g = c.createGoal('g', spec);
        id = g.id;
        p.commitPlan('p', id, 1, 0, [proposal('a')]);
        await until(() => p.evidence().length === 1);
        expect(c.getReport(id).acceptance).toEqual([]);
        expect(c.listTasks()[0]?.state).toBe('verifying');
      } else {
        await until(() => c.getGoal(id).state === 'completed');
        expect(c.getReport(id).acceptance).toHaveLength(1);
      }
      expect(p.evidence()).toHaveLength(1);
    } finally {
      await p.close();
    }
    authorized = true;
  }
  expect([calls, verified]).toEqual([1, 1]);
});
it('F07 does not settle a missing operation result even after the Worker reports completion', () => {
  const db = openStore(disk());
  try {
    const s = scheduler(db, profiles, budget, gate),
      g = s.reg.createGoal('g', spec);
    s.reg.commitPlan('p', g.id, 1, 0, [proposal('a')]);
    const a = s.reserve();
    if (!a) throw Error();
    s.start(a.id, 'worker');
    const report = {
      runId: 'worker',
      step: 1,
      answer: JSON.stringify(output),
      state: 'completed',
      usage: { tokens: 5, costMicros: 1, unknown: false },
      operations: [{ key: 'original', state: 'settled' }],
    };
    expect(s.report(a.id, report).state).toEqual('waiting-review');
    expect(s.accounts.usage()).toEqual(cap);
    expect(s.pending().map((v) => v.id)).toEqual([a.id]);
    expect(s.reserve()).toBeUndefined();
    expect(() => s.report(a.id, { ...report, runId: 'different' })).toThrow('STALE');
  } finally {
    db.close();
  }
});

it('a late Worker release failure cannot reopen a settled result', () => {
  const db = openStore(disk());
  try {
    const s = scheduler(db, profiles, budget, () => ({ ...gate(), budget: { ...cap, tools: 1 } })),
      g = s.reg.createGoal('late-release', spec);
    s.reg.commitPlan('late-release-plan', g.id, 1, 0, [proposal('a')]);
    const a = s.reserve();
    if (!a) throw Error();
    s.start(a.id, 'worker');
    s.report(a.id, {
      runId: 'worker',
      step: 1,
      answer: JSON.stringify(output),
      state: 'completed',
      usage: { tokens: 5, costMicros: 1, unknown: false },
      operations: [{ key: 'original', state: 'settled', result: { effect: 'none', status: 'ok' } }],
    });
    const settled = s.all()[0];
    if (!settled) throw Error();
    expect(settled.state).toBe('settled');
    expect(s.reg.getTask(a.taskId).state).toBe('verifying');
    s.suspend(a, 'late-release');
    const after = s.all()[0];
    if (!after) throw Error();
    expect(after.state).toBe('settled');
    expect(s.reg.getTask(a.taskId).state).toBe('verifying');
  } finally {
    db.close();
  }
});

it.each(['digest', 'hold'] as const)(
  'a reservation with a mismatched %s cannot attach or contact the model on reopen',
  async (mismatch) => {
    const home = disk();
    const db = openStore(home);
    const s = scheduler(db, profiles, budget, gate);
    const g = s.reg.createGoal('g', spec);
    s.reg.commitPlan('plan', g.id, 1, 0, [proposal('a')]);
    const a = s.reserve();
    if (!a) throw Error('no reservation');
    db.command(db.owner, 'changed', ['changed', a.id], (emit) => {
      if (mismatch === 'digest')
        db.put('allocation', a.id, { ...a, contract: { ...a.contract, criteria: 'different' } });
      else db.put('meter', a.id, { id: a.id, goalId: g.id, cap: { ...cap, steps: cap.steps - 1 } });
      emit('Altered', a.id);
    });
    db.close();
    let attached = 0;
    let requests = 0;
    const runtime = agents(() => {
      requests++;
      return JSON.stringify(output);
    });
    const p = openProject(
      options({
        ...home,
        autonomous: false,
        runtime: {
          ...runtime,
          open(contract, profile) {
            ++attached;
            return runtime.open(contract, profile);
          },
        },
      }),
    );
    try {
      await p.ready;
      await p.tick();
      expect(p.connect().getTask(a.taskId).state).toBe('waiting-review');
      expect([attached, requests]).toEqual([0, 0]);
      expect(p.allocations()).toMatchObject([{ id: a.id, state: 'review' }]);
    } finally {
      await p.close();
    }
  },
);

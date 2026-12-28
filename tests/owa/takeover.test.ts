import { expect, it } from 'vitest';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { openProject, type Options } from '@omnioperator/owa-composition';
import { control } from '@omnioperator/owa-composition/control-v1';
import { gateway } from '@omnioperator/rt-gateway';
import { answer, definition, limits, mock, owner, price } from '../runtime/fixtures.js';
import { cap, output, profiles } from './agents.js';
import { proposal, spec } from './common.js';
import { options, until } from './system.js';

async function setup({
  patch = {},
  objective = 'work',
  handoff = async () => {},
}: {
  patch?: Partial<Options>;
  objective?: string;
  handoff?: () => Promise<void>;
} = {}) {
  const visited: string[] = [],
    transferred: string[] = [];
  const runtime = runtimeAdapter({ memory: true }, (id, profile) => ({
    id,
    identity: owner,
    bindings: [],
    config: { definition, limits: { ...limits, window: 32768 }, price },
    gateway: gateway(
      mock(async (_, signal) => {
        visited.push(profile);
        if (profile !== 'c' && !signal.aborted)
          await new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));
        return answer(JSON.stringify(output));
      }),
      { binding: 'worker', allow: () => true },
    ),
  }));
  const host = openProject(
    options({
      ...patch,
      runtime,
      transfer: async (a, next) => {
        transferred.push(next);
        await handoff();
        return {
          assignmentId: a.id,
          generation: a.generation,
          revoked: true,
          stopped: true,
          effectsSettled: true,
          workspaceFree: true,
          replacementGranted: true,
        };
      },
    }),
  );
  const c = host.connect();
  const goal = c.createGoal('goal', spec);
  host.commitPlan('plan', goal.id, 1, 0, [{ ...proposal('a'), objective }]);
  await until(() => visited.length === 1);
  const first = c.listTasks()[0];
  if (!first) throw Error('no task');
  const task = () => c.getTask(first.id);
  function prepare(key: string, next: string) {
    const { id, revision } = task();
    const i = c.requestIntervention(key, id, revision, 'takeover', key);
    for (const state of ['evaluating', 'approved', 'assigned', 'running'] as const)
      host.intervention.change(key + '-' + state, i.id, state, next);
    return () => host.intervention.takeover(i.id, next);
  }
  return { host, task, prepare, visited, transferred };
}

it('concurrent and repeated requests for one handoff return the same receipt with one transfer', async () => {
  const { host, prepare, transferred, task } = await setup();
  try {
    const transfer = prepare('move', 'c');
    const pair = await Promise.allSettled([transfer(), transfer()]);
    expect(transferred).toEqual(['c']);
    expect(pair[0]?.status).toBe('fulfilled');
    expect(pair[1]).toEqual(pair[0]);
    await until(() => task().state === 'completed');
    expect(await transfer()).toEqual(control(host).explain(task().id).handoffs[0]);
    expect(transferred).toEqual(['c']);
  } finally {
    await host.close();
  }
});

it('a lost transfer response blocks different takeovers and retries even in this process', async () => {
  const { host, prepare, transferred, task } = await setup({
    handoff: async () => {
      throw Error('DISCONNECTED');
    },
  });
  try {
    const first = prepare('one', 'b'),
      other = prepare('two', 'c');
    await expect(first()).rejects.toThrow('DISCONNECTED');
    await Promise.allSettled([other(), first()]);
    expect(transferred).toEqual(['b']);
    expect(task().state).toBe('waiting-review');
    expect(host.allocations()).toMatchObject([{ state: 'review' }]);
  } finally {
    await host.close();
  }
});

it.each(['attempt-limit', 'denied', 'same'] as const)(
  'takeover preflight leaves the original active for %s',
  async (reason) => {
    const { host, prepare, transferred, task } = await setup({
      patch:
        reason === 'attempt-limit'
          ? { capacity: { attempts: 1 } }
          : reason === 'denied'
            ? { authorize: (p) => p.id !== 'b' }
            : {},
    });
    try {
      const before = task(),
        transfer = prepare('handoff', reason === 'same' ? 'a' : 'b');
      await expect(transfer()).rejects.toThrow();
      expect(transferred).toEqual([]);
      expect(task()).toEqual(before);
      expect(host.observe(before.assignment ?? '')?.state).toBe('running');
    } finally {
      await host.close();
    }
  },
);

it('a prior request cannot take a new generation and an unlimited project can hand off past generation three', async () => {
  const { host, prepare, transferred, task, visited } = await setup();
  try {
    const stale = prepare('stale', 'c');
    await prepare('first', 'b')();
    await until(() => visited.length === 2);
    await expect(stale()).rejects.toThrow();
    await prepare('second', 'a')();
    await until(() => visited.length === 3);
    await prepare('third', 'c')();
    await until(() => task().state === 'completed');
    expect(task().generation).toBe(4);
    expect(transferred).toEqual(['b', 'a', 'c']);
  } finally {
    await host.close();
  }
});

it('a full objective survives a same-workspace handoff without losing the next launch', async () => {
  const objective = 'x'.repeat(8190) + '🌲终';
  const { host, prepare, task } = await setup({
    objective,
    patch: {
      perRun: { ...cap, tokens: 20000 },
      profiles: profiles.map((p) => ({ ...p, workspace: 'shared' })),
    },
  });
  try {
    const packet = await prepare('switch', 'c')();
    expect(packet.remaining.map((p) => p.replace(/^\[\d+\/\d+\] /, '')).join('')).toEqual(objective);
    await until(() => task().state === 'completed' || task().state === 'waiting-review');
    expect(task()).toMatchObject({ state: 'completed', objective, generation: 2 });
  } finally {
    await host.close();
  }
});

it('a revocation during transfer prevents the next launch and keeps the old allocation for review', async () => {
  let allowed = true;
  const { host, prepare, transferred, task, visited } = await setup({
    patch: { authorize: (profile) => profile.id !== 'b' || allowed },
    handoff: async () => {
      allowed = false;
    },
  });
  try {
    const transfer = prepare('switch', 'b');
    await expect(transfer()).rejects.toThrow('DENIED');
    await expect(transfer()).rejects.toThrow('HOLD');
    await host.tick();
    expect(task()).toMatchObject({ state: 'waiting-review', generation: 1, profile: 'a' });
    expect(visited).toEqual(['a']);
    expect(transferred).toEqual(['b']);
  } finally {
    await host.close();
  }
});

import { expect, test, vi } from 'vitest';
import { createManagedRuntime } from '@omnioperator/rt-composition/managed-v1';
import { dispatchFor } from '@omnioperator/rt-composition/dispatch-v1';
import { gateway } from '@omnioperator/rt-gateway';
import {
  assignment,
  answer,
  calls,
  definition,
  limits,
  mock,
  owner,
  price,
  settled,
  tool,
} from './fixtures.js';

function setup() {
  const finish = Promise.withResolvers<void>();
  const started: string[] = [];
  const host = createManagedRuntime({
    memory: true,
    maxWorkers: 1,
    clock: {
      now: () => Date.now(),
      after(ms, fn) {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
    },
  });
  const input = (id: string) => ({
    id,
    identity: owner,
    config: { definition, limits, price },
    bindings: [],
    gateway: gateway(
      mock(async () => {
        started.push(id);
        if (id === 'busy') await finish.promise;
        return answer(id);
      }),
      { binding: id, allow: () => true },
    ),
  });
  const open = (id: string, ms = 60000) =>
    host.openDormant(input(id), {
      ...assignment,
      assignmentId: id,
      workspaceBinding: id,
      deadline: Date.now() + ms,
    });
  return { host, finish, started, input, open };
}

test('standalone admission stays synchronous, Main must be a tool-free single step and project binding cannot expand the host', async () => {
  const { host, input, open, finish } = setup();
  try {
    const dispatch = dispatchFor(host);
    expect(() => dispatch.openMain(input('main'), assignment)).toThrow('DENIED');
    const first = open('busy'),
      second = open('next');
    first.activate();
    expect(() => second.activate()).toThrow('LIMIT');
    expect(() => dispatch.bindWorkers(3)).toThrow('CONFLICT');
    finish.resolve();
    expect((await first.idle())?.state).toBe('completed');
    second.activate();
    expect((await second.idle())?.state).toBe('completed');
  } finally {
    finish.resolve();
    await host.close();
  }
});

test('paused, cancelled, drained and expired waiters cannot block FIFO or start extra model calls', async () => {
  vi.useFakeTimers();
  const { host, finish, open, started } = setup();
  try {
    const dispatch = dispatchFor(host);
    expect(dispatch.bindWorkers(4)).toBe(1);
    expect(() => dispatch.bindWorkers(1)).toThrow('CONFLICT');
    const resumed = open('resumed');
    resumed.activate();
    resumed.pause();
    expect((await resumed.idle())?.state).toBe('paused');
    const busy = open('busy'),
      cancelled = open('cancelled'),
      drained = open('drained'),
      expired = open('expired', 100),
      first = open('one'),
      last = open('two');
    busy.activate();
    for (const h of [cancelled, drained, expired, first]) h.activate();
    resumed.resume();
    last.activate();
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toEqual(['busy']);
    cancelled.cancel();
    await drained.drain();
    expect((await cancelled.idle())?.state).toBe('cancelled');
    await vi.advanceTimersByTimeAsync(100);
    expect(await expired.idle()).toMatchObject({ state: 'failed', reason: 'TIMEOUT', step: 0 });
    expect(started).toEqual(['busy']);
    finish.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(['busy', 'one', 'resumed', 'two']);
    expect((await last.idle())?.state).toBe('completed');
  } finally {
    finish.resolve();
    await host.close();
    vi.useRealTimers();
  }
});

test.each(['release', 'expiry', 'cancel'] as const)(
  'late tool cleanup can run at capacity, but a new segment must wait for a slot (%s)',
  async (action) => {
    vi.useFakeTimers();
    const { host, finish, started, input, open } = setup();
    const submitted: string[] = [];
    const inspected: [string, boolean][] = [];
    const budget = { ...limits, steps: 1, tools: 1, runMs: 100, stepMs: 100 };
    const config = {
      definition: { ...definition, tools: ['read'] },
      limits: budget,
      price,
      continueOnLimit: true,
    };
    try {
      dispatchFor(host).bindWorkers(1);
      const worker = host.openDormant(
        {
          ...input('rolling'),
          config,
          bindings: [
            {
              spec: tool,
              workspace: assignment.workspaceBinding,
              mode: 'read',
              identity: 'test',
              port: {
                async submit(key) {
                  submitted.push(key);
                  return { state: 'waiting', operationId: 'op' };
                },
                async inspect(key, id, cancel) {
                  inspected.push([key, cancel]);
                  return settled(id);
                },
              },
            },
          ],
          gateway: gateway(
            mock(() => {
              started.push('rolling');
              return submitted.length ? answer('resumed') : calls('read');
            }),
            { binding: 'rolling', allow: () => true },
          ),
        },
        { ...assignment, budget, deadline: Date.now() + 300, allowedCapabilities: ['read'] },
      );
      worker.activate();
      expect(await worker.idle()).toMatchObject({ state: 'waiting-approval', step: 1 });
      const busy = open('busy');
      busy.activate();
      await vi.advanceTimersByTimeAsync(125);
      expect(inspected).toEqual([[submitted[0], true]]);
      expect(started).toEqual(['rolling', 'busy']);
      expect(await worker.idle()).toMatchObject({ state: 'running', step: 1 });
      if (action === 'expiry') await vi.advanceTimersByTimeAsync(175);
      if (action === 'cancel') worker.cancel();
      if (action !== 'release') {
        expect(await worker.idle()).toMatchObject(
          action === 'expiry' ? { state: 'failed', reason: 'TIMEOUT' } : { state: 'cancelled' },
        );
      }
      finish.resolve();
      await busy.idle();
      await worker.idle();
      if (action === 'release') {
        expect(worker.observe()).toMatchObject({ state: 'completed', answer: 'resumed', step: 2 });
        expect(started).toEqual(['rolling', 'busy', 'rolling']);
      } else expect(started).toEqual(['rolling', 'busy']);
      expect(submitted).toHaveLength(1);
      expect(inspected).toHaveLength(1);
    } finally {
      finish.resolve();
      await host.close();
      vi.useRealTimers();
    }
  },
);

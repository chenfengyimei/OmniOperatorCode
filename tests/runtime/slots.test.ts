import { expect, test, vi } from 'vitest';
import { createManagedRuntime } from '@omnioperator/rt-composition/managed-v1';
import { dispatchFor } from '@omnioperator/rt-composition/dispatch-v1';
import { gateway } from '@omnioperator/rt-gateway';
import { assignment, answer, definition, limits, mock, owner, price } from './fixtures.js';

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

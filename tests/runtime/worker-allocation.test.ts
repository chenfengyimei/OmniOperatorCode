import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createManagedRuntime } from '@omnioperator/rt-composition/managed-v1';
import { dispatchFor } from '@omnioperator/rt-composition/dispatch-v1';
import { gateway } from '@omnioperator/rt-gateway';
import { expect, test, vi } from 'vitest';
import {
  answer,
  assignment,
  calls,
  definition,
  limits,
  mock,
  owner,
  port,
  price,
  settled,
  tool,
} from './fixtures.js';

function setup() {
  const budget = { ...limits, steps: 1, tools: 2 };
  const job = { ...assignment, allowedCapabilities: ['read'], deadline: Date.now() + 60000, budget };
  const model = vi.fn(() => answer());
  const input = {
    id: 'dev',
    identity: owner,
    config: { definition: { ...definition, tools: ['read'] }, price, limits: budget, continueOnLimit: true },
    bindings: [
      { spec: tool, workspace: job.workspaceBinding, identity: 'test', mode: 'exclusive' as const, port },
    ],
    gateway: gateway(mock(model), { binding: 'v1', allow: () => true }),
  };
  return { input, job, model };
}

test('the reservation is immutable across pause, host restart and attempts to reopen unscoped', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'allocation-'));
  let host = createManagedRuntime({ directory });
  const { input, job, model } = setup();
  const total = { steps: 2, tools: 3 };
  try {
    const dispatch = dispatchFor(host);
    for (const invalid of [{ steps: 0 }, { steps: 1.5 }, { tools: 1 }, { tools: Infinity }])
      expect(() => dispatch.openWorker(input, job, { ...total, ...invalid })).toThrow('DENIED');
    const request = { ...total };
    const { handle, total: active } = dispatch.openWorker(input, job, request);
    request.steps = 20;
    expect(active).toEqual(total);
    expect(Object.isFrozen(active)).toBe(true);
    handle.activate();
    handle.pause();
    expect(await handle.idle()).toMatchObject({ state: 'paused' });
    await host.close();
    host = createManagedRuntime({ directory });
    const reopened = dispatchFor(host);
    expect(() => host.openDormant(input, job)).toThrow('DENIED');
    for (const patch of [{ steps: 3 }, { tools: 4 }, { tools: 2 }])
      expect(() => reopened.openWorker(input, job, { ...total, ...patch })).toThrow('DENIED');
    model.mockReturnValueOnce(calls('read')).mockReturnValueOnce(calls('read', 'read'));
    const next = reopened.openWorker(input, job, total).handle;
    next.activate();
    next.resume();
    expect(await next.idle()).toMatchObject({ state: 'failed', reason: 'BUDGET', step: 2 });
    expect(model).toHaveBeenCalledTimes(2);
    expect(next.inspectOperations()).toHaveLength(3);
  } finally {
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a legacy overrun reconciles the sent key and cancels a planned sibling locally', async () => {
  const host = createManagedRuntime({ memory: true });
  const { input, job, model } = setup();
  const keys: string[] = [];
  const inspections: string[] = [];
  const legacy = {
    ...input,
    bindings: input.bindings.map((b) => ({
      ...b,
      port: {
        async submit(key: string, callId: string) {
          keys.push(key);
          return keys.length === 2 ? { state: 'review' as const } : settled(callId);
        },
        async inspect(key: string, callId: string) {
          inspections.push(key);
          return settled(callId);
        },
      },
    })),
  };
  try {
    model.mockReturnValueOnce(calls('read')).mockReturnValueOnce(calls('read', 'read'));
    const before = host.openDormant(legacy, job);
    before.activate();
    expect(await before.idle()).toMatchObject({ state: 'waiting-review' });
    expect(before.inspectOperations().map((o) => o.state)).toEqual(['settled', 'review', 'planned']);
    await before.drain();
    const { handle } = dispatchFor(host).openWorker(legacy, job, { steps: 2, tools: 2 });
    handle.activate();
    expect(await handle.idle()).toMatchObject({ state: 'failed', reason: 'BUDGET' });
    expect(inspections).toEqual([keys[1]]);
    expect(keys).toHaveLength(2);
    expect(model).toHaveBeenCalledTimes(2);
    expect(handle.inspectOperations().map((o) => o.result?.status)).toEqual(['ok', 'ok', 'cancelled']);
    await handle.release();
  } finally {
    await host.close();
  }
});

test('a mandatory final decision must fit the whole allocation before the first model call', async () => {
  const host = createManagedRuntime({ memory: true });
  const { input, job, model } = setup();
  const required = { ...input, config: { ...input.config, requireToolUse: true, requiredTools: ['read'] } };
  try {
    const { handle } = dispatchFor(host).openWorker(required, job, { steps: 1, tools: 3 });
    handle.activate();
    expect(await handle.idle()).toMatchObject({ state: 'failed', reason: 'BUDGET' });
    expect(model).not.toHaveBeenCalled();
    await handle.release();
  } finally {
    await host.close();
  }
});

import { test, expect } from 'vitest';
import { WorkerHost } from '@omnioperator/rt-worker';
import type { SessionClient } from '@omnioperator/rt-sdk';
import { definition, price, limits, assignment } from './fixtures.ts';
const base = { id: 'w1', config: { definition, price, limits }, workspace: 'workspace' };
test('reservation precedes asynchronous startup; denied expansion, cancellation and failure release', async () => {
  const host = new WorkerHost(() => 10, 2);
  const gate = Promise.withResolvers<SessionClient>();
  const a = host.createWorker({ ...base, start: () => gate.promise });
  const b = host.createWorker({
    ...base,
    id: 'w2',
    async start() {
      throw Error('setup');
    },
  });
  expect(() => a.assign({ ...assignment, allowedCapabilities: ['forbidden'] })).toThrow('DENIED');
  expect(() => a.assign({ ...assignment, budget: { ...limits, steps: 90 } })).toThrow('DENIED');
  // Expiry with and without a durable record is exercised by the SDK suite.
  const starting = a.assign(assignment);
  expect(a.assign(assignment)).toBe(starting);
  expect(() => b.assign({ ...assignment, assignmentId: 'other' })).toThrow('CONFLICT');
  await Promise.resolve();
  const stop = a.cancel();
  gate.reject(Error('failed setup'));
  await stop;
  await expect(starting).rejects.toThrow('failed setup');
  await expect(b.assign({ ...assignment, assignmentId: 'other' })).rejects.toThrow('setup');
  host.seal();
  expect(() => host.createWorker({ ...base, id: 'c', start: () => gate.promise })).toThrow('CLOSED');
});
test('pre-start cancellation creates no session and two pending allocations consume both slots', async () => {
  const h = new WorkerHost(() => 1, 2);
  let created = 0;
  const workers = ['a', 'b', 'c'].map((id) =>
    h.createWorker({
      ...base,
      id,
      workspace: id,
      async start() {
        created++;
        throw Error();
      },
    }),
  );
  const start = (i: number) => {
    const w = workers[i];
    if (!w) throw Error();
    return w.assign({ ...assignment, workspaceBinding: w.id, assignmentId: w.id });
  };
  const a = start(0),
    b = start(1);
  expect(() => start(2)).toThrow('LIMIT');
  await Promise.all(workers.map((w) => w.cancel()));
  await expect(a).rejects.toThrow('ABORTED');
  await expect(b).rejects.toThrow('ABORTED');
  expect(created).toBe(0);
});

test('the default host capacity matches the product budget center', async () => {
  const h = new WorkerHost(() => 1);
  const workers = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) =>
    h.createWorker({
      ...base,
      id,
      workspace: id,
      async start() {
        return {
          id: 'session-' + id,
          submit: () => 'run-' + id,
          getRun: () => ({
            state: 'running',
            usage: { requests: 0, tokens: 0, costMicros: 0, unknown: false },
          }),
          inspect: async () => ({
            state: 'running',
            usage: { requests: 0, tokens: 0, costMicros: 0, unknown: false },
          }),
          cancel() {},
          close: async () => {},
        } as unknown as SessionClient;
      },
    }),
  );
  const starts = workers
    .slice(0, 5)
    .map((worker) => worker.assign({ ...assignment, workspaceBinding: worker.id, assignmentId: worker.id }));
  expect(() => workers[5]?.assign({ ...assignment, workspaceBinding: 'f', assignmentId: 'f' })).toThrow(
    'LIMIT',
  );
  await Promise.all(starts.map((p) => p.catch(() => undefined)));
  await Promise.all(workers.map((worker) => worker.cancel()));
});

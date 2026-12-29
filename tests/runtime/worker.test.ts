import { test, expect } from 'vitest';
import { WorkerHost } from '@omnioperator/rt-worker';
import type { SessionClient } from '@omnioperator/rt-sdk';
import { hash } from '@omnioperator/rt-contracts';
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

test('a transient startup failure releases the reservation and can retry the same assignment', async () => {
  const host = new WorkerHost(() => 1, 1);
  let starts = 0;
  const worker = host.createWorker({
    ...base,
    async start() {
      starts++;
      if (starts === 1) throw Error('temporary setup failure');
      return {
        id: 'session-retry',
        submit: () => 'run-retry',
        getRun: () => ({
          state: 'completed',
          answer: 'ok',
          usage: { tokens: 3, costMicros: 0, unknown: false },
        }),
        inspect: async () => ({
          state: 'completed',
          answer: 'ok',
          usage: { tokens: 3, costMicros: 0, unknown: false },
        }),
        cancel() {},
        close: async () => {},
      } as unknown as SessionClient;
    },
  });
  await expect(worker.assign(assignment)).rejects.toThrow('temporary setup failure');
  expect(await worker.assign(assignment)).toBe('run-retry');
  expect(worker.report()).toMatchObject({ state: 'completed', output: 'ok' });
});

test('closing a settled Worker releases its id and assignment claim for recovery', async () => {
  const host = new WorkerHost(() => 1, 1);
  let starts = 0;
  const start = async () => {
    starts++;
    return {
      id: 'session-reopen',
      submit: () => 'run-reopen',
      getRun: () => ({
        state: 'completed',
        usage: { tokens: 1, costMicros: 0, unknown: false },
      }),
      inspect: async () => ({
        state: 'completed',
        usage: { tokens: 1, costMicros: 0, unknown: false },
      }),
      cancel() {},
      close: async () => {},
    } as unknown as SessionClient;
  };
  const first = host.createWorker({ ...base, start });
  await first.assign(assignment);
  await first.close();
  const second = host.createWorker({ ...base, start });
  await second.assign(assignment);
  expect(starts).toBe(2);
});

test('an unobservable run conservatively keeps its Worker slot occupied', async () => {
  const host = new WorkerHost(() => 1, 1);
  const broken = host.createWorker({
    ...base,
    async start() {
      return {
        id: 'session-broken',
        submit: () => 'run-broken',
        getRun: () => {
          throw Error('observation unavailable');
        },
        inspect: async () => {
          throw Error('observation unavailable');
        },
        cancel() {},
        close: async () => {},
      } as unknown as SessionClient;
    },
  });
  await broken.assign(assignment);
  const other = host.createWorker({
    ...base,
    id: 'w2',
    workspace: 'other',
    start: async () => {
      throw Error('must not start');
    },
  });
  expect(() => other.assign({ ...assignment, assignmentId: 'other', workspaceBinding: 'other' })).toThrow(
    'LIMIT',
  );
});

test('a submit error with no returned run id remains unknown and keeps the slot occupied', async () => {
  const host = new WorkerHost(() => 1, 1);
  const worker = host.createWorker({
    ...base,
    async start() {
      return {
        id: 'session-submit-unknown',
        submit: () => {
          throw Error('reply lost after submit');
        },
        getRun: () => {
          throw Error('run lookup unavailable');
        },
        inspect: async () => {
          throw Error('run lookup unavailable');
        },
        cancel() {},
        close: async () => {},
      } as unknown as SessionClient;
    },
  });
  await expect(worker.assign(assignment)).rejects.toThrow('reply lost after submit');
  const other = host.createWorker({
    ...base,
    id: 'w2',
    workspace: 'other',
    start: async () => {
      throw Error('must not start');
    },
  });
  expect(() => other.assign({ ...assignment, assignmentId: 'other', workspaceBinding: 'other' })).toThrow(
    'LIMIT',
  );
  await expect(worker.close()).rejects.toThrow('CONFLICT');
  expect(hash(['session-submit-unknown', assignment.assignmentId])).toMatch(/^[a-f0-9]{64}$/);
});

test('a cleanup error after startup failure cannot strand the transient reservation', async () => {
  const host = new WorkerHost(() => 1, 1);
  let starts = 0;
  const worker = host.createWorker({
    ...base,
    async start() {
      starts++;
      if (starts === 1)
        return {
          id: 'session-broken-close',
          submit: () => 'unreachable',
          getRun: () => {
            throw Error('NOT_FOUND');
          },
          inspect: async () => {
            throw Error('NOT_FOUND');
          },
          cancel() {},
          close: async () => {
            throw Error('close failed');
          },
        } as unknown as SessionClient;
      throw Error('retry setup');
    },
  });
  await expect(worker.assign({ ...assignment, deadline: 1 })).rejects.toThrow('NOT_FOUND');
  await expect(worker.assign(assignment)).rejects.toThrow('retry setup');
});

test('a lost submit reply can recover a durable run by its deterministic assignment key', async () => {
  const host = new WorkerHost(() => 1, 1);
  const sessionId = 'session-durable-submit';
  const runId = hash([sessionId, assignment.assignmentId]);
  const run = {
    id: runId,
    sessionId,
    turnId: assignment.assignmentId,
    state: 'completed',
    step: 1,
    revision: 1,
    answer: 'recovered',
    usage: { tokens: 4, costMicros: 0, unknown: false },
  };
  const worker = host.createWorker({
    ...base,
    async start() {
      return {
        id: sessionId,
        submit: () => {
          throw Error('reply lost');
        },
        getRun: (id: string) => {
          if (id !== runId) throw Error('missing');
          return run;
        },
        inspect: async () => run,
        cancel() {},
        close: async () => {},
      } as unknown as SessionClient;
    },
  });
  await expect(worker.assign(assignment)).rejects.toThrow('reply lost');
  expect(worker.report()).toMatchObject({ runId, state: 'completed', output: 'recovered' });
  await worker.close();
});

test('cancelling during startup never submits, keeps capacity through cleanup and closes once', async () => {
  const host = new WorkerHost(() => 1, 1);
  const open = Promise.withResolvers<SessionClient>();
  const closing = Promise.withResolvers<void>();
  const drain = Promise.withResolvers<void>();
  let submissions = 0,
    cancellations = 0,
    closes = 0;
  const worker = host.createWorker({ ...base, start: () => open.promise });
  const other = host.createWorker({
    ...base,
    id: 'w2',
    workspace: 'other',
    async start() {
      throw Error('second start');
    },
  });
  const next = () => other.assign({ ...assignment, assignmentId: 'other', workspaceBinding: 'other' });
  const admission = worker.assign(assignment);
  const rejected = expect(admission).rejects.toThrow('ABORTED');
  await Promise.resolve();
  const pending = Promise.all([worker.cancel(), worker.close(), worker.close()]);
  open.resolve({
    id: 'startup',
    submit() {
      submissions++;
      return 'wrong';
    },
    getRun() {
      throw Error('NOT_FOUND');
    },
    cancel() {
      cancellations++;
    },
    inspect: async () => ({ state: 'cancelled' }),
    async close() {
      closes++;
      closing.resolve();
      await drain.promise;
    },
  } as unknown as SessionClient);
  await closing.promise;
  try {
    expect(() => next()).toThrow('LIMIT');
  } finally {
    drain.resolve();
    await pending;
    await rejected;
  }
  expect({ submissions, cancellations, closes }).toEqual({ submissions: 0, cancellations: 0, closes: 1 });
  await expect(next()).rejects.toThrow('second start');
});

test('cancellation during adoption targets the original run once and a failed close is retryable', async () => {
  const host = new WorkerHost(() => 1);
  const open = Promise.withResolvers<SessionClient>();
  const worker = host.createWorker({ ...base, start: () => open.promise });
  const admission = worker.assign(assignment);
  await Promise.resolve();
  const stop = Promise.all([worker.cancel(), worker.cancel()]);
  const sessionId = 'adopted';
  const runId = hash([sessionId, assignment.assignmentId]);
  const cancelled: string[] = [];
  let closed = 0;
  const run = { id: runId, sessionId, turnId: assignment.assignmentId, state: 'running' };
  open.resolve({
    id: sessionId,
    submit() {
      throw Error('must not send');
    },
    getRun: (id: string) => {
      expect(id).toBe(runId);
      return run;
    },
    cancel: (id: string) => cancelled.push(id),
    inspect: async () => run,
    close: async () => {
      closed++;
    },
  } as unknown as SessionClient);
  await stop;
  await expect(admission).resolves.toBe(runId);
  await expect(worker.close()).rejects.toThrow('CONFLICT');
  run.state = 'cancelled';
  await Promise.all([worker.close(), worker.close(), worker.cancel()]);
  expect(cancelled).toEqual([runId]);
  expect(closed).toBe(1);
});

test.each(['sessionId', 'id', 'turnId'])('lost submission refuses a different %s', async (field) => {
  const host = new WorkerHost(() => 1);
  const sessionId = 'unknown';
  const run = {
    id: hash([sessionId, assignment.assignmentId]),
    sessionId,
    turnId: assignment.assignmentId,
    [field]: 'unrelated',
    state: 'completed',
    usage: { tokens: 0, costMicros: 0, unknown: false },
  };
  const worker = host.createWorker({
    ...base,
    async start() {
      return {
        id: sessionId,
        submit() {
          throw Error('reply lost');
        },
        getRun: () => run,
        inspect: async () => run,
        cancel() {
          throw Error('foreign cancellation');
        },
        async close() {},
      } as unknown as SessionClient;
    },
  });
  await expect(worker.assign(assignment)).rejects.toThrow('reply lost');
  expect(() => worker.report()).toThrow('NOT_FOUND');
  await expect(worker.close()).rejects.toThrow('CONFLICT');
});

test('a failed lookup during cancelled adoption must not release an unobserved workspace', async () => {
  const host = new WorkerHost(() => 1, 1);
  const open = Promise.withResolvers<SessionClient>();
  const worker = host.createWorker({ ...base, start: () => open.promise });
  const admission = worker.assign(assignment);
  await Promise.resolve();
  const stop = worker.cancel();
  let visible = false;
  const sessionId = 'retry-adoption';
  const runId = hash([sessionId, assignment.assignmentId]);
  const cancelled: string[] = [];
  open.resolve({
    id: sessionId,
    getRun() {
      if (!visible) throw Error('UNAVAILABLE');
      return { id: runId, sessionId, turnId: assignment.assignmentId, state: 'running' };
    },
    cancel: (id: string) => cancelled.push(id),
    inspect: async () => ({ state: 'cancelled' }),
    async close() {},
  } as unknown as SessionClient);
  await expect(admission).rejects.toThrow('UNAVAILABLE');
  await stop;
  await expect(worker.close()).rejects.toThrow('CONFLICT');
  const other = host.createWorker({ ...base, id: 'other', start: () => open.promise });
  expect(() => other.assign({ ...assignment, assignmentId: 'other' })).toThrow('LIMIT');
  visible = true;
  await worker.close();
  expect(cancelled).toEqual([runId]);
});

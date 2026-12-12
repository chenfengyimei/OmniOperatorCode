import { join } from 'node:path';
import { it, expect } from 'vitest';
import { createKernel, type StorageFactory } from '@omnioperator/composition';
import { SystemClock } from '@omnioperator/platform';
import type { CloseReport, Result, View } from '@omnioperator/protocols';
import { openSQLite } from '@omnioperator/storage';
import {
  TestBackend,
  fixtures,
  invokeGrant,
  nextTurn,
  testOptions,
  testClient,
  unwrap,
  withTempDirectory,
} from '@omnioperator/testing';
function p95(values: number[]) {
  const upper = values.toSorted((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
  if (upper === undefined) throw new Error('missing measurements');
  return upper;
}
it(
  'R12 times writes, queued executions and cancellation in 20 SQLite contention rounds',
  () =>
    withTempDirectory(async (dir) => {
      const writes: number[] = [],
        queue: number[] = [],
        cancels: number[] = [];
      const open: StorageFactory = (clock, boot, storeId) => {
        const result = openSQLite(join(dir, 'latency.db'), clock, boot, storeId);
        const store = unwrap(result),
          atomic = store.atomic.bind(store);
        store.atomic = (write, fn) => {
          const begin = performance.now();
          const result = atomic(write, fn);
          if (write && result.ok) writes.push(performance.now() - begin);
          return result;
        };
        return result;
      };
      const backend = new TestBackend(),
        clock = new SystemClock(),
        execute = backend.execute.bind(backend);
      let queuedAt = 0,
        cancelledAt = 0;
      backend.execute = async (env, signal) => {
        if (backend.calls.execute % 2 === 1) queue.push(performance.now() - queuedAt);
        const unsubscribe = signal.onCancel(() => cancels.push(performance.now() - cancelledAt));
        try {
          return await execute(env, signal);
        } finally {
          unsubscribe();
        }
      };
      const host = createKernel({
        ...testOptions(backend, clock),
        storage: { kind: 'adapter', open },
        instance: { maxActive: 1, maxPerSubject: 1 },
      });
      unwrap(await host.start());
      let closed: Result<CloseReport>;
      try {
        const api = unwrap(host.management()),
          expires = clock.sample().wallMs + 60000;
        const client = await testClient(api, fixtures().Subject, expires);
        const grant = unwrap(
          await api.grant(unwrap(api.admin('grants', 'lab')), invokeGrant(false, expires)),
        );
        const submit = (key: string) =>
          client.submit(grant.id, { ...fixtures().Request, key, timeoutMs: 10000 });
        for (let i = 0; i < 20; i++) {
          const gate = Promise.withResolvers<void>();
          backend.gate = gate.promise;
          let second: View;
          try {
            const first = unwrap(await submit('first' + i));
            await nextTurn();
            second = unwrap(await submit('second' + i));
            queuedAt = performance.now();
            await nextTurn();
            expect(unwrap(await client.get(second.id)).phase).toBe('ready');
            cancelledAt = performance.now();
            unwrap(await client.cancel(first.id));
          } finally {
            gate.resolve();
          }
          await nextTurn();
          expect(unwrap(await client.get(second.id)).receipt?.reason).toBe('succeeded');
        }
        expect(unwrap(host.health())).toMatchObject({ active: 0, blocked: 0 });
      } finally {
        closed = await host.close();
      }
      expect(unwrap(closed).complete).toBe(true);
      expect(backend.calls.execute).toBe(40);
      expect(backend.calls.cancel).toBe(20);
      expect(backend.counter.count).toBe(20);
      expect(queue).toHaveLength(20);
      expect(cancels).toHaveLength(20);
      const result = { writeMs: p95(writes), queueMs: p95(queue), cancelMs: p95(cancels) };
      console.log('N04 R12', JSON.stringify({ writes: writes.length, rounds: queue.length, ...result }));
      for (const sample of Object.values(result)) expect(sample).toBeLessThanOrEqual(500);
    }),
  20000,
);

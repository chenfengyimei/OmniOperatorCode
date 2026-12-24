import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import * as P from '@omnioperator/protocols';
import {
  createCoordinatedKernel,
  openResourceCoordinator,
  type PhysicalTarget,
} from '@omnioperator/composition/coordinated-v1';
import { createMemoryResourceCoordinator, createResourceCoordinator } from '@omnioperator/storage';
import {
  fixtures,
  invokeGrant,
  nextTurn,
  testClient,
  testOptions,
  TestBackend,
  unwrap,
  withTempDirectory,
} from '@omnioperator/testing';

const target: PhysicalTarget = {
  spaceId: 'lab',
  targetId: 'counter1',
  identity: 'c'.repeat(64),
  revision: 1,
};

async function eventually<T>(read: () => Promise<T | undefined>, timeout = 5000): Promise<T> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out');
}

test('K16 refuses a non-durable coordinator and the durable ledger serializes physical targets', () =>
  withTempDirectory((directory) => {
    const memory = createMemoryResourceCoordinator();
    expect(createCoordinatedKernel(testOptions(), target, memory)).toMatchObject({
      ok: false,
      error: { code: 'DENIED' },
    });

    const first = unwrap(createResourceCoordinator(directory));
    const second = unwrap(openResourceCoordinator(directory));
    const key = unwrap(P.digest('k12.physical-target.v1', { identity: target.identity, revision: 1 }));
    const lease = { key, operationId: 'op1', bootId: 'boot1', fence: 1, until: 5000 } as const;
    expect(first.claim(lease).ok).toBe(true);
    expect(second.claim({ ...lease, operationId: 'op2', bootId: 'boot2' })).toMatchObject({
      ok: false,
      error: { code: 'BUSY' },
    });
    expect(second.inspect({ ...lease, operationId: 'op2', bootId: 'boot2' })).toMatchObject({
      ok: true,
      value: 'other',
    });
    expect(second.release({ ...lease, operationId: 'op2', bootId: 'boot2' })).toMatchObject({
      ok: false,
      error: { code: 'STALE' },
    });
    expect(first.release(lease).ok).toBe(true);
    expect(second.claim({ ...lease, operationId: 'op2', bootId: 'boot2', fence: 2 }).ok).toBe(true);
    expect(first.close().ok).toBe(true);
    expect(second.close().ok).toBe(true);
  }));

test('a locked durable ledger stays retryable instead of becoming an unavailable failure', () =>
  withTempDirectory((directory) => {
    const first = unwrap(createResourceCoordinator(directory));
    const second = unwrap(createResourceCoordinator(directory));
    const key = unwrap(P.digest('k12.physical-target.v1', { identity: target.identity, revision: 1 }));
    const lease = { key, operationId: 'op1', bootId: 'boot1', fence: 1, until: 5000 } as const;
    const lock = new DatabaseSync(join(directory, 'k12-resources.db'), { timeout: 0 });
    try {
      lock.exec('BEGIN IMMEDIATE');
      expect(second.claim(lease)).toMatchObject({
        ok: false,
        error: { code: 'BUSY' },
      });
    } finally {
      lock.exec('ROLLBACK');
      lock.close();
      first.close();
      second.close();
    }
  }));

test('an unmatched coordination row keeps startup available but blocks dispatch for explicit review', async () =>
  withTempDirectory(async (directory) => {
    const coordinator = unwrap(createResourceCoordinator(directory));
    const key = unwrap(P.digest('k12.physical-target.v1', { identity: target.identity, revision: 1 }));
    expect(
      coordinator.claim({ key, operationId: 'old-operation', bootId: 'old-boot', fence: 1, until: 5000 }),
    ).toMatchObject({ ok: true });
    const host = unwrap(createCoordinatedKernel(testOptions(), target, coordinator));
    try {
      expect(await host.kernel.start()).toMatchObject({ ok: true });
      const api = unwrap(host.kernel.management());
      const client = await testClient(api);
      const grant = unwrap(await api.grant(unwrap(api.admin('grants', 'lab')), invokeGrant()));
      const request = { ...fixtures().Request, isolation: 'mock' as const };
      const op = unwrap(await client.submit(grant.id, request));
      await nextTurn();
      expect(op.phase).toBe('ready');
      expect(unwrap(host.kernel.health()).admitting).toBe(true);
    } finally {
      await host.kernel.close();
      coordinator.close();
    }
  }));

test('two independent kernel databases cannot dispatch one physical target in parallel', async () =>
  withTempDirectory(async (directory) => {
    const a = `${directory}/a`;
    const b = `${directory}/b`;
    const coordination = `${directory}/coordination`;
    mkdirSync(a);
    mkdirSync(b);
    mkdirSync(coordination);
    const shared = unwrap(createResourceCoordinator(coordination));
    const backendA = new TestBackend();
    const backendB = new TestBackend();
    let releaseGate = () => {};
    backendA.gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const coordinatorB = unwrap(createResourceCoordinator(coordination));
    const first = unwrap(
      createCoordinatedKernel(
        { ...testOptions(backendA), storage: { kind: 'sqlite', directory: a } },
        target,
        shared,
      ),
    );
    const second = unwrap(
      createCoordinatedKernel(
        { ...testOptions(backendB), storage: { kind: 'sqlite', directory: b } },
        target,
        coordinatorB,
      ),
    );
    try {
      unwrap(await first.kernel.start());
      unwrap(await second.kernel.start());
      const apiA = unwrap(first.kernel.management());
      const apiB = unwrap(second.kernel.management());
      const clientA = await testClient(apiA);
      const clientB = await testClient(apiB);
      const grantA = unwrap(await apiA.grant(unwrap(apiA.admin('grants', 'lab')), invokeGrant()));
      const grantB = unwrap(await apiB.grant(unwrap(apiB.admin('grants', 'lab')), invokeGrant()));
      const request = { ...fixtures().Request, isolation: 'mock' as const };
      const opA = unwrap(await clientA.submit(grantA.id, { ...request, key: 'physical-a' }));
      await eventually(async () => (backendA.calls.create > 0 ? true : undefined));
      const opB = unwrap(await clientB.submit(grantB.id, { ...request, key: 'physical-b' }));
      await nextTurn();
      expect(backendB.calls.create).toBe(0);
      expect(opB.phase).toBe('ready');
      releaseGate();
      await eventually(async () => {
        const view = unwrap(await clientA.get(opA.id));
        return view.receipt && view.cleanup === 'clear' ? view : undefined;
      });
      const completedB = await eventually(async () => {
        const view = unwrap(await clientB.get(opB.id));
        return view.receipt && view.cleanup === 'clear' ? view : undefined;
      });
      expect(completedB.receipt?.reason).toBe('succeeded');
      expect(backendB.calls.create).toBe(1);
    } finally {
      releaseGate();
      await first.kernel.close();
      await second.kernel.close();
      shared.close();
      coordinatorB.close();
    }
  }));

test('a second kernel can restart while another boot holds the physical target and wait in K12', async () =>
  withTempDirectory(async (directory) => {
    const a = `${directory}/a`;
    const b = `${directory}/b`;
    const coordination = `${directory}/coordination`;
    mkdirSync(a);
    mkdirSync(b);
    mkdirSync(coordination);
    const shared = unwrap(createResourceCoordinator(coordination));
    const backendA = new TestBackend();
    const backendB = new TestBackend();
    let releaseGate = () => {};
    backendA.gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const first = unwrap(
      createCoordinatedKernel(
        { ...testOptions(backendA), storage: { kind: 'sqlite', directory: a } },
        target,
        shared,
      ),
    );
    const initialSecondCoordinator = unwrap(createResourceCoordinator(coordination));
    const initialSecond = unwrap(
      createCoordinatedKernel(
        { ...testOptions(backendB), storage: { kind: 'sqlite', directory: b } },
        target,
        initialSecondCoordinator,
      ),
    );
    let restarted: ReturnType<typeof unwrap<typeof initialSecond>> | undefined;
    let restartedCoordinator: ReturnType<typeof unwrap<typeof initialSecondCoordinator>> | undefined;
    try {
      unwrap(await first.kernel.start());
      unwrap(await initialSecond.kernel.start());
      const apiA = unwrap(first.kernel.management());
      const clientA = await testClient(apiA);
      const grantA = unwrap(await apiA.grant(unwrap(apiA.admin('grants', 'lab')), invokeGrant()));
      const request = { ...fixtures().Request, isolation: 'mock' as const };
      const opA = unwrap(await clientA.submit(grantA.id, { ...request, key: 'restart-a' }));
      await eventually(async () => (backendA.calls.create > 0 ? true : undefined));
      unwrap(await initialSecond.kernel.close());
      initialSecondCoordinator.close();

      restartedCoordinator = unwrap(createResourceCoordinator(coordination));
      restarted = unwrap(
        createCoordinatedKernel(
          { ...testOptions(backendB), storage: { kind: 'sqlite', directory: b } },
          target,
          restartedCoordinator,
        ),
      );
      unwrap(await restarted.kernel.start());
      expect(unwrap(restarted.kernel.health()).admitting).toBe(true);
      const apiB = unwrap(restarted.kernel.management());
      const clientB = await testClient(apiB);
      const grantB = unwrap(await apiB.grant(unwrap(apiB.admin('grants', 'lab')), invokeGrant()));
      const opB = unwrap(await clientB.submit(grantB.id, { ...request, key: 'restart-b' }));
      await nextTurn();
      expect(backendB.calls.create).toBe(0);
      expect(opB.phase).toBe('ready');
      releaseGate();
      await eventually(async () => {
        const view = unwrap(await clientA.get(opA.id));
        return view.receipt && view.cleanup === 'clear' ? view : undefined;
      });
      const completedB = await eventually(async () => {
        const view = unwrap(await clientB.get(opB.id));
        return view.receipt && view.cleanup === 'clear' ? view : undefined;
      });
      expect(completedB.receipt?.reason).toBe('succeeded');
      expect(backendB.calls.create).toBe(1);
    } finally {
      releaseGate();
      await first.kernel.close();
      await initialSecond.kernel.close();
      if (restarted) await restarted.kernel.close();
      shared.close();
      restartedCoordinator?.close();
    }
  }));

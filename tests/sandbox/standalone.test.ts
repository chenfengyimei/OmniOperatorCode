import { expect, test } from 'vitest';
import { fail, ok } from '@omnioperator/protocols';
import { Environments, type Operations } from '@omnioperator/sb-core';
import { createSandbox } from '@omnioperator/sb-sdk';
import { WorkspaceRegistry } from '@omnioperator/sb-workspace';
import { fixtures, hash, MockProvider, signal, unwrap } from './fixtures.js';

test('standalone SDK rejects mock claims, copied or reused handles and mutated policies before allocation', async () => {
  const { sb03: p, sb01: a } = fixtures();
  let permits = 0;
  const provider = new MockProvider();
  const registry = new WorkspaceRegistry({ observe: () => fail('DENIED'), temporary: () => fail('DENIED') });
  const options = {
    now: () => 5,
    bootId: 'boot',
    provider,
    identity: hash,
    registry,
    capacity: p.budget,
    enforcement: {},
    bound: async <T>(value: Promise<T>) => value,
    journal: { load: () => ok([]), append: () => fail('AUDIT') },
    inspector: {
      async stop() {
        return fail('BLOCKED');
      },
    },
    authority: () =>
      ok({
        registration: p.workspace,
        providerIdentity: hash,
        spaceId: a.spaceId,
        bootId: a.bootId,
        grant: p,
        host: p,
        validUntil: 5000,
        inputDigest: hash,
      }),
    permit: () => {
      permits++;
      return ok(undefined);
    },
  };
  const host = unwrap(await createSandbox(options));
  const s = host.sandbox;
  const prepared = unwrap(s.prepare(p));
  const attempt = { ...a, policyDigest: prepared.digest };
  expect((await s.create(attempt, { ...prepared })).ok).toBe(false);
  expect(await s.create(attempt, prepared)).toMatchObject({ error: { code: 'ISOLATION' } });
  expect((await s.create(attempt, prepared)).ok).toBe(false);
  expect(permits).toBe(0);
  expect(provider.calls.execute).toBe(0);
  expect(host.occupancy().concurrent).toBe(0);
  expect(Object.keys(s).sort()).toEqual([
    'cancel',
    'create',
    'describeCapabilities',
    'destroy',
    'execute',
    'health',
    'inspect',
    'prepare',
    'probe',
  ]);
  expect(s.prepare({ ...p, backendId: 'replacement' }).ok).toBe(false);
  unwrap(await host.close());
  expect(s.prepare(p).ok).toBe(false);
  expect(unwrap(await s.health())).toBe('closed');
});

test('closing during creation drains the issued handle even if the caller never receives it', async () => {
  const envs = new Environments();
  const seen: string[] = [];
  let accept = () => {};
  const ready = new Promise<void>((r) => {
    accept = r;
  });
  const create = envs.create(async () => {
    await ready;
    return ok({
      run: async () => fail('DENIED'),
      cancel: async () => {
        seen.push('cancel');
        return ok(undefined);
      },
      dispose: async () => {
        seen.push('dispose');
        return ok(fixtures().sb11);
      },
    });
  });
  await Promise.resolve();
  const closing = envs.close();
  accept();
  expect((await create).ok).toBe(false);
  unwrap(await closing);
  expect(seen).toEqual(['cancel', 'dispose']);
  expect(envs.size).toBe(0);
});

test('a missing stop proof retains ownership, duplicate destroy converges, and cancellation wins before dispatch', async () => {
  const envs = new Environments();
  let launched = 0,
    releases = 0;
  const ops: Operations = {
    run: async (_s, cancelled) => {
      if (!cancelled()) launched++;
      return fail('CANCELLED');
    },
    cancel: async () => ok(undefined),
    dispose: async () => (++releases === 1 ? fail('BLOCKED') : ok(fixtures().sb11)),
  };
  const h = unwrap(await envs.create(async () => ok(ops)));
  const result = envs.execute(h, signal);
  const closing = envs.close();
  expect((await result).ok).toBe(false);
  expect((await closing).ok).toBe(false);
  expect(envs.size).toBe(1);
  const [a, b] = await Promise.all([envs.destroy(h), envs.destroy(h)]);
  expect(unwrap(a).stopped).toBe(true);
  expect(b).toEqual(a);
  expect(envs.size).toBe(0);
  expect(launched).toBe(0);
  expect(releases).toBe(2);
});

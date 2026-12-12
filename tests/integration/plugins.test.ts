import { expect, it } from 'vitest';
import * as P from '@omnioperator/protocols';
import { createKernel } from '@omnioperator/composition';
import {
  counterPlugin,
  fixtures,
  invokeGrant,
  nextTurn,
  status,
  testClient,
  testOptions,
  TestBackend,
  unwrap,
} from '@omnioperator/testing';
const f = fixtures();
async function installed(factory?: P.PluginFactory) {
  const backend = new TestBackend(),
    plugin = counterPlugin(backend.counter);
  const source = {
    ...plugin,
    factory: factory ?? plugin.factory,
    spaceId: 'lab',
    validators: [backend.counter.validator],
  };
  const host = createKernel({ ...testOptions(backend), definitions: [], plugins: [source] });
  unwrap(await host.start());
  const api = unwrap(host.management()),
    admin = unwrap(api.admin('plugin', 'lab')),
    client = await testClient(api);
  const activate = () => api.activate(admin, source.manifest, source.factory);
  const grant = () => api.grant(unwrap(api.admin('grants', 'lab')), invokeGrant());
  return { host, source, api, admin, client, backend, activate, grant };
}
it('K14 validates the trusted factory and manifest, drains before removal and never revives old generations', async () => {
  const { api, admin, source, client, backend, activate, grant, host } = await installed();
  const { manifest } = source;
  expect(status(await api.activate(admin, manifest, async () => P.ok(undefined)))).toBe('DENIED');
  expect(status(await api.activate(admin, { ...manifest, content: 'a'.repeat(64) }, source.factory))).toBe(
    'DENIED',
  );
  expect(unwrap(await activate()).state).toBe('active');
  expect(status(await activate())).toBe('CONFLICT');
  expect(source.calls.factory).toBe(1);
  const g = unwrap(await grant());
  const latch = Promise.withResolvers<void>();
  backend.gate = latch.promise;
  const view = unwrap(await client.submit(g.id, f.Request));
  await nextTurn();
  expect(unwrap(await api.unload(admin, manifest.id))).toMatchObject({
    state: 'draining',
    residual: ['execution'],
  });
  expect(unwrap(await client.discover('test.count', 'counter1'))).toEqual([]);
  expect(status(await client.submit(g.id, f.Request))).toBe('DENIED');
  latch.resolve();
  await nextTurn();
  expect(unwrap(await client.get(view.id)).receipt?.reason).toBe('revoked');
  expect(unwrap(await api.unload(admin, manifest.id)).state).toBe('absent');
  expect(source.calls.cleanup).toBe(1);
  unwrap(await activate());
  expect(status(await grant())).toBe('STALE');
  const cap = { ...f.CapabilityRef, generation: 2 };
  const newer = unwrap(
    await api.grant(unwrap(api.admin('grants', 'lab')), { ...invokeGrant(), capability: cap }),
  );
  unwrap(await client.submit(newer.id, { ...f.Request, capability: cap, key: 'new' }));
  await nextTurn();
  expect(backend.counter.count).toBe(1);
  expect(unwrap(await host.close()).complete).toBe(true);
  expect(source.calls.cleanup).toBe(2);
});
it('K14 activation failure rolls back all declarations, unrolls ownership in reverse and closes the scope', async () => {
  const log: string[] = [];
  let captured: P.PluginScope | undefined;
  const { source, host, activate, grant } = await installed(async (scope) => {
    captured = scope;
    for (const id of ['first', 'last'])
      unwrap(
        scope.own(id, async () => {
          log.push(id);
          return P.ok(undefined);
        }),
      );
    throw new Error('untrusted text');
  });
  expect(status(await activate())).toBe('INVALID');
  expect(log).toEqual(['last', 'first']);
  expect(status(await grant())).toBe('STALE');
  if (!captured) throw new Error();
  expect(status(captured.declare(source.manifest.capabilities[0] ?? f.Declaration))).toBe('CLOSED');
  unwrap(await host.close());
  expect(log).toHaveLength(2);
});

import { test, expect } from 'vitest';
import type { Manifest } from '@omnioperator/ex-contracts';
import { createExtensionHost } from '@omnioperator/ex-core';
import { bindScope, hash, pathOf } from '@omnioperator/cp-core';
const host = () =>
  createExtensionHost(
    { project: 'p', expires: 50, packages: ['a', 'b'], permissions: [], revision: 1 },
    () => 2,
    () => true,
    async () => {},
  );
function pack(id: string, deps: string[] = []): Manifest {
  return {
    id,
    version: '1.0.0',
    kind: 'builtin',
    content: hash(id),
    schemaDigest: hash('schema'),
    isolation: 'trusted',
    permissions: [],
    contributions: [{ name: id, kind: 'tool', version: '1.0.0' }],
    dependencies: deps.map((id) => ({ id, version: '1.0.0' })),
  };
}
test('dependency and contribution checks never publish partial batches', () => {
  const h = host();
  expect(() => h.registerPackages([pack('a', ['b']), pack('b', ['a'])])).toThrow('CYCLE');
  expect(() =>
    h.registerPackages([pack('a'), { ...pack('b'), contributions: pack('a').contributions }]),
  ).toThrow('CONFLICT');
  expect(() => h.registerPackage({ ...pack('a'), kind: 'external' })).toThrow('DENIED');
  expect(h.registerPackages([pack('b', ['a']), pack('a')]).map((m) => m.id)).toEqual(['a', 'b']);
  h.enablePackage('a');
  h.enablePackage('b');
  expect(h.listContributions().length).toBe(2);
});
test('drain cancels in-flight users and fences old generations', async () => {
  const h = host();
  h.registerPackage(pack('a'));
  h.enablePackage('a');
  const late = h.use(
    'a',
    1,
    (signal) => new Promise<void>((r) => signal.addEventListener('abort', () => r())),
  );
  const stop = h.disablePackage('a');
  expect(h.listContributions()).toEqual([]);
  await expect(late).rejects.toThrow('DENIED');
  await stop;
  h.enablePackage('a');
  await expect(h.use('a', 1, async () => 1)).rejects.toThrow('DENIED');
  await h.disablePackage('a');
  h.unloadPackage('a');
  expect(() => h.registerPackage({ ...pack('a'), content: hash(2) })).toThrow('CONFLICT');
});
test('task binding checks components, approval and revocation', () => {
  let active = '';
  const h = bindScope(
    {
      project: 'p',
      workspace: 'w',
      assignment: 'a',
      actor: 'b',
      revision: 1,
      generation: 1,
      read: ['.'],
      write: ['src'],
      policy: 'x',
      expires: 40,
      tools: ['edit'],
    },
    () => 1,
    () => active,
  );
  active = h.binding;
  const req = { tool: 'edit', mode: 'write' as const, paths: ['src/a'], inputDigest: hash('data') };
  expect(h.authorize(req).approval).toBe(false);
  expect(h.authorize({ ...req, mode: 'push' }).approval).toBe(true);
  expect(() => h.authorize({ ...req, paths: ['src2/a'] })).toThrow();
  for (const p of ['../x', 'a/.git/HEAD', 'CON', 'c:/x', '/x', 'a//b', 'a/.env.local'])
    expect(() => pathOf(p)).toThrow();
  active = 'revoked';
  expect(() => h.authorize(req)).toThrow('STALE');
});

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

test('large path scopes use a bounded hierarchical binding', () => {
  const paths = Array.from({ length: 65536 }, (_, index) => `src/u${index}.js`);
  let active = '';
  const scope = {
    project: 'p',
    workspace: 'w',
    assignment: 'a',
    actor: 'b',
    revision: 1,
    generation: 1,
    read: paths,
    write: [] as string[],
    policy: 'x',
    expires: 40,
    tools: ['inspect'] as string[],
  } as const;
  const h = bindScope(
    scope,
    () => 1,
    () => active,
  );
  active = h.binding;
  expect(
    h.authorize({ tool: 'inspect', mode: 'read', paths: ['src/u65535.js'], inputDigest: hash('data') }),
  ).toEqual(expect.objectContaining({ binding: h.binding, approval: false }));
  const altered = bindScope(
    { ...scope, read: paths.toSpliced(65535, 1, 'src/other.js') },
    () => 1,
    () => '',
  );
  expect(altered.binding).not.toBe(h.binding);
});

function packageGraph() {
  let revoked = '';
  const h = createExtensionHost(
    { project: 'p', expires: 50, packages: ['a', 'b', 'c', 'other'], permissions: [], revision: 1 },
    () => 1,
    (m) => m.id !== revoked,
    async () => {},
  );
  h.registerPackages([pack('c', ['b']), pack('b', ['a']), pack('a'), pack('other')]);
  for (const id of ['a', 'b', 'c', 'other']) h.enablePackage(id);
  return {
    h,
    revoke: () => {
      revoked = 'a';
    },
  };
}
test('a revoked dependency disallows transitive consumers while unrelated packages still work', async () => {
  const { h, revoke } = packageGraph();
  revoke();
  let executed = false;
  await expect(
    h.use('c', 1, async () => {
      executed = true;
    }),
  ).rejects.toThrow('DENIED');
  expect(executed).toBe(false);
  expect(() => h.enablePackage('c')).toThrow('DENIED');
  expect(h.listContributions().map((c) => c.name)).toEqual(['other']);
  expect(await h.use('other', 1, async () => 'ok')).toBe('ok');
});
test('withdrawal while work is running fences a dependent result and still allows ordered cleanup', async () => {
  const { h, revoke } = packageGraph();
  const work = Promise.withResolvers<string>();
  const result = h.use('c', 1, () => work.promise);
  revoke();
  work.resolve('late');
  await expect(result).rejects.toThrow('DENIED');
  await expect(h.disablePackage('a')).rejects.toThrow('DEPENDENCY');
  for (const name of ['c', 'b', 'a']) {
    await h.disablePackage(name);
    h.unloadPackage(name);
  }
  expect(h.listContributions().map((c) => c.name)).toEqual(['other']);
});
test('registration rejects truthy trust and invalid clock values', () => {
  for (const [time, trust] of [
    [1, 'false'],
    [-1, true],
    ['0', true],
  ] as const) {
    const h = createExtensionHost(
      { project: 'p', expires: 50, packages: ['a'], permissions: [], revision: 1 },
      () => time as number,
      () => trust as boolean,
      async () => {},
    );
    expect(() => h.registerPackage(pack('a'))).toThrow('DENIED');
  }
});

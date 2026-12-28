import { expect, test } from 'vitest';
import type * as E from '@omnioperator/ex-contracts';
import { digest } from '@omnioperator/protocols';
import { authorizeInstall, createMarketplace } from '@omnioperator/ex-market-core';
import type { MarketplaceStore, PublishRequest, Release } from '@omnioperator/ex-market-contracts';

const digestOf = (letter: string) => letter.repeat(64);
const manifest = (id = 'acme.todo', version = '1.0.0'): E.Manifest => ({
  id,
  version,
  kind: 'external',
  content: digestOf('a'),
  dependencies: [],
  contributions: [{ kind: 'tool', name: 'todo.list', version }],
  permissions: ['read'],
  isolation: 'isolated',
  schemaDigest: digestOf('c'),
});
function manifestDigest(value: E.Manifest) {
  const result = digest('market.manifest.v1', value);
  if (!result.ok) throw Error('digest');
  return result.value;
}
function request(id = 'acme.todo', version = '1.0.0'): PublishRequest {
  const item = manifest(id, version);
  return {
    manifest: item,
    release: {
      id,
      version,
      protocol: '1.0.0',
      kind: 'bundle',
      publisher: 'acme',
      keyId: 'release-key',
      signature: { algorithm: 'ed25519-sha256', keyId: 'release-key', value: digestOf('d') },
      manifestDigest: manifestDigest(item),
      artifact: { digest: digestOf('b'), size: 128, mediaType: 'application/zip' },
      summary: 'Todo helpers',
      description: 'A small isolated todo extension.',
      requested: ['read'],
      review: 'maintainer',
    },
  };
}
function setup(store?: MarketplaceStore) {
  let accepted = true;
  const options = {
    now: () => 100,
    artifact: (artifact: Readonly<{ size: number }>) => artifact.size === 128,
    verify: ({ signature }: { signature: { value: string } }) =>
      accepted && signature.value === digestOf('d'),
    review: () => accepted,
    ...(store ? { store } : {}),
  };
  const catalog = createMarketplace(options);
  return { catalog, setAccepted: (value: boolean) => (accepted = value) };
}

test('marketplace keeps immutable releases pending until review and always resolves isolated plans', () => {
  const { catalog } = setup();
  const submitted = catalog.submit(request());
  expect(submitted.state).toBe('submitted');
  expect(() => catalog.resolve('acme.todo', '1.0.0')).toThrow('DENIED');
  expect(catalog.publish('acme.todo', '1.0.0')).toMatchObject({ state: 'published', created: 100 });
  const plan = catalog.resolve('acme.todo', '1.0.0');
  expect(plan.isolation).toBe('isolated');
  expect(plan.requiresApproval).toBe(true);
  expect(plan.planDigest).toHaveLength(64);
  expect(plan.manifest.id).toBe('acme.todo');
  submitted.summary = 'mutated caller copy';
  expect(catalog.resolve('acme.todo', '1.0.0').release.summary).toBe('Todo helpers');
});

test('marketplace rejects namespace, digest, permission and trusted-package escalation', () => {
  const { catalog } = setup();
  expect(() => catalog.submit({ ...request(), release: { ...request().release, id: 'other.todo' } })).toThrow(
    'INVALID',
  );
  expect(() =>
    catalog.submit({ ...request(), release: { ...request().release, manifestDigest: digestOf('e') } }),
  ).toThrow('INVALID');
  expect(() => catalog.submit({ ...request(), manifest: { ...manifest(), isolation: 'trusted' } })).toThrow(
    'INVALID',
  );
  expect(() => catalog.submit({ ...request(), release: { ...request().release, requested: [] } })).toThrow(
    'INVALID',
  );
  expect(() =>
    catalog.submit({ ...request(), release: { ...request().release, extra: true } as never }),
  ).toThrow('INVALID');
});

test('marketplace deduplicates the same immutable release and rejects replacement bytes', () => {
  const { catalog } = setup();
  const first = catalog.submit(request());
  const second = catalog.submit(request());
  expect(second).toEqual(first);
  expect(() =>
    catalog.submit({
      ...request(),
      release: { ...request().release, artifact: { ...request().release.artifact, digest: digestOf('e') } },
    }),
  ).toThrow('CONFLICT');
});

test('marketplace defaults search to published and terminal releases cannot be resolved', () => {
  const { catalog } = setup();
  catalog.submit(request('acme.alpha'));
  catalog.submit(request('acme.beta'));
  expect(catalog.search({ publisher: 'acme', limit: 10 }).items).toHaveLength(0);
  catalog.publish('acme.alpha', '1.0.0');
  catalog.publish('acme.beta', '1.0.0');
  const page = catalog.search({ publisher: 'acme', limit: 1 });
  expect(page.items).toHaveLength(1);
  expect(page.next).toBeTruthy();
  const nextQuery = { publisher: 'acme' as const, limit: 1, after: page.next as string };
  expect(catalog.search(nextQuery).items).toHaveLength(1);
  catalog.yank('acme.alpha', '1.0.0');
  expect(() => catalog.resolve('acme.alpha', '1.0.0')).toThrow('DENIED');
});

test('publisher verification and maintainer review are explicit hooks', () => {
  const { catalog, setAccepted } = setup();
  setAccepted(false);
  expect(() => catalog.submit(request())).toThrow('DENIED');
  setAccepted(true);
  catalog.submit(request());
  setAccepted(false);
  expect(() => catalog.publish('acme.todo', '1.0.0')).toThrow('DENIED');
});

test('store snapshots are detached and restore immutable releases', () => {
  let saved: ReturnType<MarketplaceStore['load']> = [];
  const store: MarketplaceStore = {
    load: () => saved,
    save: (records) => {
      saved = structuredClone(records);
    },
  };
  const first = setup(store).catalog;
  first.submit(request());
  const snapshot = first.snapshot();
  const stored = snapshot[0];
  if (!stored) throw Error('missing snapshot');
  stored.release.summary = 'caller mutation';
  const restored = setup(store).catalog;
  expect(restored.snapshot()[0]?.release.summary).toBe('Todo helpers');
});

test('resolved plans require current project policy before activation', () => {
  const { catalog } = setup();
  catalog.submit(request());
  catalog.publish('acme.todo', '1.0.0');
  const plan = catalog.resolve('acme.todo', '1.0.0');
  expect(
    authorizeInstall(plan, {
      project: 'project',
      packages: ['acme.todo'],
      permissions: ['read'],
      expires: 200,
      now: () => 100,
    }),
  ).toMatchObject({ project: 'project', packageId: 'acme.todo', planDigest: plan.planDigest });
  expect(() =>
    authorizeInstall(plan, {
      project: 'project',
      packages: ['acme.todo'],
      permissions: [],
      expires: 200,
      now: () => 100,
    }),
  ).toThrow('DENIED');
  expect(() =>
    authorizeInstall(plan, {
      project: 'project',
      packages: ['acme.todo'],
      permissions: ['read'],
      expires: 100,
      now: () => 100,
    }),
  ).toThrow('DENIED');
});

test('release metadata has no executable entrypoint', () => {
  const { catalog } = setup();
  const release: Release = catalog.submit(request());
  expect(release).not.toHaveProperty('command');
  expect(release).not.toHaveProperty('entrypoint');
});

test('marketplace rejects relationally inconsistent signatures and restored records', () => {
  const { catalog } = setup();
  expect(() =>
    catalog.submit({
      ...request(),
      release: {
        ...request().release,
        keyId: 'other-key',
      },
    }),
  ).toThrow('INVALID');
  const tampered: MarketplaceStore = {
    load: () => [
      {
        release: { ...request().release, state: 'published', created: 100 },
        manifest: { ...manifest(), permissions: [] },
      },
    ],
    save: () => {},
  };
  expect(() => setup(tampered)).toThrow('INVALID');
});

test('install approval rejects a plan whose release and manifest no longer match', () => {
  const { catalog } = setup();
  catalog.submit(request());
  catalog.publish('acme.todo', '1.0.0');
  const plan = catalog.resolve('acme.todo', '1.0.0');
  expect(() =>
    authorizeInstall(
      {
        ...plan,
        manifest: { ...plan.manifest, id: 'acme.other' },
      },
      {
        project: 'project',
        packages: ['acme.todo'],
        permissions: ['read'],
        expires: 200,
        now: () => 100,
      },
    ),
  ).toThrow('INVALID');
});

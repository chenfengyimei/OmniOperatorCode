import { expect, test } from 'vitest';
import { createPluginManifest, createPublishRequest } from '@omnioperator/ex-market-sdk';
import { digest } from '@omnioperator/protocols';

const d = (char: string) => char.repeat(64);
const base = {
  id: 'acme.notes',
  version: '1.0.0',
  content: d('a'),
  schemaDigest: d('b'),
};

test('plugin SDK creates an isolated external manifest and detached publish request', () => {
  const manifest = createPluginManifest({
    ...base,
    permissions: ['read'],
    contributions: [{ kind: 'tool', name: 'notes.list', version: '1.0.0' }],
  });
  let signedPayload: unknown;
  const request = createPublishRequest({
    manifest,
    publisher: 'acme',
    keyId: 'release-key',
    artifact: { digest: d('c'), size: 24, mediaType: 'application/zip' },
    summary: 'Notes helpers',
    description: 'A local notes extension.',
    sign: (payload) => {
      signedPayload = payload;
      const result = digest('market.signature.test', payload);
      if (!result.ok) throw Error('digest');
      return { algorithm: 'ed25519-sha256', keyId: 'release-key', value: result.value };
    },
  });
  expect(request.manifest.kind).toBe('external');
  expect(request.manifest.isolation).toBe('isolated');
  expect(request.release.kind).toBe('mcp');
  expect(request.release.manifestDigest).toHaveLength(64);
  expect(signedPayload).toMatchObject({ id: 'acme.notes', publisher: 'acme', requested: ['read'] });
});

test('plugin SDK keeps package authoring free of executable entrypoints', () => {
  const manifest = createPluginManifest(base);
  const request = createPublishRequest({
    manifest,
    publisher: 'acme',
    keyId: 'release-key',
    artifact: { digest: d('c'), size: 0, mediaType: 'application/json' },
    summary: 'Metadata only',
    description: 'No executable entrypoint is carried in this request.',
    sign: () => ({ algorithm: 'ed25519-sha256', keyId: 'release-key', value: d('d') }),
  });
  expect(request).not.toHaveProperty('command');
  expect(request.release).not.toHaveProperty('entrypoint');
});

test('the signer is never invoked for invalid metadata, an unrelated publisher or a trusted manifest', () => {
  let signs = 0;
  const draft = {
    manifest: createPluginManifest(base),
    publisher: 'acme',
    keyId: 'release-key',
    artifact: { digest: d('c'), size: 24, mediaType: 'application/zip' as const },
    summary: 'Notes',
    description: 'A notes extension.',
    sign: () => {
      signs++;
      return { algorithm: 'ed25519-sha256' as const, keyId: 'release-key', value: d('d') };
    },
  };
  for (const change of [
    { summary: '' },
    { publisher: 'other' },
    { manifest: { ...draft.manifest, isolation: 'trusted' as const } },
    { manifest: { ...draft.manifest, kind: 'builtin' as const } },
    { artifact: { ...draft.artifact, size: -1 } },
  ])
    expect(() => createPublishRequest({ ...draft, ...change })).toThrow();
  expect(signs).toBe(0);
});

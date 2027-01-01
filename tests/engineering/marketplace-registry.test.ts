import { expect, test } from 'vitest';
import type { StoredRelease } from '@omnioperator/ex-market-contracts';
import {
  createRegistrySync,
  registrySigningPayload,
  registryVersion,
  type RegistryEntry,
  type RegistryKey,
  type RegistrySnapshot,
} from '@omnioperator/ex-market-core';
import { digest } from '@omnioperator/protocols';

const d = (letter: string) => letter.repeat(64);

function record(id = 'acme.notes', version = '1.0.0'): StoredRelease {
  const manifest = {
    id,
    version,
    kind: 'external' as const,
    content: d('a'),
    dependencies: [],
    contributions: [{ kind: 'tool' as const, name: 'notes.list', version }],
    permissions: ['read'],
    isolation: 'isolated' as const,
    schemaDigest: d('b'),
  };
  const hash = digest('market.manifest.v1', manifest);
  if (!hash.ok) throw Error('manifest digest');
  return {
    manifest,
    release: {
      id,
      version,
      protocol: '1.0.0',
      kind: 'mcp',
      publisher: 'acme',
      keyId: 'registry-key-1',
      signature: { algorithm: 'ed25519-sha256', keyId: 'registry-key-1', value: d('f') },
      manifestDigest: hash.value,
      artifact: { digest: d('c'), size: 6, mediaType: 'application/zip' },
      summary: 'Notes extension',
      description: 'An isolated notes extension.',
      requested: ['read'],
      review: 'security',
      state: 'published',
      created: 10,
    },
  };
}

function key(keyId = 'registry-key-1', state: RegistryKey['state'] = 'active'): RegistryKey {
  return { keyId, algorithm: 'ed25519-sha256', state, ...(state === 'revoked' ? { revokedAt: 20 } : {}) };
}

function entry(value = record()): RegistryEntry {
  return {
    record: value,
    chunks: [
      { index: 0, digest: d('d'), size: 2 },
      { index: 1, digest: d('e'), size: 4 },
    ],
  };
}

function snapshot(generation: number, keys: readonly RegistryKey[] = [key()]): RegistrySnapshot {
  const draft = {
    version: registryVersion,
    generation,
    issued: 10,
    expires: 100,
    keys,
    entries: [entry()],
    payloadDigest: d('0'),
    signature: {
      algorithm: 'ed25519-sha256' as const,
      keyId: keys.at(-1)?.keyId ?? 'registry-key-1',
      value: d('9'),
    },
  };
  const result = digest('market.registry.v1', registrySigningPayload(draft));
  if (!result.ok) throw Error('registry digest');
  return { ...draft, payloadDigest: result.value };
}

function setup() {
  let now = 30;
  const verified: string[] = [];
  const scanned: string[] = [];
  const registry = createRegistrySync({
    now: () => now,
    trust: (trusted) => trusted.keyId.startsWith('registry-key-'),
    verify: ({ payload, signer }) => {
      verified.push(`${signer.keyId}:${payload.generation}`);
      return true;
    },
    artifact: (item) => {
      scanned.push(`${item.record.release.id}@${item.record.release.version}:${item.chunks.length}`);
      return item.chunks.every((chunk) => chunk.digest.length === 64);
    },
  });
  return { registry, verified, scanned, setNow: (value: number) => (now = value) };
}

test('registry applies immutable snapshots, supports detached reads and scans chunks before install', () => {
  const { registry, verified, scanned } = setup();
  const first = snapshot(1);
  expect(registry.sync(first)).toMatchObject({ state: 'applied', generation: 1, entries: 1 });
  expect(verified).toEqual(['registry-key-1:1']);
  expect(registry.list()).toHaveLength(1);
  const copy = registry.get('acme.notes', '1.0.0');
  copy.record.release.summary = 'caller mutation';
  expect(registry.get('acme.notes', '1.0.0').record.release.summary).toBe('Notes extension');
  expect(registry.sync(first)).toMatchObject({ state: 'unchanged', generation: 1 });
  expect(registry.preinstall('acme.notes', '1.0.0', (item) => item.chunks[0]?.size === 2)).toMatchObject({
    packageId: 'acme.notes',
    version: '1.0.0',
    artifactDigest: d('c'),
    scannedAt: 30,
  });
  expect(scanned).toEqual(['acme.notes@1.0.0:2']);
});

test('registry rejects rollback, expiry, stale key sets and revoked signers', () => {
  const { registry, setNow } = setup();
  registry.sync(snapshot(2));
  expect(() => registry.sync(snapshot(1))).toThrow('STALE');
  expect(() => registry.sync(snapshot(2, [key(), key('registry-key-2')]))).toThrow('CONFLICT');
  const revoked = snapshot(3, [key('registry-key-1', 'revoked')]);
  revoked.signature.keyId = 'registry-key-1';
  expect(() => registry.sync(revoked)).toThrow('DENIED');
  setNow(100);
  expect(() => registry.snapshot()).toThrow('EXPIRED');
});

test('registry validates chunk order and total bytes before accepting a snapshot', () => {
  const { registry } = setup();
  const wrongTotal = snapshot(1);
  const wrongTotalChunk = wrongTotal.entries[0]?.chunks[1];
  if (!wrongTotalChunk) throw Error('fixture');
  wrongTotalChunk.size = 5;
  expect(() => registry.sync(wrongTotal)).toThrow('INVALID');
  const wrongOrder = snapshot(1);
  const wrongOrderEntry = wrongOrder.entries[0];
  if (!wrongOrderEntry) throw Error('fixture');
  wrongOrderEntry.chunks = [...wrongOrderEntry.chunks].reverse();
  expect(() => registry.sync(wrongOrder)).toThrow('INVALID');
});

test('registry supports key rotation while preserving revoked-key history', () => {
  const { registry, verified } = setup();
  registry.sync(snapshot(1));
  const rotated = snapshot(2, [key(), key('registry-key-2')]);
  rotated.signature.keyId = 'registry-key-2';
  const rotatedPayload = digest('market.registry.v1', registrySigningPayload(rotated));
  if (!rotatedPayload.ok) throw Error('rotation digest');
  rotated.payloadDigest = rotatedPayload.value;
  expect(registry.sync(rotated)).toMatchObject({ state: 'applied', generation: 2 });
  expect(verified).toEqual(['registry-key-1:1', 'registry-key-2:2']);
  const revoked = snapshot(3, [key('registry-key-1', 'revoked'), key('registry-key-2')]);
  revoked.signature.keyId = 'registry-key-2';
  const revokedPayload = digest('market.registry.v1', registrySigningPayload(revoked));
  if (!revokedPayload.ok) throw Error('revocation digest');
  revoked.payloadDigest = revokedPayload.value;
  expect(registry.sync(revoked)).toMatchObject({ state: 'applied', generation: 3 });
  expect(() => registry.preinstall('acme.notes', '1.0.0', () => true)).toThrow('DENIED');
});

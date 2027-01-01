import type { StoredRelease } from '@omnioperator/ex-market-contracts';
import { validateMarket, type Signature } from '@omnioperator/ex-market-contracts';
import { digest } from '@omnioperator/protocols';
import type * as P from '@omnioperator/protocols';

/**
 * A read-only, versioned Registry snapshot. The Registry does not download or
 * execute an artifact. It only accepts signed metadata and leaves the actual
 * bytes to the injected artifact verifier at install time.
 */
export const registryVersion = 'registry/1.0.0' as const;

export type RegistryKeyState = 'active' | 'revoked';

export interface RegistryKey {
  keyId: P.Id;
  algorithm: 'ed25519-sha256';
  state: RegistryKeyState;
  revokedAt?: P.Time;
}

export interface RegistryChunk {
  index: P.Nat;
  digest: P.Digest;
  size: P.Nat;
}

export interface RegistryEntry {
  record: StoredRelease;
  chunks: readonly RegistryChunk[];
}

export interface RegistrySnapshotPayload {
  version: typeof registryVersion;
  generation: P.Nat;
  issued: P.Time;
  expires: P.Time;
  keys: readonly RegistryKey[];
  entries: readonly RegistryEntry[];
}

export interface RegistrySnapshot extends RegistrySnapshotPayload {
  payloadDigest: P.Digest;
  signature: Signature;
}

export interface RegistryVerifyInput {
  payload: Readonly<RegistrySnapshotPayload>;
  signer: Readonly<RegistryKey>;
  signature: Readonly<Signature>;
}

export interface RegistrySyncOptions {
  now: () => P.Time;
  /** Trust is an installed trust anchor, not data supplied by the snapshot. */
  trust: (key: Readonly<RegistryKey>) => boolean;
  verify: (input: RegistryVerifyInput) => boolean;
  /** Verifies the cached/downloaded chunks before installation. */
  artifact: (entry: Readonly<RegistryEntry>) => boolean;
}

export interface RegistrySyncResult {
  state: 'applied' | 'unchanged';
  generation: P.Nat;
  payloadDigest: P.Digest;
  entries: number;
}

export interface RegistryInstallCheck {
  packageId: P.Id;
  version: P.Version;
  entryDigest: P.Digest;
  artifactDigest: P.Digest;
  scannedAt: P.Time;
}

export interface RegistryListQuery {
  publisher?: P.Id;
  kind?: StoredRelease['release']['kind'];
  state?: StoredRelease['release']['state'];
}

export interface RegistrySyncPort {
  sync(snapshot: RegistrySnapshot): RegistrySyncResult;
  snapshot(): RegistrySnapshot;
  get(packageId: P.Id, version: P.Version): RegistryEntry;
  list(query?: RegistryListQuery): RegistryEntry[];
  /** The only path that can clear a registry entry for installation. */
  preinstall(
    packageId: P.Id,
    version: P.Version,
    scan: (entry: Readonly<RegistryEntry>) => boolean,
  ): RegistryInstallCheck;
}

function fail(code: string): never {
  throw Error(code);
}

function requireThat(value: unknown, code = 'INVALID'): asserts value {
  if (!value) fail(code);
}

function isNat(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
}

function isDigest(value: unknown): value is P.Digest {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) && value.isWellFormed();
}

function isId(value: unknown): value is P.Id {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && value.isWellFormed();
}

// Registry records are untrusted data. Do not inspect accessors while deciding
// whether they are safe to clone or pass to a verifier.
function plain(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return value.isWellFormed();
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
  if (typeof value === 'boolean' || value === null) return true;
  if (typeof value !== 'object' || depth > 18) return false;
  const array = Array.isArray(value);
  const proto = Object.getPrototypeOf(value);
  if (array ? proto !== Array.prototype : proto !== null && proto !== Object.prototype) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length > 65_537 || (array && keys.length !== value.length + 1)) return false;
  for (const key of keys) {
    if (array && key === 'length') continue;
    if (typeof key !== 'string' || (array && !/^(0|[1-9]\d*)$/.test(key))) return false;
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !Object.hasOwn(field, 'value') || !plain(field.value, depth + 1)) return false;
  }
  return true;
}

function clonePlain<T>(value: T): T {
  requireThat(plain(value));
  return structuredClone(value);
}

function exactKeys(value: object, keys: readonly string[]) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  requireThat(actual.length === expected.length && actual.every((key, index) => key === expected[index]));
}

function validateKey(input: unknown): RegistryKey {
  const key = clonePlain(input) as RegistryKey;
  exactKeys(key, ['keyId', 'algorithm', 'state', ...(key.state === 'revoked' ? ['revokedAt'] : [])]);
  requireThat(isId(key.keyId) && key.algorithm === 'ed25519-sha256');
  requireThat(key.state === 'active' || key.state === 'revoked');
  if (key.state === 'revoked') requireThat(isNat(key.revokedAt));
  return key;
}

function validateChunk(input: unknown): RegistryChunk {
  const chunk = clonePlain(input) as RegistryChunk;
  exactKeys(chunk, ['index', 'digest', 'size']);
  requireThat(isNat(chunk.index) && isDigest(chunk.digest) && isNat(chunk.size) && chunk.size > 0);
  return chunk;
}

function entryKey(entry: RegistryEntry) {
  return entry.record.release.id + '@' + entry.record.release.version;
}

function validateEntry(input: unknown): RegistryEntry {
  const entry = clonePlain(input) as RegistryEntry;
  exactKeys(entry, ['record', 'chunks']);
  requireThat(Array.isArray(entry.chunks) && entry.chunks.length <= 65_536);
  const record = validateMarket('StoredRelease', entry.record);
  requireThat(record.manifest.kind === 'external' && record.manifest.isolation === 'isolated');
  const manifestHash = digest('market.manifest.v1', record.manifest);
  requireThat(manifestHash.ok && manifestHash.value === record.release.manifestDigest);
  requireThat(
    record.release.id === record.manifest.id &&
      record.release.version === record.manifest.version &&
      (record.release.id === record.release.publisher ||
        record.release.id.startsWith(record.release.publisher + '.')) &&
      record.release.signature.keyId === record.release.keyId &&
      record.release.requested.length === record.manifest.permissions.length &&
      record.release.requested.every((permission) => record.manifest.permissions.includes(permission)),
  );
  const chunks = entry.chunks.map(validateChunk);
  for (const [index, chunk] of chunks.entries()) requireThat(chunk.index === index, 'INVALID');
  const total = chunks.reduce((sum, chunk) => sum + chunk.size, 0);
  requireThat(Number.isSafeInteger(total) && total === record.release.artifact.size, 'INVALID');
  if (record.release.artifact.size === 0) requireThat(chunks.length === 0, 'INVALID');
  return { record, chunks };
}

export function registrySigningPayload(snapshot: RegistrySnapshot): RegistrySnapshotPayload {
  return {
    version: registryVersion,
    generation: snapshot.generation,
    issued: snapshot.issued,
    expires: snapshot.expires,
    keys: snapshot.keys.map((key) => ({ ...key })),
    entries: snapshot.entries.map((entry) => ({
      record: structuredClone(entry.record),
      chunks: entry.chunks.map((chunk) => ({ ...chunk })),
    })),
  };
}

function validateSnapshot(input: unknown): RegistrySnapshot {
  const snapshot = clonePlain(input) as RegistrySnapshot;
  exactKeys(snapshot, [
    'version',
    'generation',
    'issued',
    'expires',
    'keys',
    'entries',
    'payloadDigest',
    'signature',
  ]);
  requireThat(snapshot.version === registryVersion);
  requireThat(isNat(snapshot.generation) && isNat(snapshot.issued) && isNat(snapshot.expires));
  requireThat(snapshot.issued < snapshot.expires && isDigest(snapshot.payloadDigest));
  requireThat(Array.isArray(snapshot.keys) && snapshot.keys.length > 0 && snapshot.keys.length <= 256);
  requireThat(Array.isArray(snapshot.entries) && snapshot.entries.length <= 65_536);
  const keys = snapshot.keys.map(validateKey);
  const keyIds = new Set(keys.map((key) => key.keyId));
  requireThat(keyIds.size === keys.length, 'CONFLICT');
  const entries = snapshot.entries.map(validateEntry);
  const names = entries.map(entryKey);
  requireThat(new Set(names).size === names.length, 'CONFLICT');
  requireThat(
    names.every((name, index) => {
      const prior = names[index - 1];
      return index === 0 || (prior !== undefined && name > prior);
    }),
    'INVALID',
  );
  const signature = validateMarket('Signature', snapshot.signature);
  requireThat(signature.algorithm === 'ed25519-sha256');
  const checked: RegistrySnapshot = { ...snapshot, keys, entries, signature };
  const payload = registrySigningPayload(checked);
  const expected = digest('market.registry.v1', payload);
  requireThat(expected.ok && expected.value === checked.payloadDigest);
  return checked;
}

function entryDigest(entry: RegistryEntry) {
  const result = digest('market.registry.entry.v1', entry);
  requireThat(result.ok);
  return result.value;
}

function keyMap(keys: readonly RegistryKey[]) {
  return new Map(keys.map((key) => [key.keyId, key]));
}

export function createRegistrySync(options: RegistrySyncOptions): RegistrySyncPort {
  requireThat(typeof options.now === 'function' && typeof options.trust === 'function');
  requireThat(typeof options.verify === 'function' && typeof options.artifact === 'function');
  let current: RegistrySnapshot | undefined;

  function live() {
    requireThat(current, 'NOT_FOUND');
    const now = options.now();
    requireThat(isNat(now));
    requireThat(now < current.expires, 'EXPIRED');
    return current;
  }

  function apply(snapshotInput: RegistrySnapshot): RegistrySyncResult {
    const next = validateSnapshot(snapshotInput);
    const now = options.now();
    requireThat(isNat(now) && next.issued <= now, 'NOT_READY');
    requireThat(now < next.expires, 'EXPIRED');
    const nextKeys = keyMap(next.keys);
    const signer = nextKeys.get(next.signature.keyId);
    requireThat(signer && signer.state === 'active', 'DENIED');
    requireThat(options.trust(signer) === true, 'DENIED');
    const payload = registrySigningPayload(next);
    requireThat(options.verify({ payload, signer, signature: next.signature }) === true, 'DENIED');

    if (current) {
      if (next.generation < current.generation) fail('STALE');
      if (next.generation === current.generation) {
        requireThat(next.payloadDigest === current.payloadDigest, 'CONFLICT');
        return {
          state: 'unchanged',
          generation: current.generation,
          payloadDigest: current.payloadDigest,
          entries: current.entries.length,
        };
      }
      const priorKeys = keyMap(current.keys);
      for (const prior of priorKeys.values()) {
        const replacement = nextKeys.get(prior.keyId);
        requireThat(replacement, 'STALE');
        if (prior.state === 'revoked') requireThat(replacement.state === 'revoked', 'STALE');
      }
      const priorSigner = priorKeys.get(next.signature.keyId);
      if (priorSigner?.state === 'revoked') fail('DENIED');
    }
    current = next;
    return {
      state: 'applied',
      generation: next.generation,
      payloadDigest: next.payloadDigest,
      entries: next.entries.length,
    };
  }

  function get(packageId: P.Id, version: P.Version) {
    const row = live().entries.find(
      (entry) => entry.record.release.id === packageId && entry.record.release.version === version,
    );
    requireThat(row, 'NOT_FOUND');
    return row;
  }

  return Object.freeze<RegistrySyncPort>({
    sync: apply,
    snapshot() {
      return structuredClone(live());
    },
    get(packageId, version) {
      return structuredClone(get(packageId, version));
    },
    list(query = {}) {
      const rows = live().entries.filter(
        (entry) =>
          (!query.publisher || entry.record.release.publisher === query.publisher) &&
          (!query.kind || entry.record.release.kind === query.kind) &&
          (!query.state || entry.record.release.state === query.state),
      );
      return rows.map((entry) => structuredClone(entry));
    },
    preinstall(packageId, version, scan) {
      requireThat(typeof scan === 'function');
      const snapshot = live();
      const entry = get(packageId, version);
      const key = keyMap(snapshot.keys).get(entry.record.release.keyId);
      requireThat(key && key.state === 'active', 'DENIED');
      requireThat(entry.record.release.state === 'published', 'DENIED');
      requireThat(options.artifact(entry) === true, 'STALE');
      requireThat(scan(structuredClone(entry)) === true, 'DENIED');
      const now = options.now();
      requireThat(isNat(now) && now < snapshot.expires, 'EXPIRED');
      return {
        packageId,
        version,
        entryDigest: entryDigest(entry),
        artifactDigest: entry.record.release.artifact.digest,
        scannedAt: now,
      };
    },
  });
}

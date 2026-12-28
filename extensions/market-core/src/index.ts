import { validate, type Manifest } from '@omnioperator/ex-contracts';
import { digest } from '@omnioperator/protocols';
import {
  marketVersion,
  signingPayload,
  validateMarket,
  type CatalogPage,
  type CatalogQuery,
  type InstallPlan,
  type MarketplaceOptions,
  type MarketplacePort,
  type PackageKind,
  type PublishRequest,
  type Release,
  type ReleaseMetadata,
  type StoredRelease,
} from '@omnioperator/ex-market-contracts';
import type * as P from '@omnioperator/protocols';

const id = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const version =
  /^(?:0|[1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5])(?:\.(?:0|[1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5])){2}$/;
const text = (value: string, max: number) => value.length > 0 && value.length <= max && value.isWellFormed();
const allowedKinds = new Set<PackageKind>(['skill', 'mcp', 'bundle', 'adapter']);
const terminal = new Set<Release['state']>(['yanked', 'revoked']);
const maxDefaultArtifactBytes = 64 * 1024 * 1024;

type Entry = { release: Release; manifest: Manifest };

function requireThat(condition: unknown, code: P.Code = 'INVALID'): asserts condition {
  if (!condition) throw Error(code);
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value as Record<string, unknown>)) freeze(item);
  }
  return value;
}

function key(id: string, version: string) {
  return id + '@' + version;
}

function sameIds(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((item) => right.includes(item));
}

function validateBinding(release: ReleaseMetadata, manifest: Manifest) {
  requireThat(release.id === manifest.id && release.version === manifest.version);
  requireThat(release.id === release.publisher || release.id.startsWith(release.publisher + '.'));
  requireThat(release.signature.keyId === release.keyId);
  requireThat(manifest.kind === 'external' && manifest.isolation === 'isolated');
  const manifestHash = digest('market.manifest.v1', manifest);
  requireThat(manifestHash.ok && release.manifestDigest === manifestHash.value);
  requireThat(sameIds(release.requested, manifest.permissions));
}

function planDigest(release: Release, manifest: Manifest) {
  const result = digest('market.install.v1', {
    id: release.id,
    version: release.version,
    manifestDigest: release.manifestDigest,
    artifact: release.artifact,
    requested: release.requested,
    isolation: manifest.isolation,
  });
  requireThat(result.ok);
  return result.value;
}

function verifyArtifact(
  options: MarketplaceOptions,
  release: ReleaseMetadata,
  manifest: Manifest,
  maxBytes: number,
) {
  requireThat(release.artifact.size <= maxBytes, 'LIMIT');
  const payload = signingPayload(release);
  const artifact = clone(release.artifact);
  requireThat(options.artifact(freeze(artifact)), 'STALE');
  requireThat(
    options.verify(
      freeze({
        release: clone(release),
        manifest: clone(manifest),
        payload: clone(payload),
        signature: clone(release.signature),
      }),
    ),
    'DENIED',
  );
}

function validateRequest(request: PublishRequest, options: MarketplaceOptions, maxBytes: number) {
  const input = validateMarket('PublishRequest', request);
  const manifest = validate('ex01', input.manifest);
  const release = input.release;
  requireThat(id.test(release.id) && id.test(release.publisher) && id.test(release.keyId));
  requireThat(version.test(release.version));
  requireThat(release.id === release.publisher || release.id.startsWith(release.publisher + '.'));
  requireThat(allowedKinds.has(release.kind));
  requireThat(text(release.summary, 160) && text(release.description, 8192));
  requireThat(release.protocol === marketVersion);
  validateBinding(release, manifest);
  requireThat(release.artifact.size <= maxBytes);
  verifyArtifact(options, release, manifest, maxBytes);
  return { release, manifest };
}

function immutableDigest(entry: Entry) {
  const result = digest('market.entry.v1', { release: entry.release, manifest: entry.manifest });
  requireThat(result.ok);
  return result.value;
}

function sortedSnapshot(records: Map<string, Entry>): StoredRelease[] {
  return [...records.values()]
    .sort((a, b) => key(a.release.id, a.release.version).localeCompare(key(b.release.id, b.release.version)))
    .map((entry) => ({ release: clone(entry.release), manifest: clone(entry.manifest) }));
}

/**
 * A local catalog is the stable seam for a future hosted registry. It stores
 * immutable, signed metadata and never executes uploaded bytes.
 */
export function createMarketplace(options: MarketplaceOptions): MarketplacePort {
  requireThat(typeof options.now === 'function' && typeof options.artifact === 'function');
  requireThat(typeof options.verify === 'function' && typeof options.review === 'function');
  const maxBytes = options.maxArtifactBytes ?? maxDefaultArtifactBytes;
  requireThat(Number.isSafeInteger(maxBytes) && maxBytes > 0);
  let records = new Map<string, Entry>();

  const persist = (next: Map<string, Entry>) => {
    if (options.store) options.store.save(sortedSnapshot(next));
    records = next;
  };

  const load = options.store?.load() ?? [];
  for (const raw of load) {
    const stored = validateMarket('StoredRelease', raw);
    const manifest = validate('ex01', stored.manifest);
    validateBinding(stored.release, manifest);
    requireThat(stored.release.protocol === marketVersion && allowedKinds.has(stored.release.kind));
    const item: Entry = { release: clone(stored.release), manifest };
    const k = key(item.release.id, item.release.version);
    requireThat(!records.has(k), 'CONFLICT');
    records.set(k, item);
  }

  function get(packageId: P.Id, packageVersion: P.Version) {
    const item = records.get(key(packageId, packageVersion));
    requireThat(item, 'NOT_FOUND');
    return item;
  }

  function submit(request: PublishRequest): Release {
    const { release: input, manifest } = validateRequest(request, options, maxBytes);
    const k = key(input.id, input.version);
    const old = records.get(k);
    if (old) {
      const candidate: Entry = {
        release: { ...clone(input), state: old.release.state, created: old.release.created },
        manifest,
      };
      requireThat(immutableDigest(old) === immutableDigest(candidate), 'CONFLICT');
      return clone(old.release);
    }
    const release: Release = { ...clone(input), state: 'submitted', created: options.now() };
    requireThat(Number.isSafeInteger(release.created) && release.created >= 0);
    const next = new Map(records);
    next.set(k, { release, manifest: clone(manifest) });
    persist(next);
    return clone(release);
  }

  function publish(packageId: P.Id, packageVersion: P.Version): Release {
    const item = get(packageId, packageVersion);
    requireThat(item.release.state === 'submitted', 'CONFLICT');
    verifyArtifact(options, item.release, item.manifest, maxBytes);
    requireThat(options.review(freeze(clone(item.release)), freeze(clone(item.manifest))), 'DENIED');
    const next = new Map(records);
    next.set(key(packageId, packageVersion), { ...item, release: { ...item.release, state: 'published' } });
    persist(next);
    return clone(next.get(key(packageId, packageVersion))?.release as Release);
  }

  function terminalize(packageId: P.Id, packageVersion: P.Version, state: 'yanked' | 'revoked') {
    const item = get(packageId, packageVersion);
    if (state === 'revoked')
      requireThat(['submitted', 'published', 'yanked', 'revoked'].includes(item.release.state), 'CONFLICT');
    else requireThat(item.release.state === 'published' || item.release.state === 'yanked', 'CONFLICT');
    const next = new Map(records);
    next.set(key(packageId, packageVersion), { ...item, release: { ...item.release, state } });
    persist(next);
    return clone(next.get(key(packageId, packageVersion))?.release as Release);
  }

  function search(query: CatalogQuery): CatalogPage {
    const input = validateMarket('CatalogQuery', query);
    const state = input.state ?? 'published';
    const textQuery = input.text?.toLowerCase();
    const rows = [...records.values()]
      .map((item) => item.release)
      .filter((release) => release.state === state)
      .filter((release) => !input.publisher || release.publisher === input.publisher)
      .filter((release) => !input.kind || release.kind === input.kind)
      .filter((release) => {
        if (!textQuery) return true;
        const haystack = `${release.id} ${release.summary} ${release.description}`.toLowerCase();
        return haystack.includes(textQuery);
      })
      .sort((a, b) => key(a.id, a.version).localeCompare(key(b.id, b.version)));
    const start = input.after
      ? rows.findIndex((release) => key(release.id, release.version) === input.after) + 1
      : 0;
    requireThat(start > 0 || !input.after, 'NOT_FOUND');
    const page = rows.slice(start, start + input.limit);
    const last = page.at(-1);
    return {
      items: page.map(clone),
      next: start + page.length < rows.length && last ? key(last.id, last.version) : null,
    };
  }

  return Object.freeze<MarketplacePort>({
    submit,
    publish,
    yank: (packageId, packageVersion) => terminalize(packageId, packageVersion, 'yanked'),
    revoke: (packageId, packageVersion) => terminalize(packageId, packageVersion, 'revoked'),
    resolve(packageId, packageVersion): InstallPlan {
      const item = get(packageId, packageVersion);
      requireThat(item.release.state === 'published', 'DENIED');
      verifyArtifact(options, item.release, item.manifest, maxBytes);
      const release = clone(item.release);
      const manifest = clone(item.manifest);
      const plan: InstallPlan = {
        release,
        manifest,
        isolation: 'isolated',
        requiresApproval: release.requested.length > 0 || release.kind === 'adapter',
        planDigest: planDigest(release, manifest),
      };
      return validateMarket('InstallPlan', plan);
    },
    search,
    snapshot: () => sortedSnapshot(records),
  });
}

export interface InstallPolicy {
  project: P.Id;
  packages: readonly P.Id[];
  permissions: readonly P.Id[];
  expires: P.Time;
  now: () => P.Time;
}

export interface InstallApproval {
  project: P.Id;
  packageId: P.Id;
  version: P.Version;
  planDigest: P.Digest;
  permissions: P.Id[];
  expires: P.Time;
}

/**
 * Converts a resolved catalog plan into a host approval. It never activates code.
 * The existing extension host remains responsible for registration and lifecycle.
 */
export function authorizeInstall(plan: InstallPlan, policy: InstallPolicy): InstallApproval {
  const checkedPlan = validateMarket('InstallPlan', plan);
  const checkedManifest = validate('ex01', checkedPlan.manifest);
  requireThat(id.test(policy.project) && Number.isSafeInteger(policy.expires) && policy.expires >= 0);
  requireThat(typeof policy.now === 'function' && policy.now() < policy.expires, 'DENIED');
  requireThat(checkedPlan.isolation === 'isolated');
  requireThat(checkedPlan.release.state === 'published', 'DENIED');
  validateBinding(checkedPlan.release, checkedManifest);
  requireThat(policy.packages.includes(checkedPlan.release.id), 'DENIED');
  requireThat(
    checkedManifest.permissions.every((permission) => policy.permissions.includes(permission)),
    'DENIED',
  );
  const expected = planDigest(checkedPlan.release, checkedManifest);
  requireThat(expected === checkedPlan.planDigest, 'STALE');
  return {
    project: policy.project,
    packageId: checkedPlan.release.id,
    version: checkedPlan.release.version,
    planDigest: checkedPlan.planDigest,
    permissions: [...checkedManifest.permissions],
    expires: policy.expires,
  };
}

export function artifactMatches(release: Release, manifest: Manifest) {
  const hash = digest('market.manifest.v1', manifest);
  return (
    hash.ok &&
    release.id === manifest.id &&
    release.version === manifest.version &&
    release.manifestDigest === hash.value
  );
}

export function isTerminal(state: Release['state']) {
  return terminal.has(state);
}

export { signingPayload } from '@omnioperator/ex-market-contracts';
export type { SignedReleasePayload } from '@omnioperator/ex-market-contracts';

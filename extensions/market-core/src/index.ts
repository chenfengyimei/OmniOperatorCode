import { validate, type Manifest } from '@omnioperator/ex-contracts';
import { digest } from '@omnioperator/protocols';
import {
  signingPayload,
  validateMarket,
  type CatalogPage,
  type CatalogQuery,
  type InstallPlan,
  type MarketplaceOptions,
  type MarketplacePort,
  type PublishRequest,
  type Release,
  type ReleaseMetadata,
  type StoredRelease,
} from '@omnioperator/ex-market-contracts';
import type * as P from '@omnioperator/protocols';

const terminal = new Set<Release['state']>(['yanked', 'revoked']);
const maxDefaultArtifactBytes = 64 * 1024 * 1024;

type Entry = StoredRelease;

// The serializable V1 plan is a preview. Only the originating catalog can
// establish that its release and artifact are still current.
const issued = new WeakMap<InstallPlan, (plan: InstallPlan, checkPolicy: () => void) => void>();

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
  requireThat(options.artifact(freeze(artifact)) === true, 'STALE');
  requireThat(
    options.verify(
      freeze({
        release: clone(release),
        manifest: clone(manifest),
        payload: clone(payload),
        signature: clone(release.signature),
      }),
    ) === true,
    'DENIED',
  );
}

function validateRequest(request: PublishRequest, options: MarketplaceOptions, maxBytes: number) {
  const input = validateMarket('PublishRequest', request);
  validateBinding(input.release, input.manifest);
  verifyArtifact(options, input.release, input.manifest, maxBytes);
  return input;
}

// Manifest content has already been checked against manifestDigest. Compare
// prose separately so a valid multilingual description does not have to fit
// in a single P01 digest string.
function sameRelease(left: Release, right: Release) {
  const fingerprint = (release: Release) => {
    const result = digest('market.entry.v1', { ...release, description: '' });
    requireThat(result.ok);
    return result.value;
  };
  return left.description === right.description && fingerprint(left) === fingerprint(right);
}

function restore(rows: readonly StoredRelease[]) {
  requireThat(Array.isArray(rows));
  const records = new Map<string, Entry>();
  for (const raw of rows) {
    const item = validateMarket('StoredRelease', raw);
    validateBinding(item.release, item.manifest);
    const k = key(item.release.id, item.release.version);
    requireThat(!records.has(k), 'CONFLICT');
    records.set(k, item);
  }
  return records;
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
  const store = options.store;
  let records = store ? restore(store.load()) : new Map<string, Entry>();
  let accessing = false;

  // The synchronous V1 store owns atomic replacement. A second catalog or
  // a failed save may have changed the durable snapshot since our last read.
  function syncSnapshot(next?: Map<string, Entry>) {
    if (store) {
      requireThat(!accessing, 'CONFLICT');
      accessing = true;
      try {
        const saved = restore(store.load());
        requireThat(records.size === saved.size, 'STALE');
        for (const [k, row] of records) {
          const other = saved.get(k);
          requireThat(other && sameRelease(row.release, other.release), 'STALE');
        }
        if (next) {
          const result: unknown = store.save(sortedSnapshot(next));
          requireThat(!(result && typeof result === 'object' && 'then' in result), 'UNKNOWN');
        }
      } finally {
        accessing = false;
      }
    }
    if (next) records = next;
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
      syncSnapshot();
      requireThat(
        sameRelease(old.release, { ...input, state: old.release.state, created: old.release.created }),
        'CONFLICT',
      );
      return clone(old.release);
    }
    const release: Release = { ...clone(input), state: 'submitted', created: options.now() };
    requireThat(Number.isSafeInteger(release.created) && release.created >= 0);
    requireThat(!records.has(k), 'CONFLICT');
    const next = new Map(records);
    next.set(k, { release, manifest: clone(manifest) });
    syncSnapshot(next);
    return clone(release);
  }

  function publish(packageId: P.Id, packageVersion: P.Version): Release {
    const item = get(packageId, packageVersion);
    requireThat(item.release.state === 'submitted', 'CONFLICT');
    verifyArtifact(options, item.release, item.manifest, maxBytes);
    requireThat(get(packageId, packageVersion) === item, 'CONFLICT');
    requireThat(options.review(freeze(clone(item.release)), freeze(clone(item.manifest))) === true, 'DENIED');
    requireThat(get(packageId, packageVersion) === item, 'CONFLICT');
    const next = new Map(records);
    next.set(key(packageId, packageVersion), { ...item, release: { ...item.release, state: 'published' } });
    syncSnapshot(next);
    return clone(next.get(key(packageId, packageVersion))?.release as Release);
  }

  function terminalize(packageId: P.Id, packageVersion: P.Version, state: 'yanked' | 'revoked') {
    const item = get(packageId, packageVersion);
    if (item.release.state === state) {
      syncSnapshot();
      return clone(item.release);
    }
    if (state === 'revoked')
      requireThat(['submitted', 'published', 'yanked'].includes(item.release.state), 'CONFLICT');
    else requireThat(item.release.state === 'published', 'CONFLICT');
    const next = new Map(records);
    next.set(key(packageId, packageVersion), { ...item, release: { ...item.release, state } });
    syncSnapshot(next);
    return clone(next.get(key(packageId, packageVersion))?.release as Release);
  }

  function search(query: CatalogQuery): CatalogPage {
    const input = validateMarket('CatalogQuery', query);
    syncSnapshot();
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
      const check = (checkPolicy?: () => void) => {
        requireThat(get(packageId, packageVersion) === item, 'DENIED');
        verifyArtifact(options, item.release, item.manifest, maxBytes);
        checkPolicy?.();
        requireThat(get(packageId, packageVersion) === item, 'DENIED');
        syncSnapshot();
      };
      check();
      const release = clone(item.release);
      const manifest = clone(item.manifest);
      const plan: InstallPlan = {
        release,
        manifest,
        isolation: 'isolated',
        requiresApproval: release.requested.length > 0 || release.kind === 'adapter',
        planDigest: planDigest(release, manifest),
      };
      const preview = validateMarket('InstallPlan', plan);
      issued.set(preview, (candidate, checkPolicy) => {
        requireThat(
          candidate.requiresApproval === plan.requiresApproval &&
            sameRelease(candidate.release, item.release),
          'STALE',
        );
        check(checkPolicy);
      });
      return preview;
    },
    search,
    snapshot() {
      syncSnapshot();
      return sortedSnapshot(records);
    },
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
  const checkedManifest = checkedPlan.manifest;
  const { project, expires } = policy;
  requireThat(checkedPlan.release.state === 'published', 'DENIED');
  validateBinding(checkedPlan.release, checkedManifest);
  requireThat(planDigest(checkedPlan.release, checkedManifest) === checkedPlan.planDigest, 'STALE');
  const recheck = issued.get(plan);
  requireThat(recheck, 'STALE');
  const checkPolicy = () => {
    requireThat(typeof policy.now === 'function', 'DENIED');
    const now = policy.now();
    const { packages, permissions } = policy;
    requireThat(policy.project === project && policy.expires === expires, 'STALE');
    const allowed = validate('ex08', { project, packages, permissions, expires, revision: 1 });
    requireThat(Number.isSafeInteger(now) && now >= 0 && now < allowed.expires, 'DENIED');
    requireThat(allowed.packages.includes(checkedPlan.release.id), 'DENIED');
    requireThat(
      checkedManifest.permissions.every((permission) => allowed.permissions.includes(permission)),
      'DENIED',
    );
  };
  checkPolicy();
  recheck(checkedPlan, checkPolicy);
  return {
    project,
    packageId: checkedPlan.release.id,
    version: checkedPlan.release.version,
    planDigest: checkedPlan.planDigest,
    permissions: [...checkedManifest.permissions],
    expires,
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
export * from './registry.js';

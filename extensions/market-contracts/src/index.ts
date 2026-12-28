import { validate as validateExtension, type Manifest } from '@omnioperator/ex-contracts';
import type * as P from '@omnioperator/protocols';
import { validateMarketInput } from './schema.js';

/** The catalog protocol is separate from the runtime extension protocol. */
export const marketVersion = '1.0.0' as const;

export type PackageKind = 'skill' | 'mcp' | 'bundle' | 'adapter';
export type ReleaseState = 'submitted' | 'published' | 'yanked' | 'revoked';
export type ReviewLevel = 'automatic' | 'maintainer' | 'security';

export interface Artifact {
  digest: P.Digest;
  size: P.Nat;
  mediaType: 'application/zip' | 'application/json' | 'text/markdown';
}

/** A detached signature. The host supplies the actual verifier and key store. */
export interface Signature {
  algorithm: 'ed25519-sha256';
  keyId: P.Id;
  value: P.Digest;
}

/** The exact immutable fields covered by a publisher signature. */
export interface SignedReleasePayload {
  id: P.Id;
  version: P.Version;
  protocol: typeof marketVersion;
  kind: PackageKind;
  publisher: P.Id;
  manifestDigest: P.Digest;
  artifact: Artifact;
  requested: P.Id[];
}

/** Metadata is immutable for one id/version pair. Bytes never travel through this port. */
export interface ReleaseMetadata extends SignedReleasePayload {
  keyId: P.Id;
  signature: Signature;
  summary: string;
  description: string;
  review: ReviewLevel;
}

export interface Release extends ReleaseMetadata {
  state: ReleaseState;
  created: P.Time;
}

export interface PublishRequest {
  release: ReleaseMetadata;
  manifest: Manifest;
}

export interface StoredRelease {
  release: Release;
  manifest: Manifest;
}

export interface CatalogQuery {
  text?: string;
  publisher?: P.Id;
  kind?: PackageKind;
  state?: ReleaseState;
  limit: P.Pos;
  after?: string;
}

export interface CatalogPage {
  items: Release[];
  next: string | null;
}

export interface InstallPlan {
  release: Release;
  manifest: Manifest;
  isolation: 'isolated';
  requiresApproval: boolean;
  planDigest: P.Digest;
}

/** A storage seam. Implementations own durable transactions and recovery. */
export interface MarketplaceStore {
  load(): readonly StoredRelease[];
  save(records: readonly StoredRelease[]): void;
}

export interface VerificationInput {
  release: Readonly<ReleaseMetadata>;
  manifest: Readonly<Manifest>;
  payload: Readonly<SignedReleasePayload>;
  signature: Readonly<Signature>;
}

export interface MarketplaceOptions {
  now: () => P.Time;
  artifact: (artifact: Readonly<Artifact>) => boolean;
  verify: (input: VerificationInput) => boolean;
  review: (release: Readonly<Release>, manifest: Readonly<Manifest>) => boolean;
  store?: MarketplaceStore;
  maxArtifactBytes?: P.Nat;
}

export interface MarketplacePort {
  submit(request: PublishRequest): Release;
  publish(id: P.Id, version: P.Version): Release;
  yank(id: P.Id, version: P.Version): Release;
  revoke(id: P.Id, version: P.Version): Release;
  resolve(id: P.Id, version: P.Version): InstallPlan;
  search(query: CatalogQuery): CatalogPage;
  snapshot(): StoredRelease[];
}

export type MarketRecordName =
  | 'Artifact'
  | 'Signature'
  | 'ReleaseMetadata'
  | 'Release'
  | 'PublishRequest'
  | 'StoredRelease'
  | 'CatalogQuery'
  | 'InstallPlan';

export interface MarketRecordMap {
  Artifact: Artifact;
  Signature: Signature;
  ReleaseMetadata: ReleaseMetadata;
  Release: Release;
  PublishRequest: PublishRequest;
  StoredRelease: StoredRelease;
  CatalogQuery: CatalogQuery;
  InstallPlan: InstallPlan;
}

/** Runtime validation for every public market record. It returns a detached copy. */
export function validateMarket<K extends MarketRecordName>(name: K, input: unknown): MarketRecordMap[K] {
  const output = validateMarketInput(name, input) as MarketRecordMap[K];
  if (name === 'PublishRequest' || name === 'StoredRelease' || name === 'InstallPlan') {
    validateExtension('ex01', (output as PublishRequest | StoredRelease | InstallPlan).manifest);
  }
  return output;
}

/** The signature payload is intentionally explicit so future registries can verify it byte-for-byte. */
export function signingPayload(release: ReleaseMetadata): SignedReleasePayload {
  return {
    id: release.id,
    version: release.version,
    protocol: release.protocol,
    kind: release.kind,
    publisher: release.publisher,
    manifestDigest: release.manifestDigest,
    artifact: structuredClone(release.artifact),
    requested: [...release.requested],
  };
}

export { marketSchema } from './schema.js';

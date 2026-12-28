import { validate, type Manifest } from '@omnioperator/ex-contracts';
import {
  marketVersion,
  signingPayload,
  validateMarket,
  type Artifact,
  type PackageKind,
  type PublishRequest,
  type ReleaseMetadata,
  type ReviewLevel,
  type Signature,
} from '@omnioperator/ex-market-contracts';
import { digest } from '@omnioperator/protocols';
import type * as P from '@omnioperator/protocols';

export interface ManifestDraft {
  id: P.Id;
  version: P.Version;
  content: P.Digest;
  schemaDigest: P.Digest;
  dependencies?: Manifest['dependencies'];
  contributions?: Manifest['contributions'];
  permissions?: P.Id[];
}

/** Creates the only manifest shape accepted by the external catalog. */
export function createPluginManifest(input: ManifestDraft): Manifest {
  const manifest: Manifest = {
    id: input.id,
    version: input.version,
    kind: 'external',
    content: input.content,
    dependencies: structuredClone(input.dependencies ?? []),
    contributions: structuredClone(input.contributions ?? []),
    permissions: [...(input.permissions ?? [])],
    isolation: 'isolated',
    schemaDigest: input.schemaDigest,
  };
  return validate('ex01', manifest);
}

export interface PublishDraft {
  manifest: Manifest;
  publisher: P.Id;
  keyId: P.Id;
  artifact: Artifact;
  summary: string;
  description: string;
  review?: ReviewLevel;
  kind?: PackageKind;
  sign: (payload: Readonly<ReturnType<typeof signingPayload>>) => Signature;
}

/**
 * Builds a detached publish request for Super or a local plugin authoring tool.
 * Signing remains an injected capability so this package never owns private keys.
 */
export function createPublishRequest(input: PublishDraft): PublishRequest {
  const manifest = validate('ex01', input.manifest);
  const manifestHash = digest('market.manifest.v1', manifest);
  if (!manifestHash.ok) throw Error('INVALID');
  const unsigned: ReleaseMetadata = {
    id: manifest.id,
    version: manifest.version,
    protocol: marketVersion,
    kind: input.kind ?? inferPackageKind(manifest),
    publisher: input.publisher,
    keyId: input.keyId,
    signature: {
      algorithm: 'ed25519-sha256',
      keyId: input.keyId,
      value: '0'.repeat(64),
    },
    manifestDigest: manifestHash.value,
    artifact: validateMarket('Artifact', input.artifact),
    summary: input.summary,
    description: input.description,
    requested: [...manifest.permissions],
    review: input.review ?? 'maintainer',
  };
  const checked = validateMarket('PublishRequest', { release: unsigned, manifest });
  const owner = checked.release.publisher;
  if (
    manifest.kind !== 'external' ||
    manifest.isolation !== 'isolated' ||
    (manifest.id !== owner && !manifest.id.startsWith(owner + '.'))
  )
    throw Error('DENIED');
  const signature = validateMarket('Signature', input.sign(signingPayload(checked.release)));
  if (signature.keyId !== unsigned.keyId) throw Error('DENIED');
  const request: PublishRequest = { release: { ...unsigned, signature }, manifest };
  return validateMarket('PublishRequest', request);
}

function inferPackageKind(manifest: Manifest): PackageKind {
  if (manifest.contributions.some((item) => item.kind === 'skill')) return 'skill';
  if (manifest.contributions.some((item) => item.kind === 'tool')) return 'mcp';
  return 'bundle';
}

import { canonicalize, digest, fail, ok, validate, type Digest, type Result } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';

export interface DependencySnapshot {
  readonly format: 'sb-dependencies.v1';
  readonly platform: string;
  readonly trustId: string;
  readonly imageDigest: Digest;
  readonly lockDigest: Digest;
  readonly manifestDigest: Digest;
  readonly toolchain: readonly {
    readonly name: string;
    readonly version: string;
    readonly integrity: Digest;
    readonly scope: 'runtime' | 'build' | 'service';
  }[];
}

export interface ServiceSpec {
  readonly id: string;
  readonly readinessMs: number;
  readonly shutdownMs: number;
  readonly expected: Digest;
}

export interface WorkloadProfile {
  readonly format: 'sb-workload.v1';
  readonly kind: 'check' | 'build' | 'service';
  readonly budget: S.Budget;
  readonly features: readonly S.Feature[];
  readonly dependencies?: DependencySnapshot;
  readonly cacheBytes?: number;
  readonly services: readonly ServiceSpec[];
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}
const exact = (v: unknown, fields: string[]) =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((key) => fields.includes(key));
const hash = (v: unknown) => validate('Digest', v).ok;
const id = (v: unknown) => validate('Id', v).ok;
const positive = (v: unknown) => validate('Pos', v).ok;

export function validateDependencySnapshot(raw: unknown): Result<DependencySnapshot> {
  const bytes = canonicalize(raw);
  if (!bytes.ok) return bytes;
  const v: DependencySnapshot = JSON.parse(new TextDecoder().decode(bytes.value));
  if (
    !exact(v, [
      'format',
      'platform',
      'trustId',
      'lockDigest',
      'imageDigest',
      'manifestDigest',
      'toolchain',
    ]) ||
    v.format !== 'sb-dependencies.v1' ||
    !id(v.platform) ||
    !id(v.trustId) ||
    !hash(v.lockDigest) ||
    !hash(v.imageDigest) ||
    !hash(v.manifestDigest) ||
    !Array.isArray(v.toolchain) ||
    !v.toolchain.length
  )
    return fail('INVALID');
  let last = '';
  for (const item of v.toolchain) {
    if (
      !exact(item, ['name', 'version', 'integrity', 'scope']) ||
      !id(item.name) ||
      item.name <= last ||
      typeof item.version !== 'string' ||
      !/^[A-Za-z0-9._+-]{1,128}$/.test(item.version) ||
      !hash(item.integrity) ||
      !['runtime', 'build', 'service'].includes(item.scope)
    )
      return fail('INVALID');
    last = item.name;
  }
  return ok(freeze(v));
}

export function dependencySnapshotDigest(raw: unknown): Result<Digest> {
  const v = validateDependencySnapshot(raw);
  return v.ok ? digest('sb.dependencies.v1', v.value) : v;
}

export function validateWorkloadProfile(raw: unknown): Result<WorkloadProfile> {
  const bytes = canonicalize(raw);
  if (!bytes.ok) return bytes;
  const v: WorkloadProfile = JSON.parse(new TextDecoder().decode(bytes.value));
  if (
    !exact(v, ['format', 'kind', 'budget', 'features', 'dependencies', 'services', 'cacheBytes']) ||
    v.format !== 'sb-workload.v1' ||
    !['check', 'build', 'service'].includes(v.kind) ||
    !Array.isArray(v.services) ||
    (v.kind === 'service' && !v.services.length) ||
    (v.kind !== 'service' && v.services.length > 0) ||
    v.services.length > 16 ||
    !S.validate('sb02', { features: v.features }).ok
  )
    return fail('INVALID');
  const budget = S.validate('sb07', v.budget);
  if (!budget.ok) return budget;
  if (budget.value.concurrent !== 1) return fail('ISOLATION');
  if (v.dependencies !== undefined && !validateDependencySnapshot(v.dependencies).ok) return fail('INVALID');
  if (
    v.cacheBytes !== undefined &&
    (!positive(v.cacheBytes) || v.cacheBytes > 256 * 1024 * 1024 || !v.dependencies || v.kind === 'check')
  )
    return fail('INVALID');
  const ids = new Set<string>();
  let ready = 0,
    stop = 0;
  for (const service of v.services) {
    if (
      !exact(service, ['id', 'readinessMs', 'shutdownMs', 'expected']) ||
      !id(service.id) ||
      ids.has(service.id) ||
      !positive(service.readinessMs) ||
      !positive(service.shutdownMs) ||
      !hash(service.expected)
    )
      return fail('INVALID');
    ids.add(service.id);
    ready += service.readinessMs;
    stop = Math.max(stop, service.shutdownMs);
  }
  if (ready + stop >= v.budget.wallMs) return fail('LIMIT');
  return ok(freeze({ ...v, features: [...v.features].sort() }));
}

export function workloadDigest(raw: unknown): Result<Digest> {
  const profile = validateWorkloadProfile(raw);
  return profile.ok ? digest('sb.workload.v1', profile.value) : profile;
}

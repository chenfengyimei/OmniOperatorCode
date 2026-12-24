import type { ExecutionPlan, Descriptor } from '@omnioperator/execution';
import type * as P from '@omnioperator/protocols';

export type CoordinationInput = {
  readonly key: P.Digest;
  readonly operationId: P.Id;
  readonly bootId: P.Id;
  readonly fence: P.Pos;
  readonly until?: P.Time;
};
export type CoordinationPort = {
  readonly durable: boolean;
  key(space: string, target: string): P.Digest | undefined;
  claim(input: CoordinationInput & { readonly until: P.Time }): P.Result<void>;
  release(input: CoordinationInput): P.Result<void>;
  inspect(input: CoordinationInput): P.Result<'held' | 'missing' | 'other'>;
  current(): P.Result<(CoordinationInput & { readonly until: P.Time }) | undefined>;
  next(): P.Result<P.Pos>;
  watch?(listener: () => void): () => void;
};

// Only the trusted sub-entry knows the fresh options object. Never select a profile from its fields.
type Profile = {
  renewed?: (lease: import('@omnioperator/protocols').Lease) => void;
  plan: ExecutionPlan;
  ready(descriptor: Descriptor): void;
  coordination?: CoordinationPort;
};
const profiles = new WeakMap<object, Profile>();
const coordinationProfiles = new WeakMap<object, CoordinationPort>();
export function select(options: object, profile: Profile) {
  profiles.set(options, profile);
}
export function claim(options: object): Profile | undefined {
  const selected = profiles.get(options);
  profiles.delete(options);
  return selected;
}
export function selectCoordination(options: object, port: CoordinationPort) {
  coordinationProfiles.set(options, port);
}
export function claimCoordination(options: object): CoordinationPort | undefined {
  const selected = coordinationProfiles.get(options);
  coordinationProfiles.delete(options);
  return selected;
}

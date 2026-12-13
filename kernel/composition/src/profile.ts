import type { ExecutionPlan, Descriptor } from '@omnioperator/execution';

// Only the trusted sub-entry knows the fresh options object. Never select a profile from its fields.
type Profile = {
  renewed?: (lease: import('@omnioperator/protocols').Lease) => void;
  plan: ExecutionPlan;
  ready(descriptor: Descriptor): void;
};
const profiles = new WeakMap<object, Profile>();
export function select(options: object, profile: Profile) {
  profiles.set(options, profile);
}
export function claim(options: object): Profile | undefined {
  const selected = profiles.get(options);
  profiles.delete(options);
  return selected;
}

import type { Digest, Id, Reply, Result, Signal } from '@omnioperator/protocols';
import type { Attempt, Evidence, Feature, Observation, Policy } from './generated.js';

// Structural type checks alone are insufficient. Each issuer checks identity and liveness.
declare const opaque: unique symbol;
export type Handle = { readonly [opaque]: 'environment' };
export type Prepared = { readonly [opaque]: 'policy'; readonly digest: Digest };

export interface Report {
  readonly evidence: Evidence;
  // Only bounded, non-secret summaries leave the trusted host.
  readonly exitCode?: number;
}
export interface ExecutionControl {
  describeCapabilities(): readonly Feature[];
  health(): Reply<'ready' | 'degraded' | 'closed'>;
  probe(bootId: Id): Reply<Observation>;
  execute(environment: Handle, signal: Signal): Reply<Report>;
  cancel(environment: Handle): Reply<void>;
  destroy(environment: Handle): Reply<Evidence>;
  inspect(attempt: Attempt): Reply<Evidence | undefined>;
}

/** Private injection point for a trusted assembly. No adapter is its own trust root. */
export interface Provider extends ExecutionControl {
  create(attempt: Attempt, policy: Policy): Reply<Handle>;
}

/** Standalone host port. The production kernel adapter owns the single-use permission. */
export interface Sandbox extends ExecutionControl {
  prepare(policy: Policy): Result<Prepared>;
  create(attempt: Attempt, prepared: Prepared): Reply<Handle>;
}

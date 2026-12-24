import {
  fail,
  ok,
  validate,
  type Code,
  type Digest,
  type Result,
  type Signal,
} from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';
import type { Assembly } from './index.js';
import type { ServiceSpec } from './profile.js';

export type Phase = 'ready' | 'renew' | 'check';
export interface ServicePort {
  readonly identity: Digest;
  readonly ids: readonly string[];
  exchange(
    attempt: S.Attempt,
    id: string,
    phase: Phase,
  ): Promise<
    Result<{
      attempt: S.Attempt;
      id: string;
      phase: Phase;
      digest: Digest;
    }>
  >;
  finish(attempt: S.Attempt): Result<void>;
  authorize(attempt: S.Attempt): Result<void>;
}

// The process is always started by ProcessSupervisor after SB12 "running".
// Service replies cannot substitute for the backend's result or stop proof.
export function superviseServices(
  assembly: Assembly,
  specs: readonly ServiceSpec[],
  port: ServicePort,
): S.Provider {
  const { provider, bound, now } = assembly;
  const failures = new WeakMap<S.Handle, Code>();
  const active = new WeakMap<S.Handle, { attempt: S.Attempt; wallMs: number; abort: () => void }>();
  async function execute(handle: S.Handle, signal: Signal): Promise<Result<S.Report>> {
    const run = active.get(handle);
    if (!run) return fail('DENIED');
    const { attempt } = run;
    const deadline = Math.min(attempt.until, now() + run.wallMs);
    const shutdown = Math.min(...specs.map((s) => s.shutdownMs));
    let cancelled = signal.aborted;
    const stopped = Promise.withResolvers<Result<never>>();
    run.abort = () => {
      cancelled = true;
      stopped.resolve(fail('CANCELLED'));
    };
    function valid(): Result<void> {
      if (cancelled || signal.aborted) return fail('CANCELLED');
      if (now() >= deadline - shutdown) return fail('TIMEOUT');
      return port.authorize(structuredClone(attempt));
    }
    const allowed = valid();
    if (!allowed.ok) return allowed;
    const execution = provider.execute(handle, signal);
    let premature: Code | undefined;
    const exited = execution.then(
      (r) => {
        premature = 'UNAVAILABLE';
        if (!r.ok) return r;
        const e = r.value.evidence;
        return fail(e.status === 'error' && e.code ? e.code : 'UNAVAILABLE');
      },
      () => {
        premature = 'UNKNOWN';
        return fail('UNKNOWN');
      },
    );
    for (const phase of ['ready', 'renew', 'check'] as const) {
      for (const spec of specs) {
        const auth = valid();
        if (!auth.ok) return auth;
        const remaining = deadline - shutdown - now();
        const timeout = phase === 'ready' ? Math.min(spec.readinessMs, remaining) : remaining;
        if (timeout <= 0) return fail('TIMEOUT');
        const start = now();
        const result = await bound(
          Promise.race([stopped.promise, exited, port.exchange(structuredClone(attempt), spec.id, phase)]),
          timeout,
        );
        if (!result.ok) return result;
        // When both promises are already settled Promise.race alone depends on array order.
        if (premature) return fail(premature);
        if (now() - start >= timeout) return fail('TIMEOUT');
        const reply = result.value;
        if (
          !S.sameAttempt(attempt, reply.attempt) ||
          reply.phase !== phase ||
          reply.id !== spec.id ||
          !validate('Digest', reply.digest).ok
        )
          return fail('STALE');
        if (phase === 'check' && reply.digest !== spec.expected) return fail('CONFLICT');
      }
    }
    const final = valid();
    if (!final.ok) return final;
    const ended = port.finish(structuredClone(attempt));
    if (!ended.ok) return ended;
    return bound(Promise.race([execution, stopped.promise]), Math.min(shutdown, deadline - now()));
  }
  return {
    describeCapabilities: () => provider.describeCapabilities(),
    probe: (boot) => provider.probe(boot),
    health: () => provider.health(),
    inspect: (a) => provider.inspect(a),
    async create(a, p) {
      const created = await provider.create(a, p);
      if (created.ok)
        active.set(created.value, { attempt: structuredClone(a), wallMs: p.budget.wallMs, abort: () => {} });
      return created;
    },
    async execute(handle, signal) {
      const result = await execute(handle, signal).catch(() => fail('UNKNOWN'));
      if (!result.ok) failures.set(handle, result.error.code);
      return result;
    },
    cancel(handle) {
      active.get(handle)?.abort();
      return provider.cancel(handle);
    },
    async destroy(handle) {
      const proof = await provider.destroy(handle);
      const failure = failures.get(handle);
      if (!proof.ok || !failure || proof.value.status !== 'ok') return proof;
      // A successful process exit alone cannot become a successful service receipt on replay.
      // Preserve the independently measured effect, usage and original stop proof.
      const { resultDigest: _, ...stopped } = proof.value;
      return ok({
        ...stopped,
        status: 'error' as const,
        code: failure,
        effect: failure === 'UNKNOWN' ? ('unknown' as const) : stopped.effect,
      });
    },
  };
}

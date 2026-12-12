import { fail, ok, type Result, type Signal } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';

type Running = {
  readonly attempt: S.Attempt;
  readonly backend: S.Handle;
  started: boolean;
  cancelled: boolean;
  closing?: Promise<Result<S.Evidence>> | undefined;
  proof?: S.Evidence;
};

/** Trusted assembly only. Neither the backend handle nor the launch port crosses the SDK. */
export class ProcessSupervisor {
  #port: S.Provider;
  #owners = new WeakMap<S.Handle, Running>();
  #active = new Map<string, Running>();
  constructor(port: S.Provider) {
    this.#port = port;
  }

  bind(attempt: S.Attempt, backend: S.Handle): Result<S.Handle> {
    const a = S.validate('sb01', attempt);
    if (!a.ok) return a;
    if (this.#active.has(a.value.environmentId)) return fail('CONFLICT');
    for (const entry of this.#active.values())
      if (entry.backend === backend || entry.attempt.operationId === a.value.operationId)
        return fail('CONFLICT');
    const handle = Object.freeze({}) as S.Handle;
    const entry = { attempt: a.value, backend, started: false, cancelled: false };
    this.#owners.set(handle, entry);
    this.#active.set(a.value.environmentId, entry);
    return ok(handle);
  }

  async execute(handle: S.Handle, signal: Signal): Promise<Result<S.Report>> {
    const owner = this.#owners.get(handle);
    if (!owner) return fail('DENIED');
    if (owner.started || owner.cancelled) return fail('CONFLICT');
    owner.started = true;
    let unsubscribe = () => {};
    try {
      if (signal.aborted) return fail('CANCELLED');
      unsubscribe = signal.onCancel(() => {
        void this.cancel(handle);
      });
      if (owner.cancelled || signal.aborted) return fail('CANCELLED');
      const result = await this.#port.execute(owner.backend, signal);
      if (!result.ok) return result;
      const evidence = S.validate('sb11', result.value.evidence);
      if (!evidence.ok || !S.sameAttempt(owner.attempt, evidence.value.attempt)) return fail('UNKNOWN');
      const code = result.value.exitCode;
      if (code !== undefined && (!Number.isSafeInteger(code) || code < 0 || code > 255))
        return fail('UNKNOWN');
      return ok({ evidence: evidence.value, ...(code === undefined ? {} : { exitCode: code }) });
    } catch {
      return fail('UNKNOWN');
    } finally {
      try {
        unsubscribe();
      } catch {
        owner.cancelled = true;
      }
    }
  }
  async cancel(handle: S.Handle): Promise<Result<void>> {
    const owner = this.#owners.get(handle);
    if (!owner) return fail('DENIED');
    if (owner.proof || owner.cancelled) return ok(undefined);
    owner.cancelled = true;
    try {
      return await this.#port.cancel(owner.backend);
    } catch {
      return fail('BLOCKED');
    }
  }
  async destroy(handle: S.Handle): Promise<Result<S.Evidence>> {
    const owner = this.#owners.get(handle);
    if (!owner) return fail('DENIED');
    if (owner.proof) return S.validate('sb11', owner.proof);
    owner.closing ??= this.#stop(handle, owner);
    const result = await owner.closing;
    if (!result.ok) owner.closing = undefined;
    return result.ok ? S.validate('sb11', result.value) : result;
  }
  async #stop(handle: S.Handle, owner: Running): Promise<Result<S.Evidence>> {
    await this.cancel(handle);
    try {
      const response = await this.#port.destroy(owner.backend);
      if (!response.ok) return response;
      const proof = S.validate('sb11', response.value);
      if (!proof.ok || !proof.value.stopped || !S.sameAttempt(owner.attempt, proof.value.attempt))
        return fail('BLOCKED');
      owner.proof = proof.value;
      this.#active.delete(owner.attempt.environmentId);
      return proof;
    } catch {
      return fail('BLOCKED');
    }
  }
  active() {
    return this.#active.size;
  }
}

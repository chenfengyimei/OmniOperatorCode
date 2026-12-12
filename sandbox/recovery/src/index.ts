import { fail, ok, digest, validate, type Result } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';

export interface Journal {
  load(): Result<S.Registration[]>;
  append(registration: S.Registration): Result<void>;
}
export interface Inspector {
  stop(registration: S.Registration): Promise<Result<{ attempt: S.Attempt; stopDigest: string }>>;
}
export type Assessment = { operationId: string; state: 'cleared' | 'held' | 'review' };
const target = (a: S.Attempt) => a.targetId;
const env = (a: S.Attempt) => a.bootId + '/' + a.environmentId;
const uncertain = (r: S.Registration) =>
  r.environment.state !== 'destroyed' || r.evidence?.effect === 'unknown';
function equalResult(left: S.Evidence, right: S.Evidence) {
  const result = (e: S.Evidence) => {
    const { stopped: _, stopDigest: __, ...rest } = e;
    return digest('sb.execution.result.v1', rest);
  };
  const a = result(left),
    b = result(right);
  return a.ok && b.ok && a.value === b.value;
}
function noResult(a: S.Attempt, possible: boolean): S.Evidence {
  return {
    attempt: a,
    status: 'error',
    effect: possible ? 'unknown' : 'none',
    code: possible ? 'UNKNOWN' : 'CANCELLED',
    stopped: false,
  };
}

/** An exclusive journal owner reconciles older boots before accepting work. Never re-dispatches. */
export class RecoveryLog {
  #driver: Journal;
  #boot: string;
  #now: () => number;
  #heads = new Map<string, S.Registration>();
  #targets = new Map<string, S.Registration>();
  #environments = new Set<string>();
  #recovering = false;
  #ready = false;
  #failed = false;
  private constructor(driver: Journal, boot: string, now: () => number) {
    this.#driver = driver;
    this.#boot = boot;
    this.#now = now;
  }

  static open(driver: Journal, boot: string, now: () => number): Result<RecoveryLog> {
    if (!validate('Id', boot).ok) return fail('INVALID');
    const history = driver.load();
    if (!history.ok) return history;
    const log = new RecoveryLog(driver, boot, now);
    for (const item of history.value) {
      const parsed = S.validate('sb12', item);
      if (!parsed.ok) return fail('AUDIT');
      if (parsed.value.environment.attempt.bootId === boot) return fail('CONFLICT');
      const checked = log.#check(parsed.value);
      if (!checked.ok) return fail('AUDIT');
      log.#apply(parsed.value);
    }
    log.#ready = ![...log.#heads.values()].some((r) => r.environment.state !== 'destroyed');
    return ok(log);
  }

  #check(record: S.Registration): Result<void> {
    const { attempt: a, state, revision } = record.environment;
    const prior = this.#heads.get(a.operationId);
    if (!prior) {
      if (state !== 'creating' || revision !== 1 || record.evidence || record.resourceId)
        return fail('CONFLICT');
      if (this.#environments.has(env(a))) return fail('CONFLICT');
      const owner = this.#targets.get(target(a));
      if (owner && uncertain(owner)) return fail('BLOCKED');
      if (owner && owner.environment.attempt.fence >= a.fence) return fail('STALE');
    } else {
      if (
        !S.sameAttempt(prior.environment.attempt, a) ||
        record.providerIdentity !== prior.providerIdentity ||
        prior.recordedAt > record.recordedAt ||
        (state !== 'ready' && record.resourceId !== prior.resourceId)
      )
        return fail('STALE');
      if (
        !prior.evidence &&
        state !== 'running' &&
        record.evidence &&
        (record.evidence.status !== 'error' || record.evidence.effect !== 'none')
      )
        return fail('CONFLICT');
      const next = S.transition(prior.environment, state, prior.environment.revision);
      if (!next.ok || next.value.revision !== revision) return fail('CONFLICT');
      if (state === 'running' && record.evidence?.status !== 'pending') return fail('CONFLICT');
      if (
        (state === 'stopping' || state === 'destroyed') &&
        (!record.evidence || record.evidence.status === 'pending')
      )
        return fail('CONFLICT');
      if (
        prior.evidence &&
        prior.evidence.status !== 'pending' &&
        (!record.evidence || !equalResult(prior.evidence, record.evidence))
      )
        return fail('CONFLICT');
    }
    return ok(undefined);
  }
  #apply(record: S.Registration) {
    const a = record.environment.attempt;
    this.#heads.set(a.operationId, record);
    this.#targets.set(target(a), record);
    this.#environments.add(env(a));
  }
  #commit(candidate: S.Registration): Result<void> {
    if (this.#failed) return fail('AUDIT');
    const checked = S.validate('sb12', candidate);
    if (!checked.ok) return checked;
    const r = checked.value;
    const valid = this.#check(r);
    if (!valid.ok) return valid;
    try {
      const saved = this.#driver.append(r);
      if (!saved.ok) {
        this.#failed = true;
        return saved;
      }
      this.#apply(r);
      return ok(undefined);
    } catch {
      this.#failed = true;
      return fail('AUDIT');
    }
  }
  begin(a: S.Attempt, providerIdentity: string): Result<void> {
    if (!this.#ready || this.#recovering) return fail('BLOCKED');
    if (a.bootId !== this.#boot) return fail('STALE');
    const recordedAt = this.#now();
    if (a.until <= recordedAt) return fail('TIMEOUT');
    return this.#commit({
      environment: { attempt: a, state: 'creating', revision: 1 },
      providerIdentity,
      recordedAt,
    });
  }
  #move(a: S.Attempt, state: S.EnvironmentState, evidence?: S.Evidence, resourceId?: string): Result<void> {
    const prior = this.#heads.get(a.operationId);
    if (!prior || !S.sameAttempt(prior.environment.attempt, a)) return fail('STALE');
    const next = S.transition(prior.environment, state, prior.environment.revision);
    if (!next.ok) return next;
    const recordedAt = this.#now();
    if ((state === 'ready' || state === 'running') && (a.bootId !== this.#boot || a.until <= recordedAt))
      return fail('TIMEOUT');
    return this.#commit({
      ...prior,
      environment: next.value,
      recordedAt,
      ...(evidence ? { evidence } : {}),
      ...(resourceId ? { resourceId } : {}),
    });
  }
  ready(a: S.Attempt, resourceId?: string) {
    return this.#move(a, 'ready', undefined, resourceId);
  }
  running(a: S.Attempt) {
    return this.#move(a, 'running', { attempt: a, status: 'pending', effect: 'unknown', stopped: false });
  }
  result(e: S.Evidence) {
    return this.#move(e.attempt, 'stopping', e);
  }
  held(a: S.Attempt) {
    return this.#move(a, 'held');
  }
  stopped(e: S.Evidence) {
    return this.#move(e.attempt, 'destroyed', e);
  }
  lookup(a: S.Attempt): Result<S.Registration | undefined> {
    const r = this.#heads.get(a.operationId);
    if (!r) return ok(undefined);
    return S.sameAttempt(r.environment.attempt, a) ? S.validate('sb12', r) : fail('STALE');
  }
  pending(): S.Registration[] {
    return [...this.#heads.values()].filter(uncertain).map((r) => structuredClone(r));
  }
  async recover(port: Inspector): Promise<Result<Assessment[]>> {
    if (this.#recovering || this.#failed) return fail('BLOCKED');
    this.#recovering = true;
    try {
      const report: Assessment[] = [];
      for (const entry of this.pending()) {
        const { attempt: a, state } = entry.environment;
        if (a.bootId === this.#boot) continue;
        const { operationId } = a;
        if (state === 'destroyed') {
          report.push({ operationId, state: 'review' });
          continue;
        }
        const evidence =
          entry.evidence && entry.evidence.status !== 'pending'
            ? entry.evidence
            : noResult(a, !!entry.evidence || state === 'running');
        if (state !== 'stopping' && state !== 'held') {
          const recorded = this.result(evidence);
          if (!recorded.ok) return recorded;
        }
        let proof: string | undefined;
        try {
          const stop = await port.stop(structuredClone(entry));
          if (stop.ok && S.sameAttempt(a, stop.value.attempt) && validate('Digest', stop.value.stopDigest).ok)
            proof = stop.value.stopDigest;
        } catch {
          /* Keep a missing or unbound stop proof unresolved. */
        }
        if (!proof) {
          if (state !== 'held') {
            const blocked = this.held(a);
            if (!blocked.ok) return blocked;
          }
          report.push({ operationId, state: 'held' });
          continue;
        }
        const saved = this.stopped({ ...evidence, stopped: true, stopDigest: proof });
        if (!saved.ok) return saved;
        report.push({ operationId, state: evidence.effect === 'unknown' ? 'review' : 'cleared' });
      }
      this.#ready = true;
      return ok(report);
    } finally {
      this.#recovering = false;
    }
  }
}

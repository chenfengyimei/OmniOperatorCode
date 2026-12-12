import {
  machines,
  type Attestation,
  type Binding,
  type CapabilityRef,
  type Code,
  type Decision,
  type Dispatch,
  type Evidence,
  type Grant,
  type Id,
  type Isolation,
  type Lease,
  type Outcome,
  type Probe,
  type Receipt,
  type Request,
  type StopProof,
  type Subject,
  type Task,
  type TaskState,
} from './generated.js';
import { fail, ok, type Result } from './result.js';
import { consumeLocalProbe } from './probe-scope.js';
import { validate } from './codec.js';

export type Machine = keyof typeof machines;
/** Structural edges only. Authorization, event conditions and CAS remain mandatory. */
export function transition(machine: Machine, from: string, to: string): Result<string> {
  if (!Object.hasOwn(machines, machine)) return fail('INVALID');
  const edges: Readonly<Record<string, readonly string[]>> = machines[machine];
  return Object.hasOwn(edges, from) && edges[from]?.includes(to) ? ok(to) : fail('CONFLICT');
}
export const sameSubject = (a: Subject, b: Subject) =>
  a.spaceId === b.spaceId && a.principalId === b.principalId;
export const sameCapability = (a: CapabilityRef, b: CapabilityRef) =>
  a.name === b.name && a.version === b.version && a.generation === b.generation;
export type Target =
  | { action: 'invoke'; targetId: Id; capability: CapabilityRef }
  | { action: 'observe'; targetId: Id }
  | { action: 'send' | 'receive'; targetId: Id; peer: Subject };

/** Evaluate a resolved binding and a single validated grant. This cannot mint a permit. */
export function matchesGrant(binding: Binding, grant: Grant, target: Target, now: number): boolean {
  if (
    !Number.isSafeInteger(now) ||
    now < 0 ||
    grant.status !== 'active' ||
    !sameSubject(binding.subject, grant.subject) ||
    binding.epoch !== grant.epoch ||
    !(now < grant.until && now < binding.expiresAt) ||
    grant.action !== target.action ||
    target.targetId !== grant.targetId
  )
    return false;
  if (target.action === 'invoke')
    return !!grant.capability && sameCapability(grant.capability, target.capability);
  if (target.action === 'observe') return true;
  return !!grant.peer && sameSubject(grant.peer, target.peer) && grant.peer.spaceId === grant.subject.spaceId;
}

export function backendCheck(
  declaration: Isolation,
  request: Request,
  probe: Probe | undefined,
  proof: Attestation | undefined,
  bootId: Id,
  now: number,
): Result<void> {
  if (probe?.kind === 'isolated') {
    const trusted = consumeLocalProbe(probe, proof, request, bootId, now);
    if (!trusted || declaration !== 'isolated' || request.isolation !== 'isolated') return fail('ISOLATION');
  } else if (
    declaration !== 'mock' ||
    request.isolation !== 'mock' ||
    (probe && probe.kind !== 'mock') ||
    (proof && proof.level !== 'mock')
  )
    return fail('ISOLATION');
  if (
    !Number.isSafeInteger(now) ||
    now < 0 ||
    !probe?.available ||
    !proof ||
    probe.backendId !== proof.backendId ||
    proof.bootId !== bootId ||
    probe.revision !== proof.revision ||
    now >= proof.until ||
    proof.until - now > 1000
  )
    return fail('UNAVAILABLE');
  return ok(undefined);
}
export function matchesAttempt(dispatch: Dispatch, reply: Outcome | StopProof) {
  return (
    dispatch.operationId === reply.operationId &&
    dispatch.lease.bootId === reply.bootId &&
    dispatch.lease.fence === reply.fence
  );
}
export function stopped(lease: Lease, backendId: Id, proof?: StopProof): boolean {
  return (
    !!proof?.stopped &&
    proof.backendId === backendId &&
    proof.operationId === lease.operationId &&
    proof.bootId === lease.bootId &&
    proof.fence === lease.fence
  );
}
export function verifiedFinding(
  reviewId: Id,
  all: readonly Evidence[],
  selected: readonly Id[],
  finding: Decision['finding'],
): Result<Decision['finding']> {
  if (selected.length < 1 || selected.length > 32 || new Set(selected).size !== selected.length)
    return fail('INVALID');
  const relevant = all.filter((e) => e.reviewId === reviewId);
  if (selected.some((id) => !relevant.some((e) => e.id === id))) return fail('DENIED');
  if (
    relevant.some((e) => e.finding !== 'unknown' && e.finding !== finding) ||
    !relevant.some((e) => selected.includes(e.id) && e.finding === finding)
  )
    return fail('BLOCKED');
  return ok(finding);
}
export function taskSettlement(
  task: Task,
  receipt: Receipt,
  resolution?: Decision['finding'],
): Result<TaskState> {
  if (!['active', 'review'].includes(task.state) || task.attempts.at(-1) !== receipt.operationId)
    return fail('CONFLICT');
  if (resolution && (task.state !== 'review' || receipt.effect !== 'unknown')) return fail('CONFLICT');
  if (task.state === 'review' && receipt.effect !== 'unknown') return fail('CONFLICT');
  if (receipt.effect === 'unknown' && !resolution) return ok('review');
  if (task.cancelRequested || receipt.reason === 'cancel') return ok('cancelled');
  if (receipt.reason === 'succeeded') return task.state === 'active' ? ok('succeeded') : fail('CONFLICT');
  const code: Code | undefined = receipt.reason === 'timeout' ? 'TIMEOUT' : receipt.code;
  if (
    (resolution ?? receipt.effect) === 'none' &&
    task.attempts.length < 3 &&
    (code === 'BUSY' || code === 'UNAVAILABLE' || code === 'TIMEOUT')
  )
    return ok('retryable');
  return ok('failed');
}

/** Evaluate a pair sampled by P20. Boot ownership and persisted high water remain host responsibilities. */
export function checkTime(
  sample: { wallMs: number; monoMs: number; trusted: boolean },
  wallDeadline: number,
  monoDeadline: number,
  wallHigh = 0,
): Result<void> {
  if (
    !sample.trusted ||
    ![sample.wallMs, sample.monoMs, wallDeadline, monoDeadline, wallHigh].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    sample.wallMs < wallHigh
  )
    return fail('BLOCKED');
  return sample.wallMs >= wallDeadline || sample.monoMs >= monoDeadline ? fail('TIMEOUT') : ok(undefined);
}

/** Lexical segment checks only. This neither opens a path nor proves its filesystem identity. */
export function pathSegments(input: readonly string[]): Result<readonly string[]> {
  if (!Array.isArray(input) || input.length < 1 || input.length > 32) return fail('INVALID');
  for (const part of input) {
    if (
      !validate('Id', part).ok ||
      part.endsWith('.') ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/.test(part)
    )
      return fail('INVALID');
  }
  return ok(Object.freeze([...input]));
}

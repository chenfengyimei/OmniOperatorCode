import type { ProductApproval, ProductRun } from '@omnioperator/pd-contracts';
import { pending, pendingStates } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { runModel } from './connections.js';
import type { Inspection } from './investigation.js';
import { approvalDigest } from './turn-approval.js';

type BridgeRecord = { binding?: string };
type Charge = { state?: string };

// A lost bridge is safe to release from the build/configuration fence only
// when the host has no receipt, candidate, operation or delivery evidence.
// This helper never changes the run or retries it. It only distinguishes a
// host-side no-effect interruption from a review that still needs inspection.
export function buildReviewRequiresInspection(db: Journal, run: ProductRun) {
  if (run.mode !== 'build' || run.state !== 'review') return false;

  if (!matchingLoss(db, run.id)) return true;
  const charge = db.get<Charge>('charge', run.id);
  if (charge?.state !== 'settled') return true;

  return hasProjectEvidence(db, run);
}

function matchingLoss(db: Journal, id: string) {
  const intent = db.get<BridgeRecord>('bridge-intent', id);
  return !!intent?.binding && intent.binding === db.get<BridgeRecord>('bridge-lost', id)?.binding;
}

// Use the same evidence boundary before and after a restart. A diagnostic
// from a model cannot release an unmatched bridge or a partial delivery.
export function modelOnlyStop(db: Journal, run: ProductRun) {
  const bridged = db.get('bridge-intent', run.id) || db.get('bridge-lost', run.id);
  return (!bridged || matchingLoss(db, run.id)) && !hasProjectEvidence(db, run);
}

// Only affects the inbox. An unknown model charge stays reserved and
// visible in recovery. A missing or mismatched bridge binding is not enough.
export function failedBeforeReceipt(db: Journal, run: ProductRun) {
  return (
    run.mode === 'build' &&
    run.state === 'failed' &&
    run.reason?.startsWith('MODEL_') &&
    matchingLoss(db, run.id) &&
    !hasProjectEvidence(db, run)
  );
}

// Projection only. Keep the original review and bridge records for audit.
export function interruptedBuild(db: Journal, run: ProductRun) {
  return run.mode === 'build' && run.state === 'review' && !buildReviewRequiresInspection(db, run);
}

export function interruptionReply(input: string) {
  return /\p{Script=Han}/u.test(input)
    ? '我没有收到可验证的修改或测试结果，项目里没有保存这次修改。本次任务未完成，原请求没有重发。'
    : 'I received no verified result. No changes were saved to this project. The task is incomplete and was not resubmitted.';
}

function hasProjectEvidence(db: Journal, run: ProductRun) {
  // Any of these records proves that the guest or a delivery path reached the
  // host. Such a result remains fenced until the original record is inspected.
  for (const kind of [
    'execution-ref',
    'execution-evidence',
    'bridge-stop',
    'terminal',
    'candidate',
    'review',
    'materialized',
    'delivery-intent',
    'git-intent',
  ]) {
    if (db.get(kind, run.id)) return true;
  }
  if (db.list<{ id?: string }>('operation').some((row) => row.id === run.id)) return true;
  if (db.list<{ run?: string }>('task-view').some((row) => row.run === run.id)) return true;
  if (db.list<{ run?: string }>('worker-view').some((row) => row.run === run.id)) return true;
  if (db.list<{ run?: string }>('ticket').some((row) => row.run === run.id)) return true;
  return false;
}

// A model-only interruption still appears in recovery and keeps its full
// unknown reservation. Exempt it from the project write fence only while
// the approved inspection can be verified and no execution record exists.
export function blocksNewBuild(db: Journal, run: ProductRun) {
  if (!buildReviewRequiresInspection(db, run)) return false;
  const binding = db.get<{ inspect?: true; trust: number; direct?: true; model: number }>('binding', run.id);
  if (!binding?.inspect || db.get('bridge-intent', run.id) || db.get('recheck', run.id)) return true;
  const ticket = db.get<ProductApproval>('approval', run.id);
  const data = db.get<{ prompt: string; inspection?: Inspection; spec?: unknown }>('disclosure', run.id);
  const model = runModel(db, run.id);
  if (
    !data?.inspection ||
    data.spec ||
    !model ||
    model.revision !== binding.model ||
    data.inspection.direct !== !!binding.direct ||
    ticket?.state !== 'approved' ||
    ticket.action !== 'execute' ||
    ticket.project !== db.project ||
    ticket.run !== run.id ||
    ticket.id !== run.id ||
    ticket.digest !== approvalDigest(run, data.prompt, model, binding.trust, data.inspection)
  )
    return true;
  return hasProjectEvidence(db, run);
}

// Checkpoint records are written by the persistence layer, but the product
// host owns the meaning of a build review. Keep a recovered, no-effect bridge
// loss out of the durable unresolved list while preserving real running and
// unknown-effect runs.
export function checkpointRunRequiresRecovery(db: Journal, run: ProductRun) {
  return (
    run.state === 'running' ||
    (run.state === 'review' && (run.mode !== 'build' || buildReviewRequiresInspection(db, run)))
  );
}

export function checkpointFilter(db: Journal, trust?: number) {
  return (row: { id: string; state: string }) => {
    const run = db.get<ProductRun>('run', row.id);
    const binding = trust === undefined ? undefined : db.get<{ trust?: number }>('binding', row.id);
    return (
      !!run &&
      (trust === undefined || binding?.trust === trust) &&
      ['running', 'review'].includes(row.state) &&
      checkpointRunRequiresRecovery(db, run)
    );
  };
}

export function checkpointHasRecovery(db: Journal, checkpoint: { unresolved?: string[] } | undefined) {
  return !!checkpoint?.unresolved?.some((id) => {
    const run = db.get<ProductRun>('run', id);
    return !!run && checkpointRunRequiresRecovery(db, run);
  });
}

export function buildIsBusy(db: Journal, include: (run: ProductRun) => boolean = () => true) {
  return db
    .runsInStates([...pendingStates, 'review'])
    .some((run) => run.mode === 'build' && include(run) && (pending(run) || blocksNewBuild(db, run)));
}

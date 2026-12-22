import type { ProductRun } from '@omnioperator/pd-contracts';
import { pending } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';

type BridgeRecord = { binding?: string };
type Charge = { state?: string };

// A lost bridge is safe to release from the build/configuration fence only
// when the host has no receipt, candidate, operation or delivery evidence.
// This helper never changes the run or retries it. It only distinguishes a
// host-side no-effect interruption from a review that still needs inspection.
export function buildReviewRequiresInspection(db: Journal, run: ProductRun) {
  if (run.mode !== 'build' || run.state !== 'review') return false;

  const intent = db.get<BridgeRecord>('bridge-intent', run.id);
  const lost = db.get<BridgeRecord>('bridge-lost', run.id);
  if (!intent || !lost || !intent.binding || intent.binding !== lost.binding) return true;

  const charge = db.get<Charge>('charge', run.id);
  if (charge?.state !== 'settled') return true;

  // Any of these records proves that the guest or a delivery path reached the
  // host. Such a result remains fenced until the original record is inspected.
  for (const kind of [
    'execution-ref',
    'execution-evidence',
    'bridge-stop',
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

export function checkpointFilter(db: Journal) {
  return (row: { id: string; state: string }) => {
    const run = db.get<ProductRun>('run', row.id);
    return !!run && ['running', 'review'].includes(row.state) && checkpointRunRequiresRecovery(db, run);
  };
}

export function checkpointHasRecovery(db: Journal, checkpoint: { unresolved?: string[] } | undefined) {
  return !!checkpoint?.unresolved?.some((id) => {
    const run = db.get<ProductRun>('run', id);
    return !!run && checkpointRunRequiresRecovery(db, run);
  });
}

export function buildIsBusy(db: Journal, runs: ProductRun[]) {
  return runs.some((run) => run.mode === 'build' && (pending(run) || buildReviewRequiresInspection(db, run)));
}

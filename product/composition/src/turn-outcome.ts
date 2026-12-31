import type { ProductRun } from '@omnioperator/pd-contracts';
import { fault, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { modelOnlyStop } from './build-recovery.js';
import type { BuildStopped } from './engineering.js';
import { storeReport } from './main-report.js';
import type { turnMeter } from './turn-meter.js';
import {
  type FailedTest,
  type Recheck,
  sealBuild,
  sealObservation,
  sealStopped,
  sealVerification,
  verification,
} from './verification.js';

type Change = (
  current: ProductRun,
  state: ProductRun['state'],
  extra: { answer?: string; reason?: string },
) => ProductRun;
type Outcome = {
  account: ReturnType<typeof turnMeter>;
  trust: number;
  check: Recheck | undefined;
  pr?: { base: string; partial: boolean };
  observation?: Parameters<typeof sealObservation>[3];
  kind: 'local' | 'bridge' | 'inspect' | 'consult';
  answer: string | FailedTest | undefined;
  error: unknown;
  stopped: BuildStopped | undefined;
  failure: string | undefined;
  summary: string | undefined;
};

// Commit charge, result and proof together. A cancelled or superseded turn
// still owes its usage, but cannot publish a second answer.
export function finishTurn(db: Journal, id: string, change: Change, result: Outcome) {
  db.atomic(() => settleTurn(db, id, change, result));
}

// A delegated source and its Worker receipt must commit in one transaction.
export function settleTurn(db: Journal, id: string, change: Change, result: Outcome) {
  const { account, trust, check, kind, answer, error, stopped, failure, summary } = result;
  const work = kind === 'local' || kind === 'bridge';
  const current = db.need<ProductRun>('run', id);
  account.finish();
  if (current.state !== 'running') return;
  if (typeof answer === 'object') {
    requireThat(check && !account.contacted && answer.status === 'failed', 'REVIEW');
    sealVerification(db, id, check, answer);
    change(current, 'failed', { reason: 'TEST_FAILED' });
    const receipt = verification(db, check.run, trust);
    requireThat(receipt?.job === id && receipt.test?.status === 'failed', 'REVIEW');
    return;
  }
  if (answer !== undefined) {
    if (check) sealVerification(db, id, check);
    const completed = change(current, 'completed', { answer });
    if (result.pr) {
      const { base, partial } = result.pr;
      db.put('external-task-proof', id, { base, partial, seal: digest([id, answer, base, partial]) });
    }
    // Bridged responses already have their own stream of model milestones.
    if (kind !== 'bridge')
      db.event({
        kind: kind === 'inspect' ? 'inspection.completed' : 'model.response',
        subject: id,
        session: current.session,
        run: id,
        revision: completed.revision,
      });
    if (work && !check && result.observation) sealObservation(db, completed, trust, result.observation);
    else if (work && !check) {
      sealBuild(db, completed);
      if (summary) storeReport(db, completed, trust, summary);
    }
    return;
  }
  if (work && !check && failure && modelOnlyStop(db, current)) {
    change(current, 'failed', { reason: failure });
    return;
  }
  if (
    work &&
    !check &&
    stopped &&
    account.contacted &&
    !account.pending &&
    !failure &&
    db.get('execution-evidence', id) &&
    (kind !== 'bridge' || db.get('bridge-stop', id))
  ) {
    sealStopped(db, change(current, 'failed', { reason: stopped.reason }), trust);
    return;
  }
  if (
    db.get('bridge-intent', id) ||
    (check && db.get('execution-ref', id)) ||
    (work && failure) ||
    (account.contacted && (account.pending || work))
  ) {
    change(current, 'review', {
      reason: failure ?? (db.get('bridge-lost', id) ? 'BRIDGE_LOST' : work ? 'REVIEW' : 'MODEL_INTERRUPTED'),
    });
    return;
  }
  change(current, 'failed', { reason: failure ?? fault(error) });
}

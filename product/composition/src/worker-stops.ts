import { hash } from '@omnioperator/cp-core';
import { requireThat } from '@omnioperator/product-core';
import type { Registration } from '@omnioperator/sb-contracts';
import { indexReceipts, type Issued, type Proof } from './worker-receipts.js';

// Each engineering job has a private SB12 journal. The driver has already
// decoded and checked every frame. A run may have many revisions per tool,
// but no operation outside this job and no work after a terminal revision.
export function workerStops(
  job: {
    run: string;
    assignment: string;
    backend: string;
    identity: string;
    auxiliary: ReadonlySet<string>;
  },
  issued: Issued[],
  history: Registration[],
  primary: Proof[],
  auxiliary: Proof[],
  outcome: 'report' | 'stopped',
) {
  const heads = new Map<string, Registration>();
  const boot = history[0]?.environment.attempt.bootId;
  for (const row of history) {
    const { attempt, revision } = row.environment;
    const prior = heads.get(attempt.operationId);
    requireThat(
      attempt.spaceId === job.run &&
        attempt.targetId === 'root' &&
        attempt.bootId === boot &&
        attempt.backendId === job.backend &&
        row.providerIdentity === job.identity &&
        prior?.environment.state !== 'destroyed' &&
        revision === (prior?.environment.revision ?? 0) + 1,
      'REVIEW',
    );
    heads.set(attempt.operationId, row);
  }
  requireThat(
    heads.size === issued.length &&
      auxiliary.length === job.auxiliary.size &&
      auxiliary.every((fact) => job.auxiliary.has(fact.key)) &&
      primary.every((fact) => !job.auxiliary.has(fact.key)),
    'REVIEW',
  );
  // Preserve the order in both existing seals, independent of journal order.
  const ordered = outcome === 'report' ? [...auxiliary, ...primary] : [...primary, ...auxiliary];
  const proofs = ordered.map(({ operationId, digest }) => {
    const row = heads.get(operationId);
    const stop = row?.evidence;
    requireThat(
      row?.environment.state === 'destroyed' &&
        stop?.stopped &&
        stop.status === 'ok' &&
        stop.effect !== 'unknown' &&
        stop.attempt.operationId === operationId &&
        stop.resultDigest === digest,
      'REVIEW',
    );
    return { operation: operationId, result: digest, stop: hash(stop) };
  });
  const receipts = indexReceipts(job.run, issued, proofs, job.assignment);
  for (const fact of ordered) {
    const receipt = receipts.get(fact.operationId);
    const channel = job.auxiliary.has(fact.key) ? 'auxiliary' : 'candidate';
    requireThat(receipt?.key === fact.key && receipt.channel === channel, 'REVIEW');
  }
  return proofs;
}

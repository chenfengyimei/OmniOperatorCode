import type { createCodingHost } from '@omnioperator/engineering-host';
import type { Observation } from '@omnioperator/owa-adapters';
import { requireThat } from '@omnioperator/product-core';
import { type DiagnosticShell, diagnostics, isDigest, validExit } from './diagnostics.js';
import { checksum } from './link.js';
import type { Suite } from './review.js';

type Operations = ReturnType<ReturnType<typeof createCodingHost>['facts']>;
export type CandidateReport = { candidate: string; operations: Operations };
export type StopProof = { operation: string; result: string; stop: string };
export type Issued = {
  id: string;
  key: string;
  operation: string;
  assignment?: string;
  channel?: 'candidate' | 'auxiliary';
};

// The bridge may return a cancelled reviewer and its replacement. Neither
// owns an engineering operation, even if its task was also accepted.
export function developerAssignment(
  run: string,
  tasks: { id: string; run: string; profile: string }[],
  workers: { id: string; run: string; taskId: string; state: string }[],
) {
  const ids = new Set(tasks.map((t) => t.id));
  const developers = tasks.filter((t) => t.profile === 'developer');
  const allocations = workers.filter((w) => w.taskId === developers[0]?.id);
  const worker = allocations[0];
  requireThat(
    developers.length === 1 &&
      tasks.length === ids.size &&
      tasks.every((t) => t.run === run && typeof t.id === 'string' && t.id.length) &&
      workers.length === new Set(workers.map((w) => w.id)).size &&
      workers.every((w) => w.run === run && ids.has(w.taskId) && typeof w.id === 'string' && w.id.length) &&
      allocations.length === 1 &&
      worker?.state === 'settled',
    'REVIEW',
  );
  return worker.id;
}

// A result can recur across reads. An operation, its key and its stop proof
// each identify exactly one execution, regardless of journal row order.
export function indexReceipts(run: string, issued: Issued[], proofs: StopProof[], assignment?: string) {
  requireThat(Array.isArray(issued) && Array.isArray(proofs) && proofs.length === issued.length, 'REVIEW');
  const byId = new Map<string, Issued>();
  const keys = new Set<string>();
  // Old jobs have no channel on any operation. A partial upgrade of a
  // single job is never valid, including after a restart.
  const legacy = issued[0]?.channel === undefined;
  for (const op of issued) {
    requireThat(
      op?.id === run &&
        (assignment === undefined || (assignment.length > 0 && op.assignment === assignment)) &&
        typeof op.operation === 'string' &&
        op.operation.length > 0 &&
        !byId.has(op.operation) &&
        isDigest(op.key) &&
        !keys.has(op.key) &&
        (legacy ? op.channel === undefined : op.channel === 'candidate' || op.channel === 'auxiliary'),
      'REVIEW',
    );
    keys.add(op.key);
    byId.set(op.operation, op);
  }
  const receipts = new Map<string, { key: string; result: string; channel: Issued['channel'] }>();
  const stops = new Set<string>();
  for (const proof of proofs) {
    const op = byId.get(proof?.operation);
    requireThat(
      op &&
        !receipts.has(op.operation) &&
        isDigest(proof.result) &&
        isDigest(proof.stop) &&
        !stops.has(proof.stop),
      'REVIEW',
    );
    stops.add(proof.stop);
    receipts.set(op.operation, { key: op.key, result: proof.result, channel: op.channel });
  }
  return receipts;
}

// The guest seals auxiliary receipts first, followed by primary.facts()
// in report order. An enabled tool is not evidence that it actually ran.
export function matchReport(
  receipts: ReturnType<typeof indexReceipts>,
  report: CandidateReport,
  tests: Suite[],
  spec: { diagnostic?: DiagnosticShell; verification?: string; extras?: string[] },
) {
  const { operations, candidate } = report;
  requireThat(
    isDigest(candidate) && Array.isArray(operations) && Array.isArray(tests) && tests.length > 0,
    'REVIEW',
  );
  const extra = receipts.size - operations.length;
  requireThat(
    extra >= 0 &&
      (!extra || spec.extras?.length || diagnostics(spec).length) &&
      (!spec.verification || (receipts.size === 1 && !extra)),
    'REVIEW',
  );
  let next = 0,
    index = 0;
  for (const [operation, receipt] of receipts) {
    const position = next++;
    if (position < extra) {
      requireThat(receipt.channel !== 'candidate', 'REVIEW');
      continue;
    }
    const op = operations[position - extra];
    requireThat(
      receipt.channel !== 'auxiliary' &&
        op?.operationId === operation &&
        receipt.result === op.digest &&
        receipt.key === op.key,
      'REVIEW',
    );
    if (op.kind !== 'test') {
      requireThat((op.kind === 'read' || op.kind === 'edit') && op.test === undefined, 'REVIEW');
      continue;
    }
    const test = tests[index++];
    requireThat(
      op.test &&
        test?.operation === operation &&
        test.status === op.test.status &&
        test.exit === op.test.exit &&
        validExit(test.status, test.exit) &&
        isDigest(op.test.candidate) &&
        isDigest(op.test.outputDigest),
      'REVIEW',
    );
    // A failed development test can include private diagnostics which are
    // intentionally absent here. Fixed rechecks never include that excerpt.
    if (spec.verification || test.status !== 'failed') {
      const { status, exit, outputDigest } = op.test;
      requireThat(
        checksum(JSON.stringify({ key: op.key, result: { status, exit, outputDigest } })) === op.digest,
        'REVIEW',
      );
    }
  }
  const last = operations.at(-1);
  requireThat(
    index === tests.length && last?.kind === 'test' && last.test?.candidate === candidate,
    'REVIEW',
  );
}

export type Proof = { key: string; operationId: string; digest: string };

// OWA already reconciles corrected local argument errors. A refusal still
// present here forbids success. Only an admission failure with no operation,
// effect or receipt may close as a negative result after all issued work stops.
export function matchOperations(operations: Observation['operations'], proofs: Proof[]) {
  const remaining = new Map(proofs.map((p) => [p.key, p]));
  const keys = new Set<string>();
  requireThat(
    remaining.size === proofs.length && new Set(proofs.map((p) => p.operationId)).size === proofs.length,
    'REVIEW',
  );
  let refusal: { key: string; code: string } | undefined;
  for (const op of operations) {
    requireThat(op.state === 'settled' && !keys.has(op.key), 'REVIEW');
    keys.add(op.key);
    const proof = remaining.get(op.key);
    const result = op.result;
    if (proof) {
      requireThat(
        op.operationId === proof.operationId &&
          result?.status === 'ok' &&
          result.effect !== 'unknown' &&
          result.digest === proof.digest,
        'REVIEW',
      );
      remaining.delete(op.key);
    } else {
      requireThat(
        op.operationId === undefined &&
          result?.status === 'denied' &&
          result.effect === 'none' &&
          result.digest === undefined &&
          result.code &&
          ['DENIED', 'ISOLATION', 'INVALID', 'VERSION', 'LIMIT', 'NOT_FOUND', 'CONFLICT'].includes(
            result.code,
          ),
        'REVIEW',
      );
      refusal ??= { key: op.key, code: result.code };
    }
  }
  requireThat(remaining.size === 0, 'REVIEW');
  return refusal;
}

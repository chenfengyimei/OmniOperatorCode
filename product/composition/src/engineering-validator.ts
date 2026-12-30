import { type FileEntry, hash, type Scope, treeDigest } from '@omnioperator/cp-core';
import type { createCodingHost } from '@omnioperator/engineering-host';
import type { Validator } from '@omnioperator/owa-composition';
import type { CaseKind } from '@omnioperator/pd-contracts/collaboration-v1';
import { requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { creationTargets } from './build-files.js';
import { targetFiles } from './build-target.js';
import type { Plan } from './engineering-plan.js';
import { matchObservations, type ExecutionObservation } from './execution-receipts.js';
import { recordReview } from './review.js';
import type { FailedTest } from './verification.js';
import {
  type Issued,
  indexReceipts,
  matchOperations,
  type Proof,
  type StopProof,
} from './worker-receipts.js';

type PrimaryHost = ReturnType<typeof createCodingHost>;
type Candidate = {
  files: FileEntry[];
  operation: string;
  receipt: string;
  digest: string;
};
type Incomplete = 'NO_CHANGE' | 'NO_PROGRESS';

/**
 * Dependencies needed by the engineering receipt validator.
 *
 * The validator owns only admission and evidence checks. Candidate storage,
 * worker lifecycle and runtime authorization remain in engineering.ts and are
 * exposed here as narrow callbacks so this module cannot open a private
 * workspace or create a second scheduling path.
 */
export type EngineeringValidatorInput = {
  id: string;
  spec: Plan['spec'];
  backendId: string;
  binding: string;
  entries: FileEntry[];
  prior: ReadonlyMap<string, string>;
  writablePaths: ReadonlySet<string>;
  creatable: (name: string) => boolean;
  journal: Journal;
  primary: () => PrimaryHost | undefined;
  observations?: () => ExecutionObservation[];
  scope: () => Scope | undefined;
  restore: (key: string, scope: Scope) => Candidate;
  issued: () => Issued[];
  stopProofs: (
    records: Issued[],
    facts: ReturnType<PrimaryHost['facts']>,
    extras: Proof[],
    outcome: 'report' | 'stopped',
  ) => StopProof[];
  auxiliaryKeys: ReadonlySet<string>;
  requests: readonly CaseKind[];
  confirm: (kind: CaseKind, facts: unknown) => void;
  reviewerId: () => string;
  setVerified: (digest: string) => void;
  setFailed: (failure: FailedTest) => void;
  setIncomplete: (reason: Incomplete) => void;
  markValidationFailed: () => void;
};

export function engineeringValidator(input: EngineeringValidatorInput): Validator {
  const {
    id,
    spec,
    backendId,
    binding,
    entries,
    prior,
    writablePaths,
    creatable,
    journal,
    primary,
    scope,
    restore,
    issued,
    stopProofs,
    auxiliaryKeys,
    requests,
    confirm,
    reviewerId,
    setVerified,
    setFailed,
    setIncomplete,
    markValidationFailed,
  } = input;

  const verify: Validator['verify'] = ({ operations, allocation, task, output: result }) => {
    try {
      if (spec.independentReview && task.profile === 'reviewer') {
        requireThat(
          allocation.id.length > 0 &&
            allocation.id === reviewerId() &&
            operations.length === 0 &&
            result.summary.trim().length >= 12 &&
            !result.remaining.length &&
            !result.requests.length,
          'REVIEW',
        );
        return { content: hash(['advisory', result.summary]), valid: true, ttl: 60000, visibility: [] };
      }

      const host = primary();
      requireThat(host, 'REVIEW');
      const head = host.candidate();
      const report = { candidate: head.digest, revision: head.revision, operations: host.facts() };
      const extraProofs = operations.flatMap((op) => {
        const key = op.key;
        if (!auxiliaryKeys.has(key)) return [];
        requireThat(op.state === 'settled' && op.operationId && op.result?.digest, 'REVIEW');
        return [{ key, operationId: op.operationId, digest: op.result.digest }];
      });
      const last = report.operations.at(-1);
      const edit = report.operations.findLast((operation) => operation.kind === 'edit');
      const refusal = matchOperations(operations, [...extraProofs, ...report.operations]);
      const workerScope = scope();
      requireThat(workerScope && allocation.id === workerScope.assignment, 'REVIEW');
      const proofs = stopProofs(issued(), report.operations, extraProofs, 'report');

      if (refusal) {
        requireThat(
          !spec.verification && !spec.independentReview && !spec.extras.length && !spec.https,
          'REVIEW',
        );
        // No arguments, paths or model text in the guest's fault record.
        journal.atomic(() => journal.put('execution-refusal', id, refusal));
        setIncomplete(edit ? 'NO_PROGRESS' : 'NO_CHANGE');
        return {
          content: hash([edit ? 'NO_PROGRESS' : 'NO_CHANGE', refusal]),
          valid: false,
          ttl: 60000,
          visibility: [],
        };
      }

      if (spec.commandOnly) {
        requireThat(report.candidate === spec.base && !edit && !requests.length, 'REVIEW');
        const observations = matchObservations(
          spec,
          indexReceipts(id, issued(), proofs, allocation.id),
          input.observations?.(),
        );
        journal.atomic(() => journal.put('execution-evidence', id, { binding, proofs, observations }));
        setVerified(report.candidate);
        return {
          content: hash(['observation', spec.base, proofs.at(-1)?.result]),
          valid: true,
          ttl: 60000,
          visibility: [],
        };
      }

      // A single stopped, nonzero unit test is a conclusive negative
      // observation only on the fixed, read-only verification path.
      const testFailed =
        last?.kind === 'test' &&
        last.test?.status === 'failed' &&
        last.test.exit !== null &&
        Number.isSafeInteger(last.test.exit) &&
        last.test.exit > 0 &&
        last.test.exit <= 255;
      const rejected =
        testFailed && spec.verification && !spec.writable.length && !requests.length && proofs.length === 1;
      if (testFailed && !spec.verification) {
        setIncomplete(edit ? 'NO_PROGRESS' : 'NO_CHANGE');
        return {
          content: hash([edit ? 'NO_PROGRESS' : 'NO_CHANGE', last.digest]),
          valid: false,
          ttl: 60000,
          visibility: [],
        };
      }
      requireThat(
        last?.test &&
          (rejected || (last.test.status === 'passed' && last.test.exit === 0)) &&
          last.test.candidate === report.candidate,
        'REVIEW',
      );

      const restored = edit ? restore(edit.key, workerScope) : undefined;
      if (edit)
        requireThat(
          restored?.digest === report.candidate &&
            restored.operation === edit.operationId &&
            restored.receipt === edit.digest,
          'REVIEW',
        );
      else requireThat(report.candidate === spec.base, 'REVIEW');

      // Each requested intervention has a separate admission predicate.
      // An unchanged passing suite is not proof of repair or integration.
      if (requests.includes('arbitration')) {
        const failed = report.operations.find(
          (operation) => operation.test?.status === 'failed' && operation.test.candidate === spec.base,
        );
        requireThat(
          failed && last.operationId !== failed.operationId && last.test.candidate !== spec.base,
          'REVIEW',
        );
        confirm('arbitration', [failed.digest, last.digest, report.candidate]);
      }
      if (requests.includes('recovery')) {
        requireThat(edit && restored && treeDigest(restored.files) === report.candidate, 'REVIEW');
        confirm('recovery', [restored.operation, restored.digest, restored.receipt]);
      }
      if (requests.includes('integration')) {
        requireThat(restored, 'REVIEW');
        const output = new Map(restored.files);
        const merged = entries.map(([file, original]): FileEntry => {
          const next = output.get(file);
          requireThat(next !== undefined && (next === original || writablePaths.has(file)), 'DENIED');
          return [file, next];
        });
        for (const entry of restored.files) {
          if (prior.has(entry[0])) continue;
          requireThat(creatable(entry[0]), 'DENIED');
          merged.push(entry);
        }
        requireThat(report.candidate !== spec.base && treeDigest(merged) === report.candidate, 'REVIEW');
        confirm('integration', [spec.base, report.candidate, last.digest]);
      }

      let unchanged = false;
      journal.atomic(() => {
        const files = restored?.files ?? entries;
        journal.put('candidate', id, { report, files, base: spec.base });
        journal.put('execution-evidence', id, { binding, proofs });
        if (!rejected) {
          const changes = recordReview(
            journal,
            id,
            entries,
            files,
            spec.writable,
            report.candidate,
            proofs.map((proof) => proof.operation),
            report.operations.flatMap((operation) =>
              operation.test
                ? [
                    {
                      operation: operation.operationId,
                      status: operation.test.status,
                      exit: operation.test.exit,
                    },
                  ]
                : [],
            ),
            creationTargets(spec),
            spec.createRoots,
          );
          unchanged = !spec.verification && changes === 0;
        }
      });
      if (rejected) {
        requireThat(last.test.exit !== null, 'REVIEW');
        const failure: FailedTest = { operation: last.operationId, status: 'failed', exit: last.test.exit };
        setFailed(failure);
        return { content: hash(failure), valid: false, ttl: 60000, visibility: [] };
      }
      if (!spec.verification && !spec.units && spec.target && !unchanged) {
        const onHead = new Map(head.files);
        if (
          targetFiles(spec.target).some((file) => prior.has(file) && onHead.get(file) === prior.get(file))
        ) {
          setIncomplete('NO_PROGRESS');
          return { content: hash(['partial', report.candidate]), valid: false, ttl: 60000, visibility: [] };
        }
      }
      if (unchanged) {
        setIncomplete('NO_CHANGE');
        return { content: hash(['no-change', report.candidate]), valid: false, ttl: 60000, visibility: [] };
      }
      setVerified(report.candidate);
      return { content: report.candidate, valid: true, ttl: 60000, visibility: [] };
    } catch (error) {
      markValidationFailed();
      throw error;
    }
  };

  return {
    id: 'receipts',
    author: 'validator',
    environment: backendId,
    version: '1.0.0',
    verify,
  };
}

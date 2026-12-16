import { type FileEntry, treeDigest } from '@omnioperator/cp-core';
import type { createCodingHost } from '@omnioperator/engineering-host';
import {
  type ProductInput,
  type ProductProject,
  type ProductRun,
  validate,
} from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { bindingOf, type ExecutionRef } from '@omnioperator/protocols/isolation-v4';
import type { ModelSource } from '@omnioperator/rt-gateway';
import { checksum } from './link.js';
import { recentReviews } from './review.js';

type VerificationSpec = {
  configDigest: string;
  image: string;
  executableDigest: string;
  suite: unknown;
  testSelection?: unknown;
  bridge?: unknown;
  workspaceRevision: number;
  manifest: string;
  verification?: string;
  base: string;
};

export type FailedTest = { operation: string; status: 'failed'; exit: number };
type Operations = ReturnType<ReturnType<typeof createCodingHost>['facts']>;

export type Recheck = { run: string; candidate: string; trust: number; policy: string; evidenceVersion?: 1 };
export function policy(spec: VerificationSpec) {
  return digest([
    spec.configDigest,
    spec.image,
    spec.executableDigest,
    spec.suite,
    spec.testSelection ?? null,
    spec.bridge ?? null,
    spec.workspaceRevision,
  ]);
}
// Keep the historical reference and authorization. Never rebind an old
// operation to credentials, a boot generation or a guest from this process.
export function proofSnapshot(db: Journal, id: string, negative = false) {
  const ticket = validate('pd12', db.need('approval', id));
  const { ref, binding } = db.need<{ ref: ExecutionRef; binding: string }>('execution-ref', id);
  const { spec } = db.need<{ spec: VerificationSpec }>('disclosure', id);
  const facts = db.need<{ binding: string; proofs: { operation: string; result: string; stop: string }[] }>(
    'execution-evidence',
    id,
  );
  const bridge = spec.bridge ? db.need<{ binding: string; digest: string }>('bridge-stop', id) : null;
  const candidate = db.need<{
    files: FileEntry[];
    base: string;
    report: { candidate: string; operations: Operations };
  }>('candidate', id);
  const expected = bindingOf(ref);
  const sha = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
  requireThat(
    expected.ok &&
      expected.value === binding &&
      binding === facts.binding &&
      ref.project === db.project &&
      ref.job === id &&
      ref.snapshot === spec.base &&
      ref.manifest === spec.manifest &&
      ref.workspaceRevision === spec.workspaceRevision &&
      ticket.project === db.project &&
      ticket.run === id &&
      ticket.id === id &&
      ticket.digest === ref.approval &&
      ticket.action === 'execute' &&
      ticket.state === 'approved' &&
      (!spec.bridge || (bridge?.binding === binding && sha(bridge.digest))) &&
      candidate.base === spec.base &&
      treeDigest(candidate.files) === candidate.report.candidate &&
      facts.proofs.length > 0 &&
      facts.proofs.every((item) => sha(item.stop) && sha(item.result)),
    'REVIEW',
  );
  let failure: FailedTest | undefined;
  if (negative) {
    const [op] = candidate.report.operations;
    const [receipt] = facts.proofs;
    requireThat(
      spec.verification &&
        !db.get('review', id) &&
        candidate.report.candidate === spec.base &&
        candidate.report.operations.length === 1 &&
        op?.kind === 'test' &&
        op.test?.candidate === spec.base &&
        op.test.status === 'failed' &&
        op.test.exit !== null &&
        Number.isSafeInteger(op.test.exit) &&
        op.test.exit > 0 &&
        op.test.exit <= 255 &&
        sha(op.test.outputDigest) &&
        facts.proofs.length === 1 &&
        receipt &&
        op.operationId === receipt.operation &&
        op.digest === receipt.result &&
        sha(op.key),
      'REVIEW',
    );
    const record = db.need<{ id: string; operation: string; key: string }>('operation', op.key);
    const { status, exit, outputDigest } = op.test;
    const bytes = JSON.stringify({ key: op.key, result: { status, exit, outputDigest } });
    requireThat(
      record.id === id &&
        record.key === op.key &&
        record.operation === op.operationId &&
        checksum(Buffer.from(bytes)) === receipt.result,
      'REVIEW',
    );
    failure = { operation: record.operation, status, exit };
  }
  return {
    facts,
    spec,
    failure,
    candidate: candidate.report.candidate,
    seal: digest([
      db.project,
      id,
      binding,
      ticket,
      spec,
      facts,
      bridge,
      candidate,
      failure ?? db.need('review', id),
    ]),
  };
}

function attest(
  db: Journal,
  job: string,
  ref: Recheck,
  source: ReturnType<typeof proofSnapshot>,
  result: ReturnType<typeof proofSnapshot>,
) {
  return digest([db.project, job, ref, source.seal, result.seal]);
}
export function sealVerification(db: Journal, job: string, ref: Recheck, failure?: FailedTest) {
  if (failure) requireThat(ref.evidenceVersion === 1, 'REVIEW');
  if (ref.evidenceVersion === 1) {
    const result = proofSnapshot(db, job, !!failure);
    if (failure) requireThat(result.failure && digest(failure) === digest(result.failure), 'REVIEW');
    db.put('verification-seal', job, attest(db, job, ref, proofSnapshot(db, ref.run), result));
  }
}
// An operation may have been submitted without leaving a verifiable receipt.
// Match the original operation set, never pair by array position or latest job.
function complete(db: Journal, id: string, keys: string[], trust: number) {
  if (!keys.length || new Set(keys).size !== keys.length || !db.get('execution-evidence', id)) return false;
  try {
    let negative = false;
    // A recorded recheck links both sets of receipts. Don't advertise either
    // as complete when a torn write or lost seal invalidates the pair.
    const origin = db.get<Recheck>('recheck', id)?.run;
    if (origin) {
      const v = verification(db, origin, trust);
      if (v?.job !== id) return false;
      negative = v.state === 'failed' && v.test?.status === 'failed';
      if (!negative && v.state !== 'passed') return false;
    } else verification(db, id, trust);
    const proofs = proofSnapshot(db, id, negative).facts.proofs;
    const observed = new Set(proofs.map((e) => e.operation));
    return (
      keys.length === proofs.length &&
      observed.size === keys.length &&
      keys.every((k) => typeof k === 'string' && k.length > 0 && observed.has(k))
    );
  } catch {
    // Missing / incoherent records cannot attest to completion. Do not probe the backend.
    return false;
  }
}

export function operationEvidence(db: Journal, id: string, trust: number) {
  const keys = db
    .list<{ id: string; operation: string }>('operation')
    .filter((o) => o.id === id)
    .map((o) => o.operation);
  return { count: keys.length, paired: complete(db, id, keys, trust) };
}

export function verification(db: Journal, run: string, trust: number) {
  const job = db.get<string>('verification', run);
  requireThat(job === db.latestRecheck(run), 'REVIEW');
  if (job === undefined) return null;
  const ref = db.need<Recheck>('recheck', job),
    r = db.need<ProductRun>('run', job);
  requireThat(ref.trust === trust && ref.run === run, 'DENIED');
  requireThat(
    r.id === job &&
      r.mode === 'build' &&
      db.need<{ trust: number }>('binding', job).trust === trust &&
      r.project === db.project &&
      r.session === db.need<ProductRun>('run', run).session,
    'REVIEW',
  );
  const seal = db.get<string>('verification-seal', job);
  const negative = r.state === 'failed' && r.reason === 'TEST_FAILED';
  if (r.state !== 'completed' && !negative) {
    requireThat(seal === undefined && !db.get('execution-evidence', job), 'REVIEW');
    return { job, candidate: ref.candidate, state: r.state, digest: null };
  }
  const original = recentReviews(db, trust, run)[0];
  const source = proofSnapshot(db, run);
  const result = proofSnapshot(db, job, negative);
  const { facts, spec } = result;
  requireThat(
    (!negative && ref.evidenceVersion === undefined && seal === undefined) ||
      (ref.evidenceVersion === 1 && seal === attest(db, job, ref, source, result)),
    'REVIEW',
  );
  requireThat(
    original &&
      original.decision.candidate === ref.candidate &&
      original.decision.base === source.spec.base &&
      source.candidate === ref.candidate &&
      policy(source.spec) === ref.policy &&
      result.candidate === ref.candidate &&
      spec.base === ref.candidate &&
      facts.proofs.length === 1 &&
      spec.verification === run &&
      policy(spec) === ref.policy,
    'REVIEW',
  );
  if (result.failure)
    return { job, candidate: ref.candidate, state: 'failed', test: result.failure, digest: null };
  const review = recentReviews(db, trust, job)[0];
  const test = review?.tests.at(-1);
  requireThat(
    review &&
      review.tests.length === 1 &&
      review.decision.evidence.length === 1 &&
      review.decision.evidence[0] === test?.operation &&
      review.decision.base === ref.candidate &&
      review.decision.candidate === ref.candidate &&
      review.changes.length === 0 &&
      test?.status === 'passed' &&
      test.exit === 0 &&
      facts.proofs[0]?.operation === test.operation,
    'REVIEW',
  );
  return { job, candidate: ref.candidate, state: 'passed', test, digest: digest([ref, job, test, facts]) };
}
export function verifyCandidate(
  db: Journal,
  p: ProductProject,
  source: string,
  candidate: string,
  key: string,
  enqueue: (input: ProductInput, check: Recheck) => ProductRun,
) {
  const original = recentReviews(db, p.revision).find((r) => r.decision.id === source);
  const r = db.need<ProductRun>('run', source);
  requireThat(
    original?.changes.length && original.decision.candidate === candidate && r.state === 'completed',
    'REVIEW',
  );
  requireThat(
    !db.get('recheck', source) && db.get<{ state: string }>('applied', source)?.state !== 'applied',
    'CONFLICT',
  );
  const prior = verification(db, source, p.revision);
  requireThat(!prior || ['completed', 'failed', 'cancelled', 'passed'].includes(prior.state), 'REVIEW');
  const spec = db.need<{ spec: VerificationSpec }>('disclosure', source).spec;
  requireThat(
    spec.workspaceRevision === db.need('workspace', 'revision') && spec.base === original.decision.base,
    'CONFLICT',
  );
  const files = db.need<{ files: FileEntry[] }>('candidate', source).files;
  requireThat(treeDigest(files) === candidate, 'REVIEW');
  return enqueue(
    { mode: 'build', project: p.id, key, session: r.session, text: 'Verify fixed candidate ' + candidate },
    { run: source, trust: p.revision, candidate, policy: policy(spec), evidenceVersion: 1 },
  );
}
// A fixed control program for the Runtime. Its only request is the pinned CP12 suite.
// No model service, inference budget, tool arguments or replacement bytes come from the page.
export function suiteController(model: string): ModelSource {
  let stage = 0;
  return {
    model,
    async *stream(req, signal) {
      requireThat(!signal.aborted && stage < 3, 'DENIED');
      const step = stage++;
      if (step === 0) {
        requireThat(!req.tools.length, 'DENIED');
        yield {
          kind: 'text',
          text: JSON.stringify([
            {
              local: 'repair',
              profile: 'developer',
              objective: 'Verify pinned candidate with unit',
              criteria: 'pass unit',
              requires: [],
            },
          ]),
        };
      } else if (step === 1) {
        requireThat(
          req.tools.some((t) => t.name === 'test'),
          'DENIED',
        );
        yield { kind: 'call', id: 'verify', name: 'test', index: 0, arguments: '{"suite":"unit"}' };
      } else {
        requireThat(
          req.messages.some((m) => m.role === 'tool'),
          'REVIEW',
        );
        yield {
          kind: 'text',
          text: JSON.stringify({
            summary: 'Inspect the independent suite receipt',
            remaining: [],
            requests: [],
            artifacts: [],
            risks: [],
          }),
        };
      }
      yield { kind: 'end', finish: step === 1 ? 'tool_calls' : 'stop' };
      yield { kind: 'usage', usage: { input: 0, output: 0, cached: 0, reasoning: 0 } };
      yield { kind: 'done' };
    },
  };
}

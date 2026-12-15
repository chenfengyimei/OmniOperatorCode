import { type FileEntry, treeDigest } from '@omnioperator/cp-core';
import {
  validate,
  type ProductInput,
  type ProductProject,
  type ProductRun,
} from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { bindingOf, type ExecutionRef } from '@omnioperator/protocols/isolation-v4';
import type { ModelSource } from '@omnioperator/rt-gateway';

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

import { recentReviews } from './review.js';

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
export function proofSnapshot(db: Journal, id: string) {
  const ticket = validate('pd12', db.need('approval', id));
  const { ref, binding } = db.need<{ ref: ExecutionRef; binding: string }>('execution-ref', id);
  const { spec } = db.need<{ spec: VerificationSpec }>('disclosure', id);
  const facts = db.need<{ binding: string; proofs: { operation: string; result: string; stop: string }[] }>(
    'execution-evidence',
    id,
  );
  const bridge = spec.bridge ? db.need<{ binding: string; digest: string }>('bridge-stop', id) : null;
  const candidate = db.need<{ files: FileEntry[]; base: string; report: { candidate: string } }>(
    'candidate',
    id,
  );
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
  return {
    facts,
    spec,
    candidate: candidate.report.candidate,
    seal: digest([db.project, id, binding, ticket, spec, facts, bridge, candidate, db.need('review', id)]),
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
export function sealVerification(db: Journal, job: string, ref: Recheck) {
  if (ref.evidenceVersion === 1)
    db.put(
      'verification-seal',
      job,
      attest(db, job, ref, proofSnapshot(db, ref.run), proofSnapshot(db, job)),
    );
}
export function verification(db: Journal, run: string, trust: number) {
  const job = db.get<string>('verification', run);
  if (!job) return null;
  const ref = db.need<Recheck>('recheck', job),
    r = db.need<ProductRun>('run', job);
  requireThat(ref.trust === trust && ref.run === run, 'DENIED');
  if (r.state !== 'completed') return { job, candidate: ref.candidate, state: r.state, digest: null };
  const review = recentReviews(db, trust, job)[0];
  const original = recentReviews(db, trust, run)[0];
  const source = proofSnapshot(db, run);
  const result = proofSnapshot(db, job);
  const { facts, spec } = result;
  const seal = db.get<string>('verification-seal', job);
  requireThat(
    (ref.evidenceVersion === undefined && seal === undefined) ||
      (ref.evidenceVersion === 1 && seal === attest(db, job, ref, source, result)),
    'REVIEW',
  );
  const test = review?.tests.at(-1);
  requireThat(
    original &&
      original.decision.candidate === ref.candidate &&
      original.decision.base === source.spec.base &&
      source.candidate === ref.candidate &&
      policy(source.spec) === ref.policy &&
      r.project === db.project &&
      r.session === db.need<ProductRun>('run', run).session &&
      result.candidate === ref.candidate &&
      spec.base === ref.candidate &&
      review &&
      review.tests.length === 1 &&
      review.decision.evidence.length === 1 &&
      review.decision.evidence[0] === test?.operation &&
      review.decision.base === ref.candidate &&
      review.decision.candidate === ref.candidate &&
      review.changes.length === 0 &&
      test?.status === 'passed' &&
      test.exit === 0 &&
      facts.proofs.length === 1 &&
      facts.proofs[0]?.operation === test.operation &&
      spec.verification === run &&
      policy(spec) === ref.policy,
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

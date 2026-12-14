import { type FileEntry, treeDigest } from '@omnioperator/cp-core';
import type { ProductInput, ProductProject, ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import type { ModelSource } from '@omnioperator/rt-gateway';

type VerificationSpec = {
  configDigest: string;
  image: string;
  executableDigest: string;
  suite: unknown;
  testSelection?: unknown;
  bridge?: unknown;
  workspaceRevision: number;
  verification?: string;
  base: string;
};

import { recentReviews } from './review.js';

export type Recheck = { run: string; candidate: string; trust: number; policy: string };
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
export function verification(db: Journal, run: string, trust: number) {
  const job = db.get<string>('verification', run);
  if (!job) return null;
  const ref = db.need<Recheck>('recheck', job),
    r = db.need<ProductRun>('run', job);
  requireThat(ref.trust === trust && ref.run === run, 'DENIED');
  if (r.state !== 'completed') return { job, candidate: ref.candidate, state: r.state, digest: null };
  const review = recentReviews(db, trust, job)[0],
    spec = db.need<{ spec: VerificationSpec }>('disclosure', job).spec;
  const facts = db.need<{ proofs: { operation: string; stop: string; result: string }[] }>(
    'execution-evidence',
    job,
  );
  const test = review?.tests.at(-1);
  requireThat(
    review &&
      review.decision.base === ref.candidate &&
      review.decision.candidate === ref.candidate &&
      review.changes.length === 0 &&
      test?.status === 'passed' &&
      test.exit === 0 &&
      facts.proofs.length === 1 &&
      facts.proofs[0]?.operation === test.operation &&
      spec.verification === run &&
      policy(spec) === ref.policy &&
      (!spec.bridge || db.get('bridge-stop', job)),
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
    { run: source, trust: p.revision, candidate, policy: policy(spec) },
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

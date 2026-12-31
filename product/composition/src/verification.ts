import { type FileEntry, treeDigest } from '@omnioperator/cp-core';
import {
  type ProductInput,
  type ProductProject,
  type ProductRun,
  validate,
} from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { approvalDigest } from './turn-approval.js';
import { bindingOf, type ExecutionRef } from '@omnioperator/protocols/isolation-v4';
import type { ModelSource } from '@omnioperator/rt-gateway';
import {
  type ExecutionObservation,
  matchObservations,
  observationReport,
  type ObservationScope,
} from './execution-receipts.js';
import { nodeTestAnswer, nodeTestRequest } from './fixed-probes.js';
import type { BuildTarget } from './build-target.js';
import { type DiagnosticShell, isDigest } from './diagnostics.js';
import { candidateFacts, evidencePageSize, recentBuilds, recentReviews, type Suite } from './review.js';
import {
  type CandidateReport,
  type Issued,
  indexReceipts,
  matchReport,
  type StopProof,
} from './worker-receipts.js';

type VerificationSpec = ObservationScope & {
  files: string[];
  project: string;
  target?: BuildTarget;
  diagnostic?: DiagnosticShell;
  extras?: string[];
  direct?: true;
  configDigest: string;
  image: string;
  executableDigest: string;
  suite: unknown;
  testSelection?: unknown;
  regression?: import('./build-files.js').Regression;
  scriptInputs?: number[];
  bridge?: unknown;
  workspaceRevision: number;
  manifest: string;
  verification?: string;
  base: string;
};

export type FailedTest = { operation: string; status: 'failed'; exit: number };

export type Recheck = {
  run: string;
  candidate: string;
  trust: number;
  policy: string;
  evidenceVersion?: 1;
  sourceSeal?: string;
};

export function clearProofs(db: Journal, id: string) {
  db.remove('observation-seal', id);
  db.remove('verification-seal', id);
  db.remove('build-seal', id);
  db.remove('stopped-seal', id);
  const ref = db.get<Recheck>('recheck', id);
  if (ref?.sourceSeal !== undefined) {
    const { sourceSeal: _, ...link } = ref;
    db.put('recheck', id, link);
  }
}

export function policy(spec: VerificationSpec) {
  return digest([
    spec.configDigest,
    spec.image,
    spec.executableDigest,
    spec.suite,
    spec.testSelection ?? null,
    spec.bridge ?? null,
    spec.workspaceRevision,
    ...(spec.direct ? ['work'] : []),
    ...(spec.target ? [spec.target] : []),
    ...(spec.regression ? [spec.regression] : []),
    ...(spec.scriptInputs?.length ? [['script-inputs-v1', spec.scriptInputs]] : []),
  ]);
}
// Keep the historical reference and authorization. Never rebind an old
// operation to credentials, a boot generation or a guest from this process.
function linkedReceipts(db: Journal, id: string) {
  const ticket = validate('pd12', db.need('approval', id));
  const { ref, binding } = db.need<{ ref: ExecutionRef; binding: string }>('execution-ref', id);
  const { spec } = db.need<{ spec: VerificationSpec }>('disclosure', id);
  const facts = db.need<{ binding: string; proofs: StopProof[]; observations?: ExecutionObservation[] }>(
    'execution-evidence',
    id,
  );
  const bridge = spec.bridge ? db.need<{ binding: string; digest: string }>('bridge-stop', id) : null;
  const expected = bindingOf(ref);
  requireThat(
    expected.ok &&
      db.need<BuildBinding>('binding', id).direct === spec.direct &&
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
      (!spec.bridge || (bridge?.binding === binding && isDigest(bridge.digest))),
    'REVIEW',
  );
  const ops = db.list<Issued>('operation').filter((o) => o.id === id);
  const receipts = indexReceipts(id, ops, facts.proofs);
  return { ticket, binding, spec, facts, bridge, ops, receipts };
}

// A completed observation attests to the recorded exits only. It can
// never be presented to the review, independent recheck or delivery path.
export function observationSnapshot(db: Journal, id: string, trust: number) {
  const { ticket, binding, spec, facts, bridge, ops, receipts } = linkedReceipts(db, id);
  const scope = db.need<BuildBinding>('binding', id);
  const { prompt } = db.need<{ prompt: string }>('disclosure', id);
  requireThat(
    spec.project === db.project &&
      typeof prompt === 'string' &&
      scope.trust === trust &&
      !db.get('candidate', id) &&
      !db.get('review', id) &&
      !db.get('recheck', id) &&
      !db.get('build-seal', id),
    'REVIEW',
  );
  const observations = matchObservations(spec, receipts, facts.observations);
  return {
    spec,
    observations,
    seal: digest([
      db.project,
      id,
      scope,
      ticket,
      binding,
      spec,
      prompt,
      facts,
      bridge,
      ops.toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    ]),
  };
}
function observationSeal(
  db: Journal,
  run: ProductRun,
  trust: number,
  proof = observationSnapshot(db, run.id, trust),
) {
  requireThat(
    run.project === db.project && run.state === 'completed' && run.mode === 'build' && run.answer,
    'REVIEW',
  );
  return digest([run.id, run.session, run.key, run.answer, proof.seal]);
}
// Undefined is an ordinary development task. Null means that an observation
// is pending or cannot be attested. Never inherit its raw model report.
export function observationView(db: Journal, run: ProductRun, trust: number, request: string) {
  if (run.mode !== 'build') return;
  const seal = db.get<string>('observation-seal', run.id);
  if (!seal && !db.get<{ spec?: ObservationScope }>('disclosure', run.id)?.spec?.commandOnly) return;
  if (!seal || run.state !== 'completed' || !run.answer) return null;
  try {
    const proof = observationSnapshot(db, run.id, trust);
    if (seal !== observationSeal(db, run, trust, proof)) return null;
    const { passed, status } = observationReport(proof.spec, proof.observations, request);
    // Older signed answers may contain a success claim after a failed probe.
    // Keep the original seal intact and derive the visible text from exits.
    const answer =
      proof.spec.commandOnly === 'command' && proof.observations.length === 1 && nodeTestRequest(request)
        ? nodeTestAnswer(run.answer, proof.observations[0]?.exit ?? null, status)
        : passed
          ? run.answer
          : status;
    return { spec: proof.spec, observations: proof.observations, answer };
  } catch {
    return null;
  }
}
export function sealObservation(
  db: Journal,
  run: ProductRun,
  trust: number,
  model: Parameters<typeof approvalDigest>[2],
) {
  const { prompt, spec } = db.need<{ prompt: string; spec: VerificationSpec }>('disclosure', run.id);
  const ticket = validate('pd12', db.need('approval', run.id));
  // Re-check the actual approved input while the original model binding
  // is still live. Historical reads must survive a later model switch.
  requireThat(
    !db.get('observation-seal', run.id) && ticket.digest === approvalDigest(run, prompt, model, trust, spec),
    'REVIEW',
  );
  db.put('observation-seal', run.id, observationSeal(db, run, trust));
}

// A stopped attempt can prove its individual tool results without proving
// a deliverable. This seal is never accepted by buildEvidence or verification.
function stoppedDigest(db: Journal, run: ProductRun, trust: number) {
  const { ticket, binding, spec, facts, bridge, ops } = linkedReceipts(db, run.id);
  const scope = db.need<BuildBinding>('binding', run.id);
  requireThat(
    run.project === db.project &&
      run.mode === 'build' &&
      !spec.verification &&
      scope.trust === trust &&
      !db.get('recheck', run.id) &&
      !db.get('build-seal', run.id),
    'REVIEW',
  );
  return digest([
    run.project,
    run.id,
    run.session,
    run.key,
    run.reason,
    scope,
    ticket,
    binding,
    spec,
    facts,
    bridge,
    ops.toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
  ]);
}
export function sealStopped(db: Journal, run: ProductRun, trust: number) {
  requireThat(
    run.state === 'failed' &&
      [
        'PLAN_REJECTED',
        'NO_CHANGE',
        'NO_PROGRESS',
        'BUDGET',
        'REQUEST_LIMIT',
        'TARGET_MISMATCH',
        'TARGET_CONTENT',
      ].includes(run.reason ?? ''),
    'REVIEW',
  );
  db.put('stopped-seal', run.id, stoppedDigest(db, run, trust));
}
export function proofSnapshot(db: Journal, id: string, negative = false) {
  const { ticket, binding, spec, facts, bridge, ops, receipts } = linkedReceipts(db, id);
  requireThat(!spec.commandOnly && !facts.observations, 'REVIEW');
  const candidate = db.need<{
    files: FileEntry[];
    base: string;
    report: CandidateReport;
  }>('candidate', id);
  requireThat(
    candidate.base === spec.base &&
      treeDigest(candidate.files) === candidate.report.candidate &&
      facts.proofs.length > 0,
    'REVIEW',
  );
  let failure: FailedTest | undefined;
  if (negative) {
    if (
      !spec.verification ||
      db.get('review', id) ||
      candidate.report.candidate !== spec.base ||
      candidate.report.operations.length !== 1 ||
      facts.proofs.length !== 1
    )
      throw Error('REVIEW');
    const op = candidate.report.operations[0];
    if (op?.kind !== 'test' || !op.test) throw Error('REVIEW');
    const test = op.test;
    const exit = test.exit;
    if (
      test.candidate !== spec.base ||
      test.status !== 'failed' ||
      typeof exit !== 'number' ||
      !Number.isSafeInteger(exit) ||
      exit <= 0 ||
      exit > 255
    )
      throw Error('REVIEW');
    const failed: FailedTest = { operation: op.operationId, status: 'failed', exit };
    failure = failed;
    matchReport(receipts, candidate.report, [failed], spec);
    const record = db.need<Issued>('operation', op.key);
    requireThat(record.id === id && record.key === op.key && record.operation === op.operationId, 'REVIEW');
  } else {
    const { payload, seal } = db.need<{
      payload: { decision: unknown; priorEvidence?: string[][]; tests: Suite[] };
      seal: string;
    }>('review', id);
    matchReport(receipts, candidate.report, payload.tests, spec);
    const d = validate('pd19', payload.decision);
    const evidence = [
      ...(payload.priorEvidence ?? []).flatMap((page) => {
        requireThat(page.length === evidencePageSize, 'REVIEW');
        return validate('pd19', { ...d, evidence: page }).evidence;
      }),
      ...d.evidence,
    ];
    requireThat(
      seal === digest(payload) &&
        d.id === id &&
        d.project === db.project &&
        d.base === spec.base &&
        d.candidate === candidate.report.candidate &&
        evidence.length === receipts.size &&
        new Set(evidence).size === receipts.size &&
        evidence.every((op) => receipts.has(op)),
      'REVIEW',
    );
  }
  return {
    facts,
    spec,
    failure,
    ops,
    candidate: candidate.report.candidate,
    operations: candidate.report.operations,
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

// Original builds used to have no independent digest until their first
// successful recheck. Commit this one with the completion, never on read.
type BuildBinding = { direct?: true; trust: number; model: number; proofVersion?: 1 };
function buildDigest(run: ProductRun, binding: BuildBinding, proof: ReturnType<typeof proofSnapshot>) {
  // Include the auxiliary operations (e.g. Skill and MCP), which are outside
  // the primary tool report. Row order is not part of an operation's identity.
  const ops = proof.ops.toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return digest([run.project, run.id, run.session, run.key, binding, proof.seal, ops]);
}
export function sealBuild(db: Journal, run: ProductRun) {
  const binding = db.need<BuildBinding>('binding', run.id);
  const proof = proofSnapshot(db, run.id);
  const { payload } = db.need<{ payload: { changes: unknown[] } }>('review', run.id);
  const last = proof.operations.at(-1);
  requireThat(
    run.project === db.project &&
      run.state === 'completed' &&
      run.mode === 'build' &&
      run.answer === 'Verified isolated candidate ' + proof.candidate &&
      !proof.spec.verification &&
      !candidateFacts(db, run.id).mismatch &&
      proof.candidate !== proof.spec.base &&
      payload.changes.length > 0 &&
      proof.operations.some((op) => op.kind === 'edit') &&
      last?.kind === 'test' &&
      last.test?.candidate === proof.candidate &&
      last.test.status === 'passed' &&
      last.test.exit === 0 &&
      binding.proofVersion === undefined &&
      !db.get('build-seal', run.id),
    'REVIEW',
  );
  const marked = { ...binding, proofVersion: 1 as const };
  db.put('binding', run.id, marked);
  db.put('build-seal', run.id, buildDigest(run, marked, proof));
}

function originalSnapshot(db: Journal, id: string, trust: number) {
  const source = proofSnapshot(db, id);
  const run = db.need<ProductRun>('run', id);
  const binding = db.need<BuildBinding>('binding', id);
  const stored = db.get<string>('build-seal', id);
  const legacy = binding.proofVersion === undefined && stored === undefined;
  requireThat(
    run.id === id &&
      run.project === db.project &&
      run.mode === 'build' &&
      run.state === 'completed' &&
      run.answer === 'Verified isolated candidate ' + source.candidate &&
      !source.spec.verification &&
      binding.trust === trust &&
      (legacy || (binding.proofVersion === 1 && stored === buildDigest(run, binding, source))),
    'REVIEW',
  );
  return { ...source, legacy, sourceSeal: stored ?? source.seal };
}

// Unsealed historical originals remain readable. Only a previously sealed
// independent recheck can still corroborate their original receipts.
export function buildEvidence(
  db: Journal,
  id: string,
  trust: number,
  prior: ReturnType<typeof verification>,
) {
  try {
    const source = originalSnapshot(db, id, trust);
    if (
      source.legacy &&
      !(
        prior &&
        (prior.state === 'passed' || prior.test?.status === 'failed') &&
        db.need<Recheck>('recheck', prior.job).evidenceVersion === 1
      )
    )
      return null;
    return source.sourceSeal;
  } catch {
    return null;
  }
}
function checkSource(db: Journal, ref: Recheck) {
  const source = originalSnapshot(db, ref.run, ref.trust);
  requireThat(
    source.candidate === ref.candidate &&
      policy(source.spec) === ref.policy &&
      (ref.sourceSeal === undefined ? source.legacy : ref.sourceSeal === source.sourceSeal),
    'REVIEW',
  );
  return source;
}

// An old completed recheck can be read using its historical seal. A pending
// one cannot acquire a source binding from whatever happens to be on disk now.
export function pendingRecheck(db: Journal, job: string, trust: number) {
  const ref = db.get<Recheck>('recheck', job);
  const disclosed = db.get<{ spec?: VerificationSpec }>('disclosure', job);
  if (!ref) {
    requireThat(disclosed?.spec?.verification === undefined, 'REVIEW');
    return;
  }
  requireThat(
    ref.sourceSeal &&
      ref.evidenceVersion === 1 &&
      ref.trust === trust &&
      (!disclosed || disclosed.spec?.verification === ref.run) &&
      db.get('verification', ref.run) === job &&
      db.latestRecheck(ref.run) === job,
    'REVIEW',
  );
  checkSource(db, ref);
  return ref;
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
    db.put('verification-seal', job, attest(db, job, ref, checkSource(db, ref), result));
  }
}
// Receipt validation lives in proofSnapshot for both reads and writes.
export function operationEvidence(db: Journal, id: string, trust: number) {
  const count = db.list<{ id: string }>('operation').filter((o) => o.id === id).length;
  let paired = false;
  try {
    const observation = db.get<string>('observation-seal', id);
    if (observation) {
      const run = db.need<ProductRun>('run', id);
      return { count, paired: run.id === id && observation === observationSeal(db, run, trust) };
    }
    const stopped = db.get<string>('stopped-seal', id);
    if (stopped) {
      const run = db.need<ProductRun>('run', id);
      return {
        count,
        paired: run.id === id && run.state === 'failed' && stopped === stoppedDigest(db, run, trust),
      };
    }
    const check = db.get<Recheck>('recheck', id);
    const prior = verification(db, check?.run ?? id, trust);
    paired = check
      ? check.evidenceVersion === 1 &&
        prior?.job === id &&
        (prior.state === 'passed' || prior.test?.status === 'failed')
      : !!buildEvidence(db, id, trust, prior);
  } catch {
    // A damaged or incomplete pair cannot attest to completion.
  }
  return { count, paired };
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
  const source = checkSource(db, ref);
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
  const original = recentBuilds(db, p.revision).find((r) => r.decision.id === source);
  const r = db.need<ProductRun>('run', source);
  requireThat(
    original?.changes.length && original.decision.candidate === candidate && r.state === 'completed',
    'REVIEW',
  );
  requireThat(db.get<{ state: string }>('applied', source)?.state !== 'applied', 'CONFLICT');
  const prior = verification(db, source, p.revision);
  const latest = db.latestRecheck(source);
  const latestRef = latest ? db.get<Recheck>('recheck', latest) : undefined;
  // A legacy candidate may only be reused through the seal already attached
  // to its in-flight recheck. New legacy rechecks remain refused.
  const sourceSeal = buildEvidence(db, source, p.revision, prior) ?? latestRef?.sourceSeal;
  requireThat(sourceSeal, 'REVIEW');
  requireThat(!candidateFacts(db, source).mismatch, 'DENIED');
  const spec = db.need<{ spec: VerificationSpec }>('disclosure', source).spec;
  requireThat(
    spec.workspaceRevision === db.need('workspace', 'revision') && spec.base === original.decision.base,
    'CONFLICT',
  );
  const files = db.need<{ files: FileEntry[] }>('candidate', source).files;
  requireThat(treeDigest(files) === candidate, 'REVIEW');

  // A recheck is a read-only attestation of one immutable candidate. The
  // browser can resend the same command after a refresh or a lost response,
  // so return the latest matching job instead of starting another identical
  // worker run. Unknown or mismatched history remains blocked.
  if (latest) {
    const ref = db.need<Recheck>('recheck', latest);
    const existing = db.need<ProductRun>('run', latest);
    requireThat(
      ref.run === source &&
        ref.trust === p.revision &&
        ref.candidate === candidate &&
        ref.policy === policy(spec) &&
        ref.evidenceVersion === 1 &&
        ref.sourceSeal === sourceSeal &&
        existing.project === p.id &&
        existing.mode === 'build' &&
        existing.session === r.session,
      'CONFLICT',
    );
    // Keep one in-flight or settled proof per candidate. A cancelled worker
    // or a provider-side failure has no usable evidence, so a deliberate
    // retry may replace that terminal pointer with a fresh recheck. Unknown
    // review state remains blocked and is never duplicated automatically.
    if (
      ['queued', 'approval', 'running', 'completed'].includes(existing.state) ||
      (existing.state === 'failed' && existing.reason === 'TEST_FAILED')
    )
      return existing;
  }
  requireThat(!prior || ['completed', 'failed', 'cancelled', 'passed'].includes(prior.state), 'REVIEW');
  return enqueue(
    { mode: 'build', project: p.id, key, session: r.session, text: 'Verify fixed candidate ' + candidate },
    { run: source, trust: p.revision, candidate, policy: policy(spec), evidenceVersion: 1, sourceSeal },
  );
}
// A fixed control program for the Runtime. Its only request is the pinned CP12 suite.
// No model service, inference budget, tool arguments or replacement bytes come from the page.
export function suiteController(model: string, direct = false): ModelSource {
  let stage = direct ? 1 : 0;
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

import { createExtensionHost } from '@omnioperator/ex-core';
import { validate as ex, type ExtensionPolicy } from '@omnioperator/ex-contracts';
import { manifest as git, assessCandidate } from '@omnioperator/git-governance';
import { manifest as tests, evaluate, assessReview, type Context } from '@omnioperator/test-governance';
import { hash, must } from '@omnioperator/cp-core';
import { createCodingHost, type Options } from '@omnioperator/engineering-host';
import {
  validate,
  type Delivery,
  type TestPlan,
  type ChangeSet,
  type TestEvidence,
  type ReviewFinding,
  type TestSuite,
} from '@omnioperator/cp-contracts';
import { runtimeAdapter, type HostConfig } from '@omnioperator/owa-adapters';
import { validate as ow } from '@omnioperator/ow-contracts';

const packages = [ow('ow17', git), ow('ow17', tests)];
const tools = ['read', 'edit', 'test'];
export function codingManifest() {
  const version = '1.0.0';
  return ex('ex01', {
    id: 'coding',
    kind: 'builtin',
    version,
    isolation: 'trusted',
    dependencies: [],
    content: hash([packages, tools]),
    schemaDigest: hash(['cp', '1.0.0', 'rt-adapters/coding-v2']),
    permissions: tools.slice(),
    contributions: [
      ...tools.map((name) => ({ kind: 'tool', name, version })),
      ...packages.map((d) => ({ kind: 'domain', name: d.id, version })),
    ],
  });
}
type Job = ReturnType<typeof createCodingHost>;
export interface DeliveryInput {
  delivery: Delivery;
  context: Context;
  plan: TestPlan;
  suites: TestSuite[];
  history: TestEvidence[];
  findings: ReviewFinding[];
  changes: ChangeSet[];
}
/** Computed from the trusted project journal before accepting a delivery projection. */
export function deliveryBasis(input: DeliveryInput) {
  const { delivery, context, plan, suites, history, findings, changes } = input;
  return hash([
    delivery.goal,
    delivery.revision,
    delivery.risks,
    context,
    plan,
    ...[suites, history, findings, changes].map((rows) => hash(rows.map((row) => hash(row)))),
  ]);
}
export interface Authority {
  basis: string;
  candidate: string;
  assignment: string;
  base: string;
  paths: string[];
  remaining: number;
  verified: (id: string) => boolean;
  trusted: (r: TestEvidence) => boolean;
}
export function reviewDelivery(raw: DeliveryInput, authority: Authority, now: number) {
  const d = validate('cp24', raw.delivery),
    ctx = structuredClone(raw.context);
  must(
    d.state === 'review' &&
      deliveryBasis(raw) === authority.basis &&
      new Set(d.reviews).size === d.reviews.length &&
      new Set(d.tests).size === d.tests.length &&
      d.candidate === authority.candidate &&
      raw.plan.candidate === d.candidate &&
      authority.remaining === 0,
    'BLOCKED',
  );
  must(raw.changes.length === d.changes.length && new Set(d.changes).size === d.changes.length);
  for (const id of d.changes) {
    const change = raw.changes.find((c) => c.id === id);
    must(change?.candidate === d.candidate);
    assessCandidate(
      change,
      { actor: ctx.producer, assignment: authority.assignment, base: authority.base, paths: authority.paths },
      authority.verified,
    );
  }
  const evidence = evaluate(raw.plan, raw.suites, raw.history, ctx, now, authority.trusted);
  const review = assessReview(d.candidate, ctx.producer, raw.findings, authority.verified);
  must(
    evidence.evidence.every((id) => d.tests.includes(id)) &&
      d.tests.every((id) => evidence.evidence.includes(id)),
  );
  must(
    raw.findings.every((f) => d.reviews.includes(f.id)) &&
      d.reviews.every((id) => raw.findings.some((f) => f.id === id)),
  );
  return {
    accepted: evidence.accepted && review.accepted,
    digest: hash(d),
    issues: [...evidence.issues, ...review.blockers],
  };
}
export function activateCodingPack(
  policy: ExtensionPolicy,
  now: () => number,
  authorized: (digest: string) => boolean,
  release: () => Promise<void>,
) {
  const p = ex('ex08', policy),
    manifest = codingManifest(),
    stamp = hash(manifest);
  const host = createExtensionHost(p, now, (m) => hash(m) === stamp && authorized(stamp), release);
  host.registerPackage(manifest);
  const life = host.enablePackage(manifest.id);
  const jobs = new Map<string, Job>();
  let accepting = true;
  function assertOpen() {
    must(accepting && p.expires > now() && authorized(stamp), 'CLOSED');
  }
  function attach(input: Options) {
    assertOpen();
    const scope = structuredClone(input.scope);
    must(
      scope.project === p.project &&
        scope.tools.every((k) => tools.includes(k)) &&
        !jobs.has(scope.assignment) &&
        input.ledger,
      'DENIED',
    );
    const current = input.current;
    const job = createCodingHost({
      ...input,
      scope,
      current: () => {
        assertOpen();
        return current();
      },
    });
    jobs.set(scope.assignment, job);
    return job;
  }
  function job(id: string) {
    assertOpen();
    const j = jobs.get(id);
    must(j, 'NOT_FOUND');
    return j;
  }
  function client(assignment: string) {
    job(assignment);
    return Object.freeze({
      describe() {
        job(assignment);
        return host.listContributions();
      },
      inspect() {
        return job(assignment).inspect();
      },
      report() {
        const j = job(assignment),
          c = j.candidate();
        return { candidate: c.digest, revision: c.revision, operations: j.facts() };
      },
    });
  }
  function assemble(
    config: Parameters<typeof runtimeAdapter>[0],
    resolve: (id: string, profile: string, workspace: string) => { agent: HostConfig; engineering?: Options },
  ) {
    assertOpen();
    return runtimeAdapter(config, (id, profile, workspace) => {
      assertOpen();
      const { agent, engineering } = resolve(id, profile, workspace);
      must(
        agent.id === id &&
          agent.identity.spaceId === p.project &&
          !agent.bindings.length &&
          !agent.config.definition.tools.length,
      );
      if (profile === 'main') {
        must(!engineering);
        return agent;
      }
      must(
        engineering &&
          engineering.scope.assignment === id &&
          engineering.scope.workspace === workspace &&
          hash(engineering.subject) === hash(agent.identity),
      );
      const bindings = attach(engineering).bindings;
      const definition = { ...agent.config.definition, tools: bindings.map((b) => b.spec.name) };
      return { ...agent, config: { ...agent.config, definition }, bindings };
    });
  }
  return Object.freeze({
    generation: life.generation,
    domains: () => {
      assertOpen();
      return structuredClone(packages);
    },
    client,
    attach,
    assemble,
    async close() {
      if (!accepting) return;
      must(
        [...jobs.values()].every((j) => !j.inspect().pending.length),
        'BLOCKED',
      );
      accepting = false;
      await host.disablePackage(manifest.id);
      host.unloadPackage(manifest.id);
      jobs.clear();
    },
  });
}

import { test, expect } from 'vitest';
import { discover, selectTests, evaluate, fingerprint, assessReview } from '@omnioperator/test-governance';
import { reviewDelivery, deliveryBasis, type DeliveryInput } from '@omnioperator/coding-pack';
import { hash } from '@omnioperator/cp-core';
const modules = [
  { id: 'api', roots: ['api'], dependsOn: [] },
  { id: 'ui', roots: ['ui'], dependsOn: ['api'] },
  { id: 'doc', roots: ['doc'], dependsOn: [] },
];
const suites = modules.map((m) => ({
  id: m.id,
  framework: 'node',
  modules: [m.id],
  command: {
    program: 'node',
    cwd: '.',
    args: [m.id + '.test.cjs'],
    timeoutMs: 1500,
    environmentRefs: [],
    shell: false,
  },
}));
const ctx = {
  project: 'p',
  workspace: 'ws',
  producer: 'author',
  policy: 'p1',
  contract: 'v1',
  environment: 'i',
  validator: 'v',
  dependencies: 'd',
};
const d = hash('candidate');
const plan = selectTests(d, ['api/a.ts'], modules, suites);
test('reverse dependencies, global locks, missing coverage and discovery', () => {
  expect(discover(['a.test.js', 't_test.go', 'test_f.py', 'src/x.ts'])).toHaveLength(3);
  expect(plan.suites).toEqual(['api', 'ui']);
  expect(selectTests(d, ['pnpm-lock.yaml'], modules, suites).suites).toHaveLength(3);
  expect(() => selectTests(d, ['api/f'], modules, suites.slice(0, 1))).toThrow('MISSING_COVERAGE');
});
const rows = suites
  .filter((s) => s.id !== 'doc')
  .map((s) => ({
    id: s.id,
    candidate: d,
    author: 'reviewer',
    fingerprint: fingerprint(plan, s, ctx),
    suite: s.id,
    count: 1,
    result: 'passed' as const,
    expires: 5,
  }));
test('scope, provenance, mandatory tests, failure history and independent review', () => {
  const prior = rows[0];
  if (!prior) throw Error();
  expect(
    evaluate(plan, suites, [{ ...prior, result: 'failed', id: 'failed' }, ...rows], ctx, 1, () => true)
      .accepted,
  ).toBe(true);
  expect(
    evaluate(plan, suites, [...rows, { ...prior, id: 'other', candidate: hash('other') }], ctx, 1, () => true)
      .accepted,
  ).toBe(true);
  for (const diff of [
    { count: 0 },
    { author: 'author' },
    { candidate: hash('stale') },
    { expires: 1 },
    { result: 'skipped' as const },
    { result: 'unknown' as const },
  ]) {
    expect(
      evaluate(plan, suites, [...rows.slice(1), { ...prior, ...diff, id: 'new' }], ctx, 1, () => true)
        .accepted,
    ).toBe(false);
  }
  expect(evaluate(plan, suites, rows, { ...ctx, contract: 'v2' }, 1, () => true).accepted).toBe(false);
  expect(evaluate(plan, suites, rows, ctx, 1, () => false).accepted).toBe(false);
  const review = {
    id: 'check',
    candidate: d,
    author: 'reviewer',
    severity: 'high' as const,
    evidence: ['proof'],
    resolved: false,
  };
  expect(assessReview(d, 'author', [review], () => true).accepted).toBe(false);
  expect(assessReview(d, 'author', [{ ...review, resolved: true }], () => true).accepted).toBe(true);
});

test('delivery is bound to the trusted plan, ordered journal, actor, findings and goal revision', () => {
  const input: DeliveryInput = {
    delivery: {
      state: 'review',
      risks: [],
      goal: 'goal',
      revision: 1,
      candidate: d,
      changes: ['change'],
      tests: rows.map((v) => v.id),
      reviews: ['review'],
    },
    context: ctx,
    plan,
    suites,
    history: rows,
    findings: [
      {
        id: 'review',
        candidate: d,
        author: 'independent',
        severity: 'low',
        evidence: ['proof'],
        resolved: true,
      },
    ],
    changes: [
      {
        id: 'change',
        assignment: 'task',
        base: 'base',
        candidate: d,
        patch: hash('edit'),
        paths: ['api/a.ts'],
        operations: ['op'],
      },
    ],
  };
  const authority = {
    basis: deliveryBasis(input),
    candidate: d,
    assignment: 'task',
    base: 'base',
    paths: ['api'],
    remaining: 0,
    verified: (id: string) => ['proof', 'op'].includes(id),
    trusted: () => true,
  };
  expect(reviewDelivery(input, authority, 1).accepted).toBe(true);
  for (const forged of [
    { ...input, context: { ...ctx, producer: 'other' } },
    { ...input, findings: [] },
    { ...input, history: [...rows].reverse() },
    { ...input, plan: { ...plan, suites: ['api'] } },
    { ...input, delivery: { ...input.delivery, revision: 2 } },
  ])
    expect(() => reviewDelivery(forged, authority, 1)).toThrow('BLOCKED');
  expect(() => reviewDelivery(input, { ...authority, remaining: 1 }, 1)).toThrow('BLOCKED');
  expect(() => reviewDelivery(input, { ...authority, verified: () => false }, 1)).toThrow('STALE');
});

test('an unclassified change or shared lock must not silently skip a module with no tests', () => {
  expect(() => selectTests(d, ['pnpm-lock.yaml'], modules, suites.slice(0, 2))).toThrow('MISSING_COVERAGE');
  expect(() => selectTests(d, ['outside'], modules, suites.slice(1))).toThrow('MISSING_COVERAGE');
});

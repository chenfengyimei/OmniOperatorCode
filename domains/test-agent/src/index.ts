import {
  validate,
  type TestPlan,
  type TestSuite,
  type TestEvidence,
  type ReviewFinding,
} from '@omnioperator/cp-contracts';
import { hash, must, pathOf } from '@omnioperator/cp-core';
import { validate as ow } from '@omnioperator/ow-contracts';
export const manifest = ow('ow17', {
  id: 'tests',
  version: '1.0.0',
  mode: 'deterministic',
  state: 'registered',
  triggers: ['verify', 'changed'],
  capabilities: [],
  validators: ['suites', 'evidence', 'review'],
});
export function discover(paths: readonly string[]) {
  return paths
    .map(pathOf)
    .filter((p) =>
      /(^|\/)(test_[^/]+\.py|[^/]+_test\.(py|go)|[^/]+[.](test|spec)[.][cm]?[tj]sx?|[^/]+Test\.java|tests?\/[^/]+\.rs)$/.test(
        p,
      ),
    )
    .sort();
}
export interface Module {
  id: string;
  roots: string[];
  dependsOn: string[];
}
export function selectTests(
  candidate: string,
  changes: string[],
  modules: Module[],
  catalog: TestSuite[],
  required: string[] = [],
): TestPlan {
  const suites = catalog.map((s) => validate('cp20', s));
  const ids = new Set(modules.map((m) => m.id));
  must(
    changes.length &&
      ids.size === modules.length &&
      modules.every((m) => m.dependsOn.every((d) => ids.has(d))),
  );
  must(
    new Set(suites.map((s) => s.id)).size === suites.length &&
      suites.every((s) => s.modules.every((m) => ids.has(m))),
  );
  const affected = new Set<string>();
  let all = false;
  for (const path of changes.map(pathOf)) {
    const matched = modules.filter((m) =>
      m.roots.some((r) => path === pathOf(r) || path.startsWith(r + '/')),
    );
    if (!matched.length || /(\.lock|lock\.yaml|\.json|\.proto|\.graphql)$/.test(path)) all = true;
    for (const m of matched) affected.add(m.id);
  }
  if (all) for (const id of ids) affected.add(id);
  let changed = true;
  while (changed) {
    changed = false;
    for (const m of modules)
      if (!affected.has(m.id) && m.dependsOn.some((d) => affected.has(d))) {
        affected.add(m.id);
        changed = true;
      }
  }
  const selected = suites.filter(
    (s) => all || !s.modules.length || s.modules.some((m) => affected.has(m)) || required.includes(s.id),
  );
  must(selected.length && required.every((id) => selected.some((s) => s.id === id)), 'MISSING_TEST');
  must(
    [...affected].every((m) => selected.some((s) => !s.modules.length || s.modules.includes(m))),
    'MISSING_COVERAGE',
  );
  return validate('cp21', {
    candidate,
    level: all ? 'L4' : affected.size > 1 ? 'L3' : 'L2',
    suites: selected.map((s) => s.id).sort(),
    reasons: all ? ['shared-or-unknown-input'] : [...affected].sort(),
  });
}
export interface Context {
  project: string;
  workspace: string;
  producer: string;
  policy: string;
  contract: string;
  environment: string;
  validator: string;
  dependencies: string;
}
export function fingerprint(raw: TestPlan, suite: TestSuite, c: Context) {
  const p = validate('cp21', raw),
    s = validate('cp20', suite);
  must(p.suites.includes(s.id) && Object.values(c).every((v) => typeof v === 'string' && v.length > 0));
  return hash([p, s, c]);
}
/** Evidence is ordered by a trusted journal, never by the Worker. */
export function evaluate(
  raw: TestPlan,
  catalog: TestSuite[],
  history: TestEvidence[],
  ctx: Context,
  now: number,
  trust: (record: TestEvidence) => boolean,
) {
  const plan = validate('cp21', raw),
    issues = new Set<string>(),
    used: string[] = [];
  const ledger = history.map((r) => validate('cp22', r));
  must(
    Number.isSafeInteger(now) && now >= 0 && new Set(ledger.map((r) => r.id)).size === ledger.length,
    'CONFLICT',
  );
  must(plan.suites.length > 0 && new Set(plan.suites).size === plan.suites.length, 'MISSING_TEST');
  for (const name of plan.suites) {
    const matches = catalog.filter((s) => s.id === name);
    const suite = matches[0];
    must(suite && matches.length === 1, 'MISSING_TEST');
    const rows = ledger.filter((e) => e.suite === name && e.candidate === plan.candidate);
    const e = rows.at(-1);
    if (
      !e ||
      e.author === ctx.producer ||
      e.fingerprint !== fingerprint(plan, suite, ctx) ||
      e.expires <= now ||
      !trust(structuredClone(e))
    )
      issues.add(name + '/invalid');
    else if (!e.count || e.result !== 'passed') issues.add(name + '/' + (e.count ? e.result : 'empty'));
    else if (rows.some((v) => v.result === 'unknown')) issues.add(name + '/review');
    else used.push(e.id);
  }
  return {
    accepted: issues.size === 0,
    issues: [...issues],
    evidence: used,
    history: ledger.map((e) => e.id),
  };
}
export function assessReview(
  candidate: string,
  producer: string,
  findings: ReviewFinding[],
  evidence: (id: string) => boolean,
) {
  const rows = findings.map((f) => validate('cp23', f));
  must(new Set(rows.map((f) => f.id)).size === rows.length);
  const blocking = rows.filter(
    (r) =>
      r.author === producer ||
      r.candidate !== candidate ||
      !r.evidence.every(evidence) ||
      (!r.resolved && ['blocker', 'high'].includes(r.severity)),
  );
  return { accepted: !!rows.length && !blocking.length, blockers: blocking.map((r) => r.id) };
}

import { validate, type Domain, type Evidence, type Artifact } from '@omnioperator/ow-contracts';
export const manifest: Domain = {
  id: 'acceptance',
  version: '1.0.0',
  state: 'registered',
  mode: 'hybrid',
  triggers: ['verify'],
  capabilities: [],
  validators: ['evidence'],
};
export interface Requirement {
  inputs: string;
  policy: string;
  contract: string;
  environment: string;
  versions: Record<string, string>;
}
export function assess(input: Artifact, rows: Evidence[], need: Requirement, now: number) {
  const a = validate('ow21', input),
    issues = new Set<string>(),
    accepted: string[] = [];
  if (a.state !== 'published') issues.add('unavailable');
  const checks = Object.keys(need.versions);
  if (!checks.length) issues.add('missing-validator');
  for (const row of rows) {
    const e = validate('ow22', row);
    if (
      e.projectId !== a.projectId ||
      e.artifact !== a.id ||
      e.digest !== a.digest ||
      e.inputs !== need.inputs ||
      e.contract !== need.contract ||
      e.policy !== need.policy ||
      e.environment !== need.environment ||
      e.until <= now ||
      e.author === a.assignment ||
      e.state !== 'verified' ||
      need.versions[e.validator] !== e.version
    )
      issues.add('invalid-evidence');
    else accepted.push(e.id);
  }
  for (const name of checks)
    if (!rows.some((e) => accepted.includes(e.id) && e.validator === name)) issues.add('missing-' + name);
  return { accepted: !issues.size, issues: [...issues], evidence: accepted };
}

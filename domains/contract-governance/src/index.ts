import { validate, type Agreement, type Validation } from '@omnioperator/ar-contracts';
import type { Domain } from '@omnioperator/ow-contracts';
export const manifest: Domain = {
  id: 'contracts',
  version: '1.0.0',
  state: 'registered',
  mode: 'hybrid',
  triggers: ['change'],
  capabilities: [],
  validators: ['compatibility'],
};
export function assess(candidate: Agreement, results: Validation[]) {
  const a = validate('ar05', candidate);
  const findings = results.map((r) => validate('ar13', r));
  if (a.participants.length < 2 || !a.provider.length || !a.consumer.length || !a.sources.length)
    throw Error('OBLIGATIONS');
  if (findings.some((r) => r.contract !== a.id || r.version !== a.version)) throw Error('VERSION');
  const missing = a.checks.filter((name) => !findings.some((r) => r.validator === name));
  const breaking = findings.some((r) => r.result === 'breaking');
  const uncertain = missing.length || findings.some((r) => r.result === 'unknown');
  return {
    result: breaking ? 'breaking' : uncertain ? 'unknown' : 'compatible',
    migration: a.migration,
    missing,
    review: !!uncertain || breaking,
  } as const;
}

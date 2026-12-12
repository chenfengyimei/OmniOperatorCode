import type { Probe, Request } from './generated.js';
import { digest } from './json.js';
import { fail, type Result } from './result.js';

import { catalog } from './probe-catalog.js';
import { sealProbe, type ProbeScope } from './probe-scope.js';
/** Capture a bounded immutable set so interleaved K06 probes cannot borrow a later registration. */
export function sealSet(
  input: Probe,
  scope: Omit<ProbeScope, 'version' | 'binding'>,
  requests: readonly Request[],
): Result<Probe> {
  if (!requests.length || requests.length > 128) return fail('LIMIT');
  const keys = new Set<string>();
  for (const r of requests) {
    const fp = digest('p15.request.v3', r);
    if (
      !fp.ok ||
      r.targetId !== scope.targetId ||
      r.isolation !== 'isolated' ||
      r.capability.version !== '3.0.0' ||
      typeof r.args['binding'] !== 'string' ||
      !/^[0-9a-f]{64}$/.test(r.args['binding']) ||
      Object.keys(r.args).length !== 1 ||
      keys.has(fp.value)
    )
      return fail('ISOLATION');
    keys.add(fp.value);
  }
  const root = digest('p15.catalog.v3', [...keys].sort());
  if (!root.ok) return root;
  const proof = sealProbe(input, { ...scope, version: '2.0.0', binding: root.value });
  if (proof.ok) catalog.set(proof.value, keys);
  return proof;
}

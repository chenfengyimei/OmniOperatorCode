import { qualification } from '@omnioperator/execution/qualification-v1';
import type { ExecutionPlan } from '@omnioperator/execution';
import { fail, ok, type Reply, type Result } from '@omnioperator/protocols';
import { createDevelopmentKernel, type DevelopmentHost, type Guard } from './development-v1.js';
import type { IsolatedOptions } from './isolated.js';

export interface QualifiedDevelopmentHost extends DevelopmentHost {
  prepareQualification(binding: string): Reply<void>;
}

// Only the dedicated development host may warm its provider. The V1 host,
// the bound client and the mandatory submission probes stay unchanged.
export function createQualifiedDevelopmentKernel(
  input: IsolatedOptions,
  source: ExecutionPlan,
  allowed: Guard,
): Result<QualifiedDevelopmentHost> {
  if (typeof allowed !== 'function') return fail('DENIED');
  const link = qualification(allowed);
  const host = createDevelopmentKernel(input, source, link.guard);
  if (!host.ok) return host;
  const { kernel } = host.value;
  return ok(
    Object.freeze({
      ...host.value,
      async prepareQualification(binding: string): Reply<void> {
        if (!kernel.management().ok) return fail('CLOSED');
        const result = await link.prepareQualification(binding);
        return kernel.management().ok ? result : fail('CLOSED');
      },
    }),
  );
}

import { capture, type ExecutionPlan, type Descriptor } from '@omnioperator/execution';
import { fail, ok, type Result } from '@omnioperator/protocols';
import { createKernel, type Kernel, type Options } from './index.js';
import { select } from './profile.js';

export type { ExecutionPlan, Descriptor } from '@omnioperator/execution';
export type IsolatedOptions = Omit<Options, 'backend' | 'definitions' | 'plugins'>;
export interface IsolatedHost {
  readonly kernel: Kernel;
  descriptor(): Result<Descriptor>;
}

/** Explicit trusted entry. A process-local descriptor may be distributed as inert request data. */
export function createIsolatedKernel(input: IsolatedOptions, source: ExecutionPlan): Result<IsolatedHost> {
  try {
    const plan = capture(source);
    if (!plan.ok) return plan;
    const options: Options = { ...input };
    if ('backend' in options || 'definitions' in options || 'plugins' in options) return fail('DENIED');
    let descriptor: Descriptor | undefined;
    select(options, {
      plan: plan.value,
      ready(d) {
        descriptor = d;
      },
    });
    const kernel = createKernel(options);
    return ok(
      Object.freeze({
        kernel,
        descriptor(): Result<Descriptor> {
          if (!descriptor || !kernel.management().ok) return fail('CLOSED');
          return ok(descriptor);
        },
      }),
    );
  } catch {
    return fail('INVALID');
  }
}

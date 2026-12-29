import { supervise } from '@omnioperator/execution/lease-v1';
import { capture, type ExecutionPlan } from '@omnioperator/execution';
import {
  configure,
  type Guard,
  type Registration,
  type Intent,
} from '@omnioperator/execution/development-v1';
import { fail, ok, type Result } from '@omnioperator/protocols';
import { createKernel, type Options, type Kernel } from './index.js';
import { select } from './profile.js';
import type { IsolatedOptions } from './isolated.js';
export type { Guard, Intent };
export interface DevelopmentHost extends Registration {
  readonly kernel: Kernel;
}
export function createDevelopmentKernel(
  input: IsolatedOptions,
  source: ExecutionPlan,
  allowed: Guard,
): Result<DevelopmentHost> {
  try {
    const p = capture(source);
    if (!p.ok) return p;
    if (
      !['linux-container', 'windows-appcontainer'].includes(p.value.source.kind) ||
      p.value.policy.program.executable !== 'node' ||
      p.value.policy.program.args.length !== 1
    )
      return fail('ISOLATION');
    const options: Options = { ...input };
    if (
      'backend' in options ||
      'definitions' in options ||
      'plugins' in options ||
      typeof allowed !== 'function'
    )
      return fail('DENIED');
    let port: Registration | undefined;
    configure(p.value, allowed, (r) => {
      port = r;
    });
    select(options, { plan: p.value, renewed: supervise(p.value), ready() {} });
    const kernel = createKernel(options);
    return ok(
      Object.freeze({
        kernel,
        register(r: Intent) {
          return port && kernel.management().ok ? port.register(r) : fail('CLOSED');
        },
        retire(key: string) {
          port?.retire(key);
        },
      }),
    );
  } catch {
    return fail('INVALID');
  }
}

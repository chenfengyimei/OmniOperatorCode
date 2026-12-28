import { ensure, type Assignment } from '@omnioperator/rt-contracts';
import type { HostConfig } from './index.js';
import type { createManagedRuntime } from './managed-v1.js';
import { limits, mainInputs } from './dispatch-binding.js';

export function dispatchFor(runtime: ReturnType<typeof createManagedRuntime>) {
  const bindWorkers = limits.get(runtime);
  ensure(bindWorkers, 'DENIED');
  return Object.freeze({
    bindWorkers,
    openMain(input: HostConfig, assignment: Assignment) {
      const scoped = { ...input };
      mainInputs.add(scoped);
      return runtime.openDormant(scoped, assignment);
    },
  });
}

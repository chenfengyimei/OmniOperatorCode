import { ensure, type Assignment } from '@omnioperator/rt-contracts';
import { assignedObjective, bindObjective } from '@omnioperator/rt-gateway/turn-v1';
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
      let request = assignment;
      // A full-length OW goal may fit RT14 by itself, while the planner
      // envelope and evidence do not. Only this tool-free dispatch may bind
      // the full text to a new, request-scoped gateway.
      if (Array.from(assignment.objective).length > 8192) {
        const original = assignedObjective(input.gateway, assignment.objective);
        const goal = bindObjective(original, 'reference');
        const { model, binding } = input.gateway;
        scoped.gateway = goal.bind({ model, binding, decide: input.gateway.decide.bind(input.gateway) });
        request = { ...assignment, objective: goal.reference };
      }
      mainInputs.add(scoped);
      return runtime.openDormant(scoped, request);
    },
  });
}

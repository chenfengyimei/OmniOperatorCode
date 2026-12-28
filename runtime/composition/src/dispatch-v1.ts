import { ensure, type Assignment } from '@omnioperator/rt-contracts';
import { inputRoom } from '@omnioperator/rt-budget/input-v1';
import { assignedObjective, bindObjective } from '@omnioperator/rt-gateway/turn-v1';
import type { HostConfig } from './index.js';
import type { createManagedRuntime } from './managed-v1.js';
import { limits, mainInputs } from './dispatch-binding.js';

export function dispatchFor(runtime: ReturnType<typeof createManagedRuntime>) {
  const bindWorkers = limits.get(runtime);
  ensure(bindWorkers, 'DENIED');
  return Object.freeze({
    bindWorkers,
    openMain(input: HostConfig, assignment: Assignment, project?: (room: number) => string) {
      const scoped = { ...input };
      let request = assignment;
      // A full-length OW goal may fit RT14 by itself, while the planner
      // envelope and evidence do not. Only this tool-free dispatch may bind
      // the full text to a new, request-scoped gateway.
      let text = assignment.objective;
      if (project) {
        const { definition, price } = input.config;
        const available = inputRoom({ charges: [], limits: assignment.budget, price });
        // Leave room for the system instruction, RT06 and step metadata.
        // The run loop still measures and reserves the assembled request.
        const fixed = new TextEncoder().encode(JSON.stringify([definition.model, definition.system])).length;
        text = project(Math.max(0, available - fixed - 512));
      }
      if (text !== assignment.objective || Array.from(text).length > 8192) {
        const original = assignedObjective(input.gateway, assignment.objective);
        if (project) ensure(original === assignment.objective, 'DENIED');
        const goal = bindObjective(project ? text : original, 'reference');
        const { model, binding } = input.gateway;
        scoped.gateway = goal.bind({ model, binding, decide: input.gateway.decide.bind(input.gateway) });
        request = { ...assignment, objective: goal.reference };
      }
      mainInputs.add(scoped);
      return runtime.openDormant(scoped, request);
    },
  });
}

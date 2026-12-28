import { readRunFacts } from '@omnioperator/rt-composition/facts-v1';
import type { Handle } from './index.js';
import { routes } from './channel-binding.js';
import { capacities } from './capacity.js';
export { assessBudget } from '@omnioperator/rt-composition/facts-v1';

export function workerFacts(handle: Handle) {
  return readRunFacts(handle, handle.run);
}
export type WorkerFacts = ReturnType<typeof workerFacts>;
export function workerBudget(handle: Handle) {
  const budget = capacities.get(handle);
  if (!budget) throw Error('DENIED');
  return { ...budget };
}

export function messageRoute(method: object) {
  return routes.get(method);
}

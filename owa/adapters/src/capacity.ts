import type { Budget } from '@omnioperator/ow-contracts';
export const capacities = new WeakMap<object, Budget>();
export const workerLimits = new WeakMap<object, (requested: number) => number>();

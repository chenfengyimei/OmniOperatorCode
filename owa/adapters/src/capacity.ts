import type { Budget } from '@omnioperator/ow-contracts';
export const capacities = new WeakMap<object, Budget>();
export const workerLimits = new WeakMap<
  object,
  (requested: number, projectId: string, sent: (key: string) => boolean) => number
>();

// Only the private project summary path may offer a smaller verified
// projection for this exact Main request. Nothing is attached to the wire.
export const summaryRoom = new WeakMap<object, (room: number) => string>();

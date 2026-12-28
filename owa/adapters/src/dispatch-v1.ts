import type { RuntimeAdapter } from './index.js';
import { workerLimits, summaryRoom } from './capacity.js';

// A host may wrap main() to collect diagnostics. Bind the actual Worker
// opener so a wrapper cannot accidentally disconnect its runtime limit.
export function bindDispatch(
  runtime: RuntimeAdapter,
  requested: number,
  projectId: string,
  sent: (key: string) => boolean,
) {
  return workerLimits.get(runtime.open)?.(requested, projectId, sent) ?? requested;
}

export function bindSummary(request: object, project: (room: number) => string) {
  summaryRoom.set(request, project);
}

// These capabilities are local to a concrete host, never a field in RT14.
export type MainRecovery = { workspace: string; sent: (key: string) => boolean };
export const limits = new WeakMap<object, (requested: number, prior?: MainRecovery) => number>();
export const mainInputs = new WeakSet<object>();
export type WorkerTotal = Readonly<{ steps: number; tools: number }>;
export const workerTotals = new WeakMap<object, WorkerTotal>();

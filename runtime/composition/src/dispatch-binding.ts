// These capabilities are local to a concrete host, never a field in RT14.
export const limits = new WeakMap<object, (requested: number) => number>();
export const mainInputs = new WeakSet<object>();

// A receive wrapper can observe lost replies. Only an original, matching
// P09 sender can reconcile them. Route identifiers never contain grant IDs.
export const routes = new WeakMap<object, string>();

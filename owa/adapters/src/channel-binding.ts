// A receive wrapper can observe lost replies. Only an original, matching
// P09 sender can reconcile them. Route identifiers never contain grant IDs.
export const routes = new WeakMap<object, string>();

// Keep route identity behind a dedicated adapter entry. The frozen root
// adapter API must not grow for an internal delivery check.
export function messageRoute(method: object) {
  return routes.get(method);
}

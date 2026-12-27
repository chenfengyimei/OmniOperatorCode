// Logical path grants are exact paths or complete directory prefixes.
// Index the immutable grants once. A 16k-file test must not make 268M comparisons.
export function pathMatcher(paths: readonly string[]) {
  const roots = new Set(paths);
  return (path: string) => {
    if (roots.has('.') || roots.has(path)) return true;
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1))
      if (roots.has(path.slice(0, i))) return true;
    return false;
  };
}

import { bindScope, must, pathMatcher, pathOf, type Scope } from '@omnioperator/cp-core';

type CandidateScope = Scope & { create?: string[] };

// The sealed scope retains exact read/write grants for all original files.
// Additional paths are local to the candidate. Nothing else (extensions,
// worktrees, or the project filesystem) receives the derived scope.
export function candidateScope(scope: CandidateScope, now: () => number, current: () => string) {
  const guard = bindScope(scope, now, current);
  const roots = scope.create ?? [];
  for (const root of roots) if (root !== '.') pathOf(root);
  const original = pathMatcher(scope.read);
  const writable = pathMatcher(scope.write);
  const permittedRoot = pathMatcher(roots);
  const dynamic = (file: string) => scope.tools.includes('create') && !original(file) && permittedRoot(file);
  const allowed = (file: string, write: boolean) =>
    original(file) ? !write || writable(file) : dynamic(file);
  function authorize(request: Parameters<typeof guard.authorize>[0]) {
    const extra = request.paths.filter((file) => !original(file));
    if (!extra.length) return guard.authorize(request);
    must(extra.every(dynamic) && current() === guard.binding, 'DENIED');
    const local = { ...scope, read: [...scope.read, ...extra], write: [...scope.write, ...extra] };
    const expanded = bindScope(local, now, () => (current() === guard.binding ? expanded.binding : ''));
    return expanded.authorize(request);
  }
  return { binding: guard.binding, authorize, allowed, original, dynamic };
}

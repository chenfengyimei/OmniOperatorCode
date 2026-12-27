import { bindScope, must, pathOf, type Scope } from '@omnioperator/cp-core';

type CandidateScope = Scope & { create?: string[] };

// The sealed scope retains exact read/write grants for all original files.
// Additional paths are local to the candidate. Nothing else (extensions,
// worktrees, or the project filesystem) receives the derived scope.
export function candidateScope(scope: CandidateScope, now: () => number, current: () => string) {
  const guard = bindScope(scope, now, current);
  const roots = scope.create ?? [];
  for (const root of roots) if (root !== '.') pathOf(root);
  const matches = (file: string, paths: string[]) =>
    paths.some((p) => p === '.' || file === p || file.startsWith(p + '/'));
  const original = (file: string) => matches(file, scope.read);
  const dynamic = (file: string) => scope.tools.includes('create') && !original(file) && matches(file, roots);
  const allowed = (file: string, write: boolean) =>
    original(file) ? !write || matches(file, scope.write) : dynamic(file);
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

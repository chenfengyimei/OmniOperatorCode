import { pathMatcher } from './path-matcher.js';
import { digest, validate } from '@omnioperator/protocols';
export function must(v: unknown, code = 'DENIED'): asserts v {
  if (!v) throw Error(code);
}
export function hash(v: unknown) {
  const result = digest('engineering.v1', v);
  must(result.ok, 'INVALID');
  return result.value;
}
/** Relative logical paths only. The sandbox must still enforce physical containment. */
export function pathOf(s: string) {
  must(
    typeof s === 'string' &&
      s.length <= 4096 &&
      s.isWellFormed() &&
      s.normalize('NFC') === s &&
      !/[\p{Cc}\\:]/u.test(s),
  );
  for (const name of s.split('/'))
    must(
      name &&
        !/[ .]$/.test(name) &&
        !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:[.]|$)/i.test(name) &&
        !/[<>?"*|]/.test(name) &&
        !/^([.]git|[.]env(?:[.].*)?|[.]ssh|[.]aws)$/i.test(name),
    );
  return s;
}
export interface Scope {
  project: string;
  assignment: string;
  generation: number;
  revision: number;
  workspace: string;
  actor: string;
  read: string[];
  write: string[];
  tools: string[];
  expires: number;
  policy: string;
}
export type Request = {
  tool: string;
  mode: 'read' | 'write' | 'network' | 'credential' | 'merge' | 'push' | 'tag';
  paths: string[];
  inputDigest: string;
};
// Preserve the P01 encoding for small scopes. A large candidate binds the
// count, ordering and every page without increasing P01's frame/array limits.
function pathPages(paths: string[]) {
  const pages: string[] = [];
  for (let i = 0; i < paths.length; i += 128)
    pages.push(hash(paths.slice(i, i + 128).map((path) => hash(path))));
  // Preserve the v2 shape and identity while the page list fits P01. For
  // larger scopes, fold pages with the same deterministic fan-out used by
  // candidate trees so authorization never fails merely because a project
  // contains more than 32,768 paths.
  if (pages.length <= 256) return { count: paths.length, pages };
  let level = pages;
  while (level.length > 256) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 128) next.push(hash(level.slice(i, i + 128)));
    level = next;
  }
  return { version: 'candidate.scope.pages.v3', count: paths.length, pages: level };
}
function scopeBinding(scope: Scope & { create?: string[] }) {
  const single = digest('engineering.v1', scope);
  if (single.ok) return single.value;
  must(single.error.code === 'LIMIT', 'INVALID');
  const { read, write, create, ...head } = scope;
  return hash([
    'candidate.scope.v2',
    head,
    pathPages(read),
    pathPages(write),
    create ? pathPages(create) : null,
  ]);
}
export function bindScope(scope: Scope, now: () => number, current: () => string) {
  const s = structuredClone(scope);
  for (const id of [s.project, s.assignment, s.actor, s.workspace]) must(validate('Id', id).ok);
  for (const n of [s.revision, s.generation, s.expires]) must(validate('Pos', n).ok);
  for (const root of [...s.read, ...s.write]) if (root !== '.') pathOf(root);
  const binding = scopeBinding(s);
  const read = pathMatcher(s.read),
    write = pathMatcher(s.write);
  function authorize(request: Request) {
    must(now() < s.expires && current() === binding, 'STALE');
    const { tool, mode, paths, inputDigest } = structuredClone(request);
    must(s.tools.includes(tool) && validate('Digest', inputDigest).ok);
    must(['read', 'write', 'network', 'credential', 'merge', 'push', 'tag'].includes(mode));
    const local = mode === 'read' || mode === 'write';
    if (local) must(paths.length > 0);
    for (const path of paths) {
      pathOf(path);
      must((mode === 'read' ? read : write)(path));
    }
    const single = digest('engineering.v1', [binding, tool, mode, paths, inputDigest]);
    must(single.ok || single.error.code === 'LIMIT', 'INVALID');
    return Object.freeze({
      binding,
      digest: single.ok ? single.value : hash([binding, tool, mode, pathPages(paths), inputDigest]),
      approval: !local,
    });
  }
  return { binding, authorize };
}

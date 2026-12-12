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
export function bindScope(scope: Scope, now: () => number, current: () => string) {
  const s = structuredClone(scope);
  for (const id of [s.project, s.assignment, s.actor, s.workspace]) must(validate('Id', id).ok);
  for (const n of [s.revision, s.generation, s.expires]) must(validate('Pos', n).ok);
  for (const root of [...s.read, ...s.write]) if (root !== '.') pathOf(root);
  const binding = hash(s);
  function authorize(request: Request) {
    must(now() < s.expires && current() === binding, 'STALE');
    const { tool, mode, paths, inputDigest } = structuredClone(request);
    must(s.tools.includes(tool) && validate('Digest', inputDigest).ok);
    must(['read', 'write', 'network', 'credential', 'merge', 'push', 'tag'].includes(mode));
    const local = mode === 'read' || mode === 'write';
    if (local) must(paths.length > 0);
    for (const path of paths) {
      pathOf(path);
      must(
        (mode === 'read' ? s.read : s.write).some(
          (root) => root === '.' || path === root || path.startsWith(root + '/'),
        ),
      );
    }
    return Object.freeze({
      binding,
      digest: hash([binding, tool, mode, paths, inputDigest]),
      approval: !local,
    });
  }
  return { binding, authorize };
}

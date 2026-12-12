import { hash, must, textDigest, treeDigest, type FileEntry } from '@omnioperator/cp-core';

/** Keep a single conservative edit interval per side, including line endings. */
function interval(base: string[], changed: string[]) {
  let start = 0,
    suffix = 0;
  while (start < base.length && base[start] === changed[start]) start++;
  while (
    suffix < Math.min(base.length, changed.length) - start &&
    base.at(-1 - suffix) === changed.at(-1 - suffix)
  )
    suffix++;
  return { start, end: base.length - suffix, lines: changed.slice(start, changed.length - suffix) };
}
function combine(base: string, current: string, incoming: string) {
  const split = (s: string) => s.split(/(?<=\n)/);
  const lines = split(base);
  const [left, right] = [interval(lines, split(current)), interval(lines, split(incoming))].sort(
    (a, b) => a.start - b.start,
  );
  if (
    !left ||
    !right ||
    left.end > right.start ||
    left.start === right.start ||
    (left.end === right.start && right.start === right.end)
  )
    return;
  return [
    ...lines.slice(0, left.start),
    ...left.lines,
    ...lines.slice(left.end, right.start),
    ...right.lines,
    ...lines.slice(right.end),
  ].join('');
}
export interface Resolution {
  id: string;
  body: string | null;
}
export interface IntegrationAuthority {
  current(): string;
  canRead(path: string): boolean;
  canChange(path: string): boolean;
  approved(resolutionDigest: string): boolean;
}
interface Conflict {
  id: string;
  path: string;
  reason: 'add-add' | 'delete-edit' | 'overlap';
}
/** Build a private candidate. This does not authorize moving refs or reusing test evidence. */
export function proposeIntegration(
  snapshots: { base: readonly FileEntry[]; current: readonly FileEntry[]; incoming: readonly FileEntry[] },
  authority: IntegrationAuthority,
  approvals: readonly Resolution[] = [],
) {
  const source = structuredClone(snapshots),
    decisions = structuredClone(approvals);
  const { base, current, incoming } = source;
  const head = treeDigest(current);
  const basis = hash([treeDigest(base), head, treeDigest(incoming)]);
  must(authority.current() === basis, 'STALE');
  const old = new Map(base),
    mine = new Map(current),
    other = new Map(incoming);
  const paths = [...new Set([...old.keys(), ...mine.keys(), ...other.keys()])].sort();
  const allowed = new Map(decisions.map((x) => [x.id, x.body]));
  must(allowed.size === decisions.length && allowed.size <= 256, 'CONFLICT');
  const conflicts: Conflict[] = [],
    files: FileEntry[] = [],
    changed: string[] = [],
    proofs: string[] = [];
  for (const path of paths) {
    must(authority.canRead(path), 'DENIED');
    const before = old.get(path),
      a = mine.get(path),
      b = other.get(path);
    let text = a;
    if (a !== b && b !== before) {
      must(authority.canChange(path), 'DENIED');
      if (a === before) text = b;
      else {
        text = before !== undefined && a !== undefined && b !== undefined ? combine(before, a, b) : undefined;
        if (text === undefined) {
          const id = hash([basis, path]);
          const body = allowed.get(id);
          if (body === undefined) {
            conflicts.push({
              id,
              path,
              reason:
                before === undefined
                  ? 'add-add'
                  : a === undefined || b === undefined
                    ? 'delete-edit'
                    : 'overlap',
            });
            continue;
          }
          const digest = hash([id, body === null ? null : textDigest(body)]);
          must(authority.approved(digest), 'APPROVAL');
          proofs.push(digest);
          allowed.delete(id);
          text = body ?? undefined;
        }
      }
    }
    if (a !== text) changed.push(path);
    if (text !== undefined) files.push([path, text]);
  }
  must(!allowed.size && authority.current() === basis, 'STALE');
  if (conflicts.length) return { state: 'conflict' as const, basis, conflicts };
  const digest = treeDigest(files);
  return {
    state: 'candidate' as const,
    basis,
    files,
    changed,
    digest,
    proofs,
    review: hash([basis, digest, hash(proofs)]),
  };
}

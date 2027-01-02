import { developmentLimits as treeLimits } from './development-limits.js';
import { validate, type WorkspacePort, type Edit, type Patch, type Search } from '@omnioperator/cp-contracts';
import { matcher } from './search.js';
import { hash, must, pathOf } from './scope.js';
import { validate as check } from '@omnioperator/protocols';

export type FileEntry = readonly [string, string];
const bytes = new TextEncoder();
function valid(text: string, size?: number) {
  must(
    typeof text === 'string' &&
      text.isWellFormed() &&
      !text.includes('\0') &&
      (size ?? bytes.encode(text).length) <= treeLimits.fileBytes,
    'UNSUPPORTED',
  );
  return text;
}
export function textDigest(input: string) {
  valid(input);
  return chunkDigest(input, new Map());
}
// Reuse repeated blocks within a single calculation only. Holding a global
// cache would retain another project's source after its workspace closed.
function chunkDigest(input: string, seen: Map<string, string>) {
  // Chunk on Unicode boundaries. The P01 limit is in encoded bytes.
  const chunks: string[] = [];
  for (let start = 0; start < input.length; ) {
    let end = Math.min(start + 1024, input.length);
    // Preserve the historical chunking exactly when a surrogate pair
    // straddles the boundary, without concatenating a string per scalar.
    const last = input.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end++;
    const part = input.slice(start, end);
    let digest = seen.get(part);
    if (!digest) {
      digest = hash(part);
      if (seen.size >= 2048) seen.clear();
      seen.set(part, digest);
    }
    chunks.push(digest);
    if (chunks.length > 128) chunks.splice(0, 128, hash(chunks.slice(0, 128)));
    start = end;
  }
  return hash(chunks);
}
function mapOf(raw: readonly FileEntry[]) {
  const files = new Map<string, string>(),
    names = new Map<string, string>(),
    directories = new Set<string>();
  let size = 0;
  must(raw.length <= treeLimits.files, 'LIMIT');
  for (const [path, value] of raw) {
    const parts = pathOf(path).split('/');
    must(!files.has(path), 'ALIAS');
    for (let i = 1; i <= parts.length; i++) {
      const part = parts.slice(0, i).join('/'),
        fold = part.toUpperCase().normalize('NFC');
      must(!names.has(fold) || names.get(fold) === part, 'ALIAS');
      names.set(fold, part);
      if (i < parts.length) {
        must(!files.has(part), 'ALIAS');
        directories.add(part);
      } else must(!directories.has(part), 'ALIAS');
    }
    must(typeof value === 'string', 'UNSUPPORTED');
    const length = bytes.encode(value).length;
    valid(value, length);
    size += length;
    must(size <= treeLimits.bytes, 'LIMIT');
    files.set(path, value);
  }
  return files;
}
export function treeDigest(raw: readonly FileEntry[]) {
  const files = mapOf(raw);
  const seen = new Map<string, string>();
  const leaves = [...files.keys()].sort().map((p) => hash([p, chunkDigest(files.get(p) ?? '', seen)]));
  if (leaves.length <= 256) return hash(leaves);
  const pages: string[] = [];
  for (let i = 0; i < leaves.length; i += 128) pages.push(hash(leaves.slice(i, i + 128)));
  // Keep the v2 identity for every tree that fits in one P01 array. Larger
  // candidates use a fixed fan-out hierarchy so the digest itself never
  // creates an oversized protocol value. The count and deterministic grouping
  // bind both omissions and reordering without weakening P01.
  if (pages.length <= 256) return hash(['candidate.tree.v2', leaves.length, pages]);
  let level = pages;
  while (level.length > 256) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 128) next.push(hash(level.slice(i, i + 128)));
    level = next;
  }
  return hash(['candidate.tree.v3', leaves.length, level]);
}
export function newline(text: string) {
  const lf = text.includes('\n'),
    crlf = text.includes('\r\n'),
    extra = text.replaceAll('\r\n', '');
  return extra.includes('\r') || (crlf && extra.includes('\n'))
    ? 'mixed'
    : crlf
      ? 'crlf'
      : lf
        ? 'lf'
        : 'none';
}
// A single CP10 wire string is also subject to P01's 16 KiB byte limit.
// Validate long local replacements as a sequence of bounded CP10 fragments.
// Apply their concatenation once against the original unique observation.
function localEdit(raw: Edit, empty: boolean) {
  const field = raw && Object.getOwnPropertyDescriptor(raw, 'after');
  const prior = empty && raw ? Object.getOwnPropertyDescriptor(raw, 'before') : undefined;
  const initialize = prior?.enumerable && prior.value === '';
  if (!field?.enumerable || typeof field.value !== 'string' || (!initialize && field.value.length <= 4096))
    return validate('cp10', raw);
  const body: string = field.value;
  must(
    !Array.isArray(raw) &&
      body.length <= 2 * 65536 &&
      body.isWellFormed() &&
      Array.from(body).length <= 65536,
    'INVALID',
  );
  const parts = body.match(/.{1,4096}/gsu);
  must(parts?.length, 'INVALID');
  // Preserve property descriptors so getters, hidden keys and extra fields
  // receive the same rejection as a small edit. Never invoke them by spread.
  // CP10 wire edits always have a nonempty match. For local initialization
  // validate the inverse (deleting each supplied fragment) without inventing
  // source bytes. Only the actual empty observation is used for the edit.
  const fragment = (part: string) => (initialize ? { before: part, after: '' } : { after: part });
  const first = validate(
    'cp10',
    Object.create(Object.getPrototypeOf(raw), {
      ...Object.getOwnPropertyDescriptors(raw),
      ...(initialize && { before: { enumerable: true, value: parts[0] } }),
      after: { enumerable: true, value: initialize ? '' : parts[0] },
    }),
  );
  for (const part of parts.slice(1)) validate('cp10', { ...first, ...fragment(part) });
  return { ...first, before: initialize ? '' : first.before, after: body };
}
export function replaceExact(text: string, raw: Edit) {
  const op = localEdit(raw, text === '');
  must(op.expected === textDigest(text), 'STALE');
  const bom = text.startsWith('\uFEFF');
  const style = newline(text);
  must(style !== 'mixed', 'MIXED_EOL');
  const normal = (s: string) => s.replaceAll('\r\n', '\n');
  const from = normal(op.before),
    to = normal(op.after);
  must(!to.includes('\r') && !from.includes('\r') && from !== to, 'INVALID');
  if (from === '') {
    must(text === '' && to.trim() && !to.startsWith('\uFEFF'), 'INVALID');
    pathOf(op.path);
    return valid(to);
  }
  const body = normal(bom ? text.slice(1) : text);
  const start = body.indexOf(from);
  must(start >= 0 && body.indexOf(from, start + 1) === -1, 'AMBIGUOUS');
  const updated = body.slice(0, start) + to + body.slice(start + from.length);
  must(!updated.startsWith('\uFEFF'), 'INVALID');
  return valid((bom ? '\uFEFF' : '') + (style === 'crlf' ? updated.replaceAll('\n', '\r\n') : updated));
}
export function patchFor(workspace: string, revision: number, edits: Edit[]): Patch {
  const changes = edits.map((item) => validate('cp10', item));
  return validate('cp11', {
    workspace,
    revision,
    edits: changes,
    digest: hash([workspace, revision, changes]),
  });
}
export type Change =
  | { kind: 'edit'; value: Edit }
  | { kind: 'create'; path: string; text: string }
  | { kind: 'move'; path: string; destination: string; expected: string }
  | { kind: 'delete'; path: string; expected: string };
export type Preview = {
  key: string;
  revision: number;
  prior: string;
  candidate: string;
  digest: string;
  files: FileEntry[];
  paths: string[];
};
export function openTree(
  workspace: string,
  actor: string,
  entries: readonly FileEntry[],
  allow: (path: string, write: boolean) => boolean,
  initialRevision = 1,
) {
  must(check('Id', workspace).ok && check('Id', actor).ok && check('Pos', initialRevision).ok);
  let revision = initialRevision,
    files = mapOf(entries);
  let currentDigest: string | undefined;
  const digestOfHead = () => (currentDigest ??= treeDigest([...files]));
  const seen = new Map<string, string>();
  const done = new Map<string, { digest: string; result: string }>();
  function guard(path: string, write = false) {
    must(allow(pathOf(path), write), 'DENIED');
    return path;
  }
  function read(path: string) {
    const value = files.get(guard(path));
    must(value !== undefined, 'NOT_FOUND');
    return value;
  }
  function observe(path: string) {
    const value = read(path),
      digest = textDigest(value);
    const o = validate('cp07', {
      workspace,
      path,
      revision,
      actor,
      digest,
      size: bytes.encode(value).length,
      encoding: 'utf8',
      newline: newline(value),
      bom: value.startsWith('\uFEFF'),
    });
    seen.set(path, digest);
    return o;
  }
  function preview(key: string, changes: readonly Change[], base = revision): Preview {
    must(check('Id', key).ok && base === revision, 'STALE');
    must(changes.length > 0 && changes.length <= 64, 'LIMIT');
    const next = new Map(files),
      targets = new Set<string>();
    function touch(p: string) {
      guard(p, true);
      must(!targets.has(p), 'CONFLICT');
      targets.add(p);
    }
    for (const change of changes) {
      const p = change.kind === 'edit' ? change.value.path : change.path;
      touch(p);
      if (change.kind === 'create') {
        must(!next.has(p), 'CONFLICT');
        next.set(p, valid(change.text));
        continue;
      }
      const old = read(p);
      const expected = change.kind === 'edit' ? change.value.expected : change.expected;
      must(seen.get(p) === expected && textDigest(old) === expected, 'STALE');
      if (change.kind === 'edit') next.set(p, replaceExact(old, change.value));
      else if (change.kind === 'move') {
        touch(change.destination);
        must(!next.has(change.destination), 'CONFLICT');
        next.delete(p);
        next.set(change.destination, old);
      } else {
        must(change.kind === 'delete');
        next.delete(p);
      }
    }
    const prior = digestOfHead(),
      candidate = treeDigest([...next]),
      paths = [...targets].sort();
    // Files in the private candidate must all be readable to its caller.
    for (const p of next.keys()) guard(p);
    return {
      key,
      prior,
      revision,
      candidate,
      digest: hash([actor, workspace, revision, prior, candidate, paths, key]),
      paths,
      files: [...next],
    };
  }
  function commit(key: string, changes: readonly Change[], base: number, digest: string) {
    // P01 limits one canonical string to 16 KiB. Hash edit bodies in
    // Unicode-safe chunks, preserving the full intent for idempotency.
    const compact = changes.map((change) =>
      change.kind === 'edit'
        ? {
            kind: change.kind,
            value: {
              ...change.value,
              before: textDigest(change.value.before),
              after: textDigest(change.value.after),
            },
          }
        : change.kind === 'create'
          ? { ...change, text: textDigest(change.text) }
          : change,
    );
    const intent = hash([actor, workspace, base, compact, digest]);
    const old = done.get(key);
    if (old) {
      must(old.digest === intent, 'CONFLICT');
      for (const change of changes) {
        const path = change.kind === 'edit' ? change.value.path : change.path;
        guard(path, true);
        if (change.kind !== 'create') guard(path);
        if (change.kind === 'move') guard(change.destination, true);
      }
      return old.result;
    }
    const plan = preview(key, changes, base);
    must(digest === plan.digest, 'CONFLICT');
    files = mapOf(plan.files);
    currentDigest = plan.candidate;
    revision++;
    seen.clear();
    done.set(key, { digest: intent, result: plan.candidate });
    return plan.candidate;
  }
  const applied = new Map<string, { digest: string; candidate: string }>();
  const port: WorkspacePort = {
    observe,
    apply(raw, key) {
      const p = validate('cp11', raw);
      must(p.workspace === workspace && patchFor(workspace, p.revision, p.edits).digest === p.digest);
      const old = applied.get(key);
      if (old) {
        must(old.digest === p.digest, 'CONFLICT');
        for (const edit of p.edits) {
          guard(edit.path);
          guard(edit.path, true);
        }
        return old.candidate;
      }
      const changes = p.edits.map((value) => ({ kind: 'edit' as const, value }));
      const plan = preview(key, changes, p.revision);
      const candidate = commit(key, changes, p.revision, plan.digest);
      applied.set(key, { digest: p.digest, candidate });
      return candidate;
    },
  };
  function search(raw: Search) {
    const q = validate('cp09', raw);
    must(q.workspace === workspace && q.limit <= 200 && q.query.length, 'UNSUPPORTED');
    const visible = [...files.entries()]
      .filter(([path]) => allow(path, false))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const matches = matcher(q);
    const token = hash([workspace, actor, revision, treeDigest(visible), textDigest(q.query), q.kind]);
    const start = q.cursor ? Number(q.cursor.split('.')[1]) : 0;
    if (q.cursor)
      must(Number.isSafeInteger(start) && start >= 0 && q.cursor === token + '.' + start, 'STALE');
    const rows: { path: string; line: number; text: string }[] = [];
    let i = 0;
    for (const [p] of visible) {
      guard(p);
      const lines = q.kind === 'glob' ? [p] : read(p).split(/\r?\n/);
      for (const [n, s] of lines.entries()) {
        if (!matches(s)) continue;
        if (i++ < start) continue;
        if (rows.length >= q.limit) return { rows, cursor: token + '.' + (i - 1) };
        rows.push({ path: p, line: n + 1, text: Array.from(s).slice(0, 256).join('') });
      }
    }
    return { rows };
  }
  return {
    ...port,
    read,
    preview,
    commit,
    search,
    revision: () => revision,
    digest: digestOfHead,
    list: () => [...files.keys()].filter((p) => allow(p, false)).sort(),
  };
}
export function recoverPatch(preview: Preview, actual: string) {
  if (actual === preview.candidate) return 'applied';
  if (actual === preview.prior) return 'unchanged';
  return 'waiting-review';
}

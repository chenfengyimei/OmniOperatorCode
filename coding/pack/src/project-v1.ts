import {
  bindInputs,
  type InputAuthority,
  type LockedModule,
  type Snapshot,
} from '@omnioperator/engineering-host/inputs-v1';
import {
  bindScope,
  hash,
  must,
  newline,
  pathOf,
  replaceExact,
  textDigest,
  treeDigest,
  type FileEntry,
  type Scope,
} from '@omnioperator/cp-core';
import type { Edit, Environment, PackagePlan, TestEvidence, TestSuite } from '@omnioperator/cp-contracts';
import { evaluate, selectTests, type Context, type Module } from '@omnioperator/test-governance';
import type { createExtensionHost } from '@omnioperator/ex-core';
export { observedActions } from '@omnioperator/engineering-host/observations-v1';

export interface Material {
  environment: Environment;
  plan: PackagePlan;
  lock: LockedModule[];
  origin: string;
  resolve(module: LockedModule): Snapshot;
}
export interface ProjectAuthority extends InputAuthority {
  activeTree(): string;
  extension?(id: string, generation: number, tool: string): boolean;
}
export interface Segment extends Edit {
  reference: string;
}
export interface Checks {
  modules: Module[];
  suites: TestSuite[];
  required: string[];
}

const bytes = (s: string) => new TextEncoder().encode(s).length;
const normal = (s: string) => s.replaceAll('\r\n', '\n');

/** Resolve every CP10 context against the original bytes, including the last edit. */
function compose(text: string, edits: Edit[]) {
  // Two initializations overlap at byte zero even though both spans have zero length.
  must(text !== '' || edits.length === 1, 'CONFLICT');
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const source = normal(text.slice(bom.length));
  const spans = edits
    .map((edit) => {
      replaceExact(text, edit);
      const before = normal(edit.before);
      const start = source.indexOf(before);
      return { start, end: start + before.length, value: normal(edit.after) };
    })
    .sort((a, b) => a.start - b.start);
  let position = 0,
    value = '';
  for (const span of spans) {
    must(span.start >= position, 'CONFLICT');
    value += source.slice(position, span.start) + span.value;
    position = span.end;
  }
  value += source.slice(position);
  must(!value.startsWith('\uFEFF'), 'INVALID');
  return bom + (newline(text) === 'crlf' ? value.replaceAll('\n', '\r\n') : value);
}

/** Private preparation only. No writes, implicit downloads, process creation or access to a host directory. */
export function openProjectInputs(
  input: Scope,
  raw: Snapshot,
  authority: ProjectAuthority,
  dependencies?: Material,
) {
  const scope = structuredClone(input);
  const source = structuredClone(raw);
  const guard = bindScope(
    scope,
    () => authority.now(),
    () => authority.current(),
  );
  const inputs = bindInputs(scope, authority);
  const base = inputs.project(source);
  const mounted = dependencies
    ? inputs.mount(
        source,
        dependencies.environment,
        dependencies.plan,
        dependencies.lock,
        dependencies.origin,
        (m) => dependencies.resolve(m),
      )
    : undefined;
  const files = new Map(mounted?.entries ?? base.entries);
  const identity = mounted?.digest ?? base.digest;
  const environment = dependencies?.environment.id;
  const limit = dependencies?.environment.expires ?? scope.expires;
  const binding = hash([
    guard.binding,
    source.operation,
    source.receipt,
    source.revision,
    identity,
    mounted?.lock ?? null,
    dependencies?.environment ?? null,
  ]);
  const observed = new Map<string, string>();
  let closed = false;
  function authorize(tool: string, paths: string[], inputDigest: string, write = false) {
    const permit = guard.authorize({ tool, paths, inputDigest, mode: write ? 'write' : 'read' });
    must(!closed && authority.now() < limit && authority.activeTree() === base.digest, 'STALE');
    must(authority.authorized(permit.digest), 'DENIED');
  }
  function read(path: string, cursor?: string) {
    authorize('read', [pathOf(path)], hash([binding, path, cursor ?? null]));
    const value = files.get(path);
    must(value !== undefined, 'NOT_FOUND');
    const digest = textDigest(value);
    const reference = hash([binding, path, digest]);
    const start = cursor ? Number(cursor.split('.')[1]) : 0;
    const token = (at: number) => hash([reference, at]) + '.' + at;
    must(
      Number.isSafeInteger(start) &&
        start >= 0 &&
        start <= value.length &&
        (cursor === undefined || cursor === token(start)),
      'STALE',
    );
    // Reserve the maximum cursor before taking Unicode scalars. Count the encoded JSON, not characters.
    const meta = { path, digest, reference, start, bytes: bytes(value) };
    let room = 4000 - bytes(JSON.stringify({ ...meta, text: '', cursor: token(value.length) }));
    must(room >= 6, 'LIMIT');
    let end = start;
    for (const scalar of value.slice(start)) {
      room -= bytes(JSON.stringify(scalar)) - 2;
      if (room < 0) break;
      end += scalar.length;
    }
    observed.set(path, reference);
    return { ...meta, text: value.slice(start, end), ...(end < value.length ? { cursor: token(end) } : {}) };
  }
  function preview(rawEdits: Segment[]) {
    must(rawEdits.length > 0 && rawEdits.length <= 64, 'LIMIT');
    const grouped = new Map<string, Edit[]>();
    for (const { reference, ...e } of structuredClone(rawEdits)) {
      must(reference && observed.get(e.path) === reference, 'STALE');
      must(!/(^|\/)node_modules(\/|$)/i.test(e.path), 'DENIED');
      const rows = grouped.get(e.path) ?? [];
      rows.push(e);
      grouped.set(e.path, rows);
    }
    const entries = new Map(files);
    const changed: string[] = [];
    for (const [path, edits] of grouped) {
      const initial = entries.get(path);
      must(initial !== undefined, 'NOT_FOUND');
      const next = compose(initial, edits);
      must(next !== initial, 'UNCHANGED');
      entries.set(path, next);
      changed.push(path);
    }
    const candidate = treeDigest([...entries]);
    const reference = hash([binding, changed, candidate]);
    authorize('edit', changed, reference, true);
    return { reference, baseline: identity, candidate, changed, entries: [...entries] as FileEntry[] };
  }
  // The caller supplies approved, immutable implementations. Never load code from the snapshot.
  async function use<T>(
    host: Pick<ReturnType<typeof createExtensionHost>, 'use'>,
    id: string,
    generation: number,
    tool: string,
    run: (entries: FileEntry[], signal: AbortSignal) => Promise<T>,
  ) {
    const check = () => {
      authorize(tool, [...files.keys()], hash([binding, id, generation, tool]));
      must(authority.extension?.(id, generation, tool), 'DENIED');
    };
    check();
    const result = await host.use(id, generation, async (signal) => {
      check();
      return run([...files], signal);
    });
    check();
    return result;
  }
  function plan(selected: FileEntry[], catalog: Checks) {
    const candidate = treeDigest(selected);
    const next = new Map(selected);
    must(next.size === files.size && [...files.keys()].every((p) => next.has(p)), 'SCOPE');
    const changed = [...files.keys()].filter((p) => files.get(p) !== next.get(p));
    must(changed.length > 0 && !changed.some((p) => /(^|\/)node_modules(\/|$)/i.test(p)), 'SCOPE');
    authorize('edit', changed, hash([binding, changed, candidate]), true);
    const value = selectTests(candidate, changed, catalog.modules, catalog.suites, catalog.required);
    authorize('test', [...files.keys()], hash([binding, value, catalog.suites]));
    return value;
  }
  function verify(
    selected: FileEntry[],
    catalog: Checks,
    history: TestEvidence[],
    context: Context,
    trust: (e: TestEvidence) => boolean,
  ) {
    must(
      context.project === scope.project &&
        context.workspace === scope.workspace &&
        context.producer === scope.actor &&
        context.policy === scope.policy &&
        (!environment || context.environment === environment) &&
        context.dependencies === (mounted?.lock ?? identity),
      'SCOPE',
    );
    const itinerary = plan(selected, catalog);
    const result = evaluate(itinerary, catalog.suites, history, context, authority.now(), trust);
    must(hash(itinerary) === hash(plan(selected, catalog)), 'STALE');
    return result;
  }
  return Object.freeze({
    identity,
    binding,
    read,
    preview,
    use,
    plan,
    verify,
    close() {
      closed = true;
      observed.clear();
    },
  });
}

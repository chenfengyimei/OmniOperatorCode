import { digest, fail, ok, type Result } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';

interface Observation {
  readonly kind: 'directory' | 'file' | 'missing';
  readonly line: readonly string[];
  readonly chain: readonly string[];
}
export interface DirectoryPort {
  observe(name: string, path: string): Result<Observation>;
  temporary(): Result<{ readonly identity: string; remove(): Result<void> }>;
}

interface Mapping {
  anchors: Map<string, readonly string[]>;
  name: string;
  workspace: S.Workspace;
  line: readonly string[];
}
export interface Ticket {
  readonly path: string;
  readonly kind: Observation['kind'];
  readonly identity: string;
}

const fold = (p: string) => p.normalize('NFC').toLowerCase();
const within = (root: string, p: string) => root === '.' || p === root || p.startsWith(root + '/');
const allows = (roots: string[], p: string) => roots.some((r) => within(r, p));
const denied = (roots: string[], p: string) => roots.some((r) => within(fold(r), fold(p)));
const portable = (path: string) =>
  typeof path === 'string' &&
  path.length <= 512 &&
  (path === '.' ||
    path
      .split('/')
      .every(
        (n) =>
          n.length > 0 &&
          n.length <= 255 &&
          n.normalize('NFC') === n &&
          !/[. ]$/u.test(n) &&
          !/[\\:<>"|?*\p{Cc}]/u.test(n) &&
          !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(n),
      ));
const exact = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((v, i) => v === right[i]);

/** One registry per trusted workspace pool. This names physical targets, never issues leases. */
export class WorkspaceRegistry {
  #port: DirectoryPort;
  #entries = new Map<string, Mapping>();
  #tickets = new WeakMap<Ticket, { workspace: S.Workspace; action: 'read' | 'write' }>();
  constructor(port: DirectoryPort) {
    this.#port = port;
  }

  register(name: string, definition: Omit<S.Workspace, 'identity'>): Result<S.Workspace> {
    if (!portable(name) || name === '.') return fail('INVALID');
    const root = this.#port.observe(name, '.');
    if (!root.ok) return root;
    const { line, kind } = root.value;
    const identity = line.at(-1);
    if (!identity || kind !== 'directory') return fail('DENIED');
    const checked = S.validate('sb04', { ...definition, identity });
    if (!checked.ok) return checked;
    const w = checked.value;
    if (
      w.writable.length > 1 ||
      ![...w.readable, ...w.writable, ...w.denied].every(portable) ||
      w.writable.some((p) => !allows(w.readable, p))
    )
      return fail('INVALID');
    const anchors = new Map<string, readonly string[]>();
    for (const p of new Set([...w.readable, ...w.writable])) {
      const part = this.#port.observe(name, p);
      if (denied(w.denied, p) || !part.ok || part.value.kind === 'missing' || !exact(line, part.value.line))
        return fail('DENIED');
      anchors.set(p, part.value.chain.slice());
    }
    for (const entry of this.#entries.values()) {
      if (
        entry.workspace.targetId === w.targetId ||
        line.includes(entry.workspace.identity) ||
        entry.line.includes(identity) ||
        within(fold(name), fold(entry.name)) ||
        within(fold(entry.name), fold(name))
      )
        return fail('CONFLICT');
    }
    this.#entries.set(w.targetId, { name, anchors, line: line.slice(), workspace: w });
    return S.validate('sb04', w);
  }

  access(input: S.Workspace, path: string, action: 'read' | 'write'): Result<Ticket> {
    if (!portable(path) || !['read', 'write'].includes(action)) return fail('INVALID');
    const parsed = S.validate('sb04', input);
    if (!parsed.ok) return parsed;
    const w = parsed.value;
    const entry = this.#entries.get(w.targetId);
    if (!entry) return fail('NOT_FOUND');
    if (w.identity !== entry.workspace.identity || w.revision !== entry.workspace.revision)
      return fail('STALE');
    for (const source of [entry.workspace, w]) {
      if (
        denied(source.denied, path) ||
        !allows(source.readable, path) ||
        (action === 'write' && !allows(source.writable, path))
      )
        return fail('DENIED');
    }
    const observed = this.#port.observe(entry.name, path);
    if (!observed.ok) return observed;
    if (!exact(entry.line, observed.value.line)) return fail('STALE');
    const { kind, chain } = observed.value;
    for (const [anchor, binding] of entry.anchors) {
      if (within(anchor, path) && !exact(binding, chain.slice(0, binding.length))) return fail('STALE');
    }
    if (kind === 'missing' && action !== 'write') return fail('NOT_FOUND');
    if (kind === 'directory' && action === 'write') return fail('DENIED');
    const key = digest('sb.access.v1', { path, action, kind, chain, workspace: w });
    if (!key.ok) return key;
    const ticket = Object.freeze({ path, kind, identity: key.value });
    this.#tickets.set(ticket, { workspace: w, action });
    return ok(ticket);
  }

  revalidate(ticket: Ticket): Result<void> {
    const bound = this.#tickets.get(ticket);
    if (!bound) return fail('DENIED');
    const current = this.access(bound.workspace, ticket.path, bound.action);
    return current.ok && ticket.identity === current.value.identity ? ok(undefined) : fail('STALE');
  }

  temporary() {
    return this.#port.temporary();
  }
}

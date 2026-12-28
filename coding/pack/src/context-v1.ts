import { createSkills, skillDigest } from '@omnioperator/ex-core';
import { validate, type Skill } from '@omnioperator/ex-contracts';
import {
  hash,
  bindScope,
  must,
  pathOf,
  textDigest,
  treeDigest,
  type Scope,
  type FileEntry,
} from '@omnioperator/cp-core';

interface Note {
  id: string;
  kind: 'decision' | 'module' | 'solution' | 'milestone';
  version: number;
  summary: string;
  artifacts: string[];
}
export interface KnowledgePort {
  readonly project: string;
  remember(
    key: string,
    row: Note & { visibility: string[]; tags: string[]; until: number },
    expected: number,
  ): string;
  find(actor: string, tag: string): Note[];
}
export interface ContextPolicy {
  now(): number;
  current(): string;
  activeTree(): string;
  allowed(action: 'remember' | 'forget' | 'project' | 'skill', digest: string): boolean;
}
function session(raw: Scope, p: ContextPolicy) {
  const scope = structuredClone(raw),
    guard = bindScope(
      scope,
      () => p.now(),
      () => p.current(),
    );
  function active() {
    const time = p.now();
    must(
      Number.isSafeInteger(time) && time >= 0 && scope.expires > time && p.current() === guard.binding,
      'STALE',
    );
  }
  return { scope, guard, active };
}
/** Project knowledge stays in OWA. Forgetting replaces the visible note and keeps the audit versions. */
export function bindKnowledge(raw: Scope, source: KnowledgePort, policy: ContextPolicy) {
  const { scope, guard, active } = session(raw, policy);
  must(scope.project === source.project, 'DENIED');
  const tagFor = (tag: string) => {
    must(tag.trim() && tag.length <= 128, 'INVALID');
    return hash(['cp-tag', scope.project, tag]);
  };
  const keyFor = (id: string) => hash(['cp-note', scope.project, id]);
  const authorized = (mode: 'remember' | 'forget' | 'project', args: unknown) => {
    active();
    const permitted = policy.allowed(mode, hash([guard.binding, mode, args])) === true;
    active();
    return permitted;
  };
  function remember(
    key: string,
    id: string,
    expected: number,
    note: {
      kind: Note['kind'];
      summary: string;
      artifacts: string[];
      until: number;
      visibility: string[];
      tags: string[];
    },
  ) {
    const row = {
      ...structuredClone(note),
      tags: note.tags.map(tagFor),
      id: keyFor(id),
      version: expected + 1,
    };
    must(
      id.trim() &&
        row.tags.length &&
        row.artifacts.length <= 16 &&
        row.visibility.length <= 32 &&
        row.until > policy.now() &&
        Number.isSafeInteger(row.until) &&
        authorized('remember', row),
      'DENIED',
    );
    return source.remember(key, row, expected);
  }
  function forget(key: string, id: string, expected: number) {
    const target = keyFor(id);
    must(expected >= 1 && authorized('forget', [target, expected]), 'DENIED');
    // Stable tombstone with no tags or artifacts, excluded from every lookup.
    return source.remember(
      key,
      {
        id: target,
        version: expected + 1,
        kind: 'decision',
        summary: 'withdrawn',
        visibility: [scope.actor],
        tags: [],
        artifacts: [],
        until: Number.MAX_SAFE_INTEGER,
      },
      expected,
    );
  }
  function project(tag: string, limit = 8) {
    active();
    must(Number.isSafeInteger(limit) && limit >= 1 && limit <= 32, 'LIMIT');
    const notes = source.find(scope.actor, tagFor(tag));
    return notes
      .filter((n) => authorized('project', [n.id, n.version, tag, hash(n)]))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, limit)
      .map(({ id, kind, version, artifacts, summary }) => ({
        id,
        kind,
        version,
        artifacts: [...artifacts],
        summary,
        trust: 'untrusted' as const,
      }));
  }
  return Object.freeze({ remember, forget, project });
}

/** Read only from the current, approved snapshot. The manifest identifies data, never an executable. */
export function discoverSkills(raw: Scope, files: readonly FileEntry[], policy: ContextPolicy) {
  const { scope, guard, active } = session(raw, policy);
  const snapshot = structuredClone(files),
    tree = treeDigest(snapshot),
    data = new Map(snapshot);
  const entries = new Map<string, { skill: Skill; root: string; digest: string }>();
  let closed = false;
  function live() {
    active();
    must(!closed && policy.activeTree() === tree, 'STALE');
  }
  function read(path: string) {
    live();
    const value = data.get(pathOf(path));
    must(value !== undefined, 'MISSING_RESOURCE');
    guard.authorize({ tool: 'read', mode: 'read', paths: [path], inputDigest: tree });
    must(new TextEncoder().encode(value).length <= 16384, 'LIMIT');
    return value;
  }
  function enabled(skill: Skill) {
    live();
    const record = entries.get(skill.name);
    return (
      !!record &&
      skill.capabilities.every((t) => scope.tools.includes(t)) &&
      policy.allowed('skill', record.digest) === true
    );
  }
  const registry = createSkills(enabled, read);
  for (const path of [...data.keys()].sort()) {
    if (!/^skills\/[a-z0-9][a-z0-9_-]{0,62}\/SKILL\.json$/.test(path)) continue;
    if (!scope.read.some((r) => r === '.' || path === r || path.startsWith(r + '/'))) continue;
    let skill: Skill;
    try {
      skill = validate('ex06', JSON.parse(read(path)));
    } catch {
      throw Error('INVALID_SKILL');
    }
    const root = 'skills/' + skill.name + '/';
    must(
      path === root + 'SKILL.json' &&
        skill.resources.length <= 16 &&
        new Set(skill.resources).size === skill.resources.length,
      'INVALID_SKILL',
    );
    const body = root + 'SKILL.md';
    must(skillDigest(read(body)) === skill.content, 'STALE');
    const metadata = skill.resources.map((ref) => {
      must(/\.(md|txt|json)$/i.test(ref) && ref !== 'SKILL.json' && ref !== 'SKILL.md', 'INVALID_RESOURCE');
      return [pathOf(ref), textDigest(read(root + ref))];
    });
    const digest = hash([guard.binding, tree, skill, metadata]);
    entries.set(skill.name, { skill, root, digest });
    if (enabled(skill)) registry.add(skill, body);
    else entries.delete(skill.name);
  }
  function describe() {
    live();
    return registry.describe();
  }
  function retrieve(name: string, ref?: string) {
    live();
    const body = registry.retrieve(name, scope.tools);
    if (ref === undefined) return body;
    const record = entries.get(name);
    must(record, 'DENIED');
    must(record.skill.resources.includes(ref) && enabled(record.skill), 'DENIED');
    const value = read(record.root + ref);
    must(enabled(record.skill) && entries.get(name) === record, 'DENIED');
    return { body: value, trust: 'untrusted' as const, digest: textDigest(value) };
  }
  function revoke(name: string) {
    entries.delete(name);
    registry.revoke(name);
  }
  function close() {
    for (const name of entries.keys()) revoke(name);
    data.clear();
    closed = true;
  }
  return Object.freeze({ describe, retrieve, revoke, close });
}

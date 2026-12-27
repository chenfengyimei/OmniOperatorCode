import type { WorkerFacts } from '@omnioperator/owa-adapters/facts-v1';
import { ensure } from '@omnioperator/owa-core';

// The evidence verifier only needs the approved targets and operations.
// Voting, budget calculations and host capabilities are not evidence.
interface EvidenceScope {
  mode: 'change' | 'inspect' | 'verify';
  targets: string[];
  required: string[];
  checks: { id: string; covers: string[] }[];
  tools: { read: string; edit: string; test: string; create?: string; auxiliary: string[] };
  createRoots?: string[];
}
export const unique = (items: string[]) =>
  items.length <= 16384 &&
  items.every(
    (v) =>
      typeof v === 'string' && !!v.trim() && v.length <= 1024 && [...v].every((c) => c.charCodeAt(0) >= 32),
  ) &&
  new Set(items).size === items.length;

export type WorkAction = { key: string; operationId: string; digest: string } & (
  | { kind: 'read' | 'edit' | 'create'; target: string }
  | { kind: 'test'; check: string; candidate: string; passed: boolean; covers?: string[] }
);
export interface WorkSnapshot {
  candidate: string;
  changed: string[];
  actions: WorkAction[];
}

/** Recompute from the current difference. An edit that was undone is never counted. */
export function workProgress(scope: EvidenceScope, snapshot: WorkSnapshot) {
  const { changed, actions, candidate } = snapshot;
  const { mode, targets, required, checks } = scope;
  ensure(/^[0-9a-f]{64}$/.test(candidate) && unique(changed), 'EVIDENCE');
  const targetSet = new Set(targets);
  const checkIds = new Set(checks.map((check) => check.id));
  const createRoots = scope.createRoots ?? [];
  const insideCreateRoots = (target: string) =>
    createRoots.some((root) => root === '.' || target.startsWith(root + '/'));
  const read = new Set<string>(),
    edited = new Set<string>(),
    observed = new Set<string>();
  // A Worker may discover a file while implementing its assigned module. The
  // initial target list remains immutable, while this set records the
  // authenticated create operations that extend the candidate for the rest of
  // the same work session.
  const created = new Set<string>();
  const tested = new Map<string, boolean>();
  const coverage = new Map<string, string[]>();
  const keys = new Set<string>(),
    ids = new Set<string>();
  for (const a of actions) {
    ensure(
      !keys.has(a.key) &&
        !ids.has(a.operationId) &&
        a.operationId &&
        /^[0-9a-f]{64}$/.test(a.key) &&
        /^[0-9a-f]{64}$/.test(a.digest),
      'EVIDENCE',
    );
    keys.add(a.key);
    ids.add(a.operationId);
    if (a.kind === 'test') {
      ensure(mode !== 'inspect', 'SCOPE');
      ensure(checkIds.has(a.check) && typeof a.passed === 'boolean', 'COVERAGE');
      const extra = a.covers ?? [];
      ensure(unique(extra) && extra.every((path) => created.has(path)), 'COVERAGE');
      if (a.candidate === candidate) {
        tested.set(a.check, a.passed);
        coverage.set(a.check, extra);
      } else {
        tested.delete(a.check);
        coverage.delete(a.check);
      }
    } else if (a.kind === 'read') {
      ensure(mode !== 'verify' && (targetSet.has(a.target) || created.has(a.target)), 'SCOPE');
      read.add(a.target);
      observed.add(a.target);
    } else if (a.kind === 'create') {
      ensure(
        mode === 'change' &&
          !!scope.tools.create &&
          !a.target.includes('\\') &&
          a.target.split('/').every((part) => part && part !== '.' && part !== '..') &&
          insideCreateRoots(a.target) &&
          !targetSet.has(a.target) &&
          !created.has(a.target),
        'SCOPE',
      );
      created.add(a.target);
      edited.add(a.target);
      read.clear();
      tested.clear();
      coverage.clear();
    } else {
      ensure(
        mode === 'change' &&
          a.kind === 'edit' &&
          (targetSet.has(a.target) || created.has(a.target)) &&
          read.has(a.target),
        'SCOPE',
      );
      edited.add(a.target);
      read.clear();
      tested.clear();
      coverage.clear();
    }
  }
  ensure(
    changed.every((t) => mode === 'change' && (targetSet.has(t) || created.has(t)) && edited.has(t)),
    'SCOPE',
  );
  const done = mode === 'inspect' ? [...observed] : mode === 'verify' ? targets.slice() : changed.slice();
  const doneSet = new Set(done);
  const remaining = required.filter((t) => !doneSet.has(t));
  // Only the trusted test binding knows which dynamic paths it checked.
  const covered = new Set<string>();
  for (const check of checks) {
    for (const path of check.covers) covered.add(path);
    for (const path of coverage.get(check.id) ?? []) covered.add(path);
  }
  const uncovered = mode === 'inspect' ? [] : done.filter((t) => !covered.has(t));
  const failed = checks.filter((c) => tested.get(c.id) === false).map((c) => c.id);
  const missing = checks.filter((c) => !tested.has(c.id)).map((c) => c.id);
  const complete =
    done.length > 0 && !remaining.length && !uncovered.length && !failed.length && !missing.length;
  return {
    candidate,
    changed: changed.slice(),
    observed: [...observed],
    remaining,
    uncovered,
    failed,
    missing,
    passed: checks.filter((c) => tested.get(c.id)).map((c) => c.id),
    complete,
  };
}

export function matchedProgress(scope: EvidenceScope, snapshot: WorkSnapshot, facts: WorkerFacts) {
  ensure(!facts.unlinked.length, 'EVIDENCE');
  let index = 0;
  for (const c of facts.calls) {
    if (c.state === 'not-submitted' || c.status !== 'ok') continue;
    if (scope.tools.auxiliary.includes(c.name)) continue;
    const action = snapshot.actions[index++];
    ensure(
      action &&
        c.state === 'settled' &&
        c.cleanup === 'clear' &&
        c.effect !== 'unknown' &&
        c.key === action.key &&
        c.operationId === action.operationId &&
        c.digest === action.digest &&
        c.name === scope.tools[action.kind],
      'EVIDENCE',
    );
  }
  ensure(index === snapshot.actions.length, 'EVIDENCE');
  return workProgress(scope, snapshot);
}

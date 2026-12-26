import { assessBudget, type WorkerFacts } from '@omnioperator/owa-adapters/facts-v1';
import { ensure } from '@omnioperator/owa-core';
import type { Allocation, Budget, Task } from '@omnioperator/ow-contracts';
import type { Observation } from '@omnioperator/owa-adapters';

// Bound only to the scoped assembly's own validator. Unregistered validators
// always receive the full audit trail, even in the same process.
export const executionReceipts = new WeakMap<
  object,
  (task: Task, allocation: Allocation, all: Observation['operations']) => Observation['operations']
>();

/** Opaque, approved target identifiers. The scheduler never opens a file or executes a check. */
export interface WorkScope {
  mode: 'change' | 'inspect' | 'verify';
  primary: string;
  advisors: string[];
  approval: string;
  environment: string;
  targets: string[];
  required: string[];
  checks: { id: string; covers: string[] }[];
  tools: { read: string; edit: string; test: string; auxiliary: string[] };
  minimum: { tokens: number; costMicros: number; durationMs: number };
  optionalRequests: number;
}
export interface WorkCapacity extends Budget {
  capabilities: string[];
  environment: string;
  authorized: boolean;
  remainingMs: number;
  requests: number;
  planning: boolean;
}
const unique = (items: string[]) =>
  items.length <= 128 &&
  items.every(
    (v) =>
      typeof v === 'string' && !!v.trim() && v.length <= 1024 && [...v].every((c) => c.charCodeAt(0) >= 32),
  ) &&
  new Set(items).size === items.length;

export function assessWork(scope: WorkScope, availability: WorkCapacity) {
  const { targets, required, mode, checks, tools, advisors } = scope;
  const { capabilities, authorized, environment, planning, ...available } = availability;
  ensure(
    ['change', 'verify', 'inspect'].includes(mode) &&
      /^[0-9a-f]{64}$/.test(scope.approval) &&
      targets.length &&
      unique(targets) &&
      unique(required) &&
      unique(checks.map((c) => c.id)) &&
      unique([scope.primary, ...advisors]) &&
      unique([tools.read, tools.edit, tools.test, ...tools.auxiliary]) &&
      checks.every((c) => c.covers.length && unique(c.covers)),
    'SCOPE',
  );
  const issues: string[] = [];
  if (!authorized) issues.push('authority');
  if (!environment || scope.environment !== environment) issues.push('environment');
  if (
    (mode === 'inspect' && checks.length > 0) ||
    (mode !== 'change' && tools.auxiliary.length > 0) ||
    required.some((id) => !targets.includes(id)) ||
    checks.some((c) => c.covers.some((id) => !targets.includes(id)))
  )
    issues.push('scope');
  const mandatory = mode !== 'verify' && required.length ? required : targets;
  const uncovered =
    mode === 'inspect' ? [] : mandatory.filter((id) => !checks.some((c) => c.covers.includes(id)));
  if (uncovered.length || (mode !== 'inspect' && !checks.length)) issues.push('coverage');
  const actions = [
    ...(mode !== 'verify' ? [tools.read] : []),
    ...(mode === 'change' ? [tools.edit] : []),
    ...(checks.length ? [tools.test] : []),
  ];
  if (
    actions.some((a) => !capabilities.includes(a)) ||
    capabilities.some((a) => !actions.includes(a) && !tools.auxiliary.includes(a))
  )
    issues.push('capabilities');
  const count = required.length || 1;
  const minimum = (mode === 'change' ? 2 * count : mode === 'inspect' ? count : 0) + checks.length;
  const forecast = assessBudget(available, {
    tools: minimum,
    decisions: minimum + 1,
    extraRequests: advisors.length + Number(planning),
    optionalRequests: scope.optionalRequests,
    tokens: scope.minimum.tokens,
    costMicros: scope.minimum.costMicros,
    durationMs: scope.minimum.durationMs,
  });
  issues.push(...forecast.gaps);
  return {
    fits: !issues.length,
    issues,
    uncovered,
    need: forecast.need,
    optional: issues.length ? 0 : forecast.optional,
  };
}

export type WorkAction = { key: string; operationId: string; digest: string } & (
  | { kind: 'read' | 'edit'; target: string }
  | { kind: 'test'; check: string; candidate: string; passed: boolean }
);
export interface WorkSnapshot {
  candidate: string;
  changed: string[];
  actions: WorkAction[];
}

/** Recompute from the current difference. An edit that was undone is never counted. */
export function workProgress(scope: WorkScope, snapshot: WorkSnapshot) {
  const { changed, actions, candidate } = snapshot;
  const { mode, targets, required, checks } = scope;
  ensure(/^[0-9a-f]{64}$/.test(candidate) && unique(changed), 'EVIDENCE');
  const read = new Set<string>(),
    edited = new Set<string>(),
    observed = new Set<string>();
  const tested = new Map<string, boolean>();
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
      ensure(checks.some((c) => c.id === a.check) && typeof a.passed === 'boolean', 'COVERAGE');
      if (a.candidate === candidate) tested.set(a.check, a.passed);
      else tested.delete(a.check);
    } else if (a.kind === 'read') {
      ensure(mode !== 'verify' && targets.includes(a.target), 'SCOPE');
      read.add(a.target);
      observed.add(a.target);
    } else {
      ensure(
        mode === 'change' && a.kind === 'edit' && targets.includes(a.target) && read.has(a.target),
        'SCOPE',
      );
      edited.add(a.target);
      read.clear();
      tested.clear();
    }
  }
  ensure(
    changed.every((t) => mode === 'change' && targets.includes(t) && edited.has(t)),
    'SCOPE',
  );
  const done = mode === 'inspect' ? [...observed] : mode === 'verify' ? targets.slice() : changed.slice();
  const remaining = required.filter((t) => !done.includes(t));
  const uncovered = mode === 'inspect' ? [] : done.filter((t) => !checks.some((c) => c.covers.includes(t)));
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

export function matchedProgress(scope: WorkScope, snapshot: WorkSnapshot, facts: WorkerFacts) {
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

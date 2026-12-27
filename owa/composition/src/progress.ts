import { assessBudget, type WorkerFacts } from '@omnioperator/owa-adapters/facts-v1';
import { ensure } from '@omnioperator/owa-core';
import * as progress from './module-progress.js';
import type { Budget } from '@omnioperator/ow-contracts';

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

// Only the module entry can bind dynamic creation. Reject a wider scope
// even if a JavaScript caller ignores the fixed-target TypeScript contract.
function fixed(scope: WorkScope) {
  ensure(!('createRoots' in scope) && !('create' in scope.tools), 'SCOPE');
  return scope;
}
export function assessWork(scope: WorkScope, availability: WorkCapacity) {
  fixed(scope);
  const { targets, required, mode, checks, tools, advisors } = scope;
  const { capabilities, authorized, environment, planning, ...available } = availability;
  ensure(
    ['change', 'verify', 'inspect'].includes(mode) &&
      /^[0-9a-f]{64}$/.test(scope.approval) &&
      targets.length &&
      progress.unique(targets) &&
      progress.unique(required) &&
      progress.unique(checks.map((c) => c.id)) &&
      progress.unique([scope.primary, ...advisors]) &&
      progress.unique([tools.read, tools.edit, tools.test, ...tools.auxiliary]) &&
      checks.every((c) => c.covers.length && progress.unique(c.covers)),
    'SCOPE',
  );
  const targetSet = new Set(targets);
  const covered = new Set<string>();
  for (const check of checks) for (const path of check.covers) covered.add(path);
  const issues: string[] = [];
  if (!authorized) issues.push('authority');
  if (!environment || scope.environment !== environment) issues.push('environment');
  if (
    (mode === 'inspect' && checks.length > 0) ||
    (mode !== 'change' && tools.auxiliary.length > 0) ||
    required.some((id) => !targetSet.has(id)) ||
    checks.some((c) => c.covers.some((id) => !targetSet.has(id)))
  )
    issues.push('scope');
  const mandatory = mode !== 'verify' && required.length ? required : targets;
  const uncovered = mode === 'inspect' ? [] : mandatory.filter((id) => !covered.has(id));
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
  return progress.workProgress(fixed(scope), snapshot);
}

export function matchedProgress(scope: WorkScope, snapshot: WorkSnapshot, facts: WorkerFacts) {
  return progress.matchedProgress(fixed(scope), snapshot, facts);
}

import { type FileEntry, hash, treeDigest } from '@omnioperator/cp-core';
import type { Command } from '@omnioperator/cp-contracts';
import { assessWork, type WorkScope } from '@omnioperator/owa-composition/module-v1';
import type { ModelBinding as ModelSettings } from '@omnioperator/wb-contracts';
import { requireThat } from '@omnioperator/product-core';
import { engineeringLimits } from './build-budget.js';
import {
  checkSuite,
  checkable,
  creationTargets,
  groupSuite,
  hasComponents,
  testEntry,
  timedSuite,
  type Regression,
} from './build-files.js';
import { parentRequests } from './dispatch-budget.js';
import { type DiagnosticShell, diagnostics } from './diagnostics.js';
import { TargetError, targetFiles, type BuildTarget } from './build-target.js';
import { executionTool, type ExecutionRequestKind } from './agent-capabilities.js';

/** Structural input shared by the capacity and authenticated-candidate ports. */
export interface CapacitySpec {
  base: string;
  files: string[];
  writable: string[];
  suite: Command;
  direct?: boolean;
  target?: BuildTarget;
  create?: string;
  createFiles?: string[];
  createRoots?: string[];
  checkBase?: string[];
  regression?: Regression;
  bridge?: unknown;
  diagnostic?: DiagnosticShell;
  verification?: string;
  expires: number;
  units?: unknown;
  independentReview?: boolean;
  mainReport?: boolean;
  commandOnly?: ExecutionRequestKind;
  extras: string[];
  context?: { window?: number };
}

export interface PinnedPlan {
  spec: CapacitySpec;
  content: ReadonlyArray<{ name: string }>;
  chunks: ReadonlyMap<string, Uint8Array>;
}

/** Number of model turns reserved for a plan and its Worker groups. */
export function requiredRequests(spec: CapacitySpec, groups: number) {
  return (groups > 1 ? groups : 0) + parentRequests(spec, groups) + Number(!spec.direct);
}

/**
 * Calculate the complete engineering reservation before a model or sandbox is
 * contacted. This is deliberately independent of the host orchestration so
 * previews, approvals and execution use the same capacity calculation.
 */
export function buildCapacity(
  spec: CapacitySpec,
  model: Pick<ModelSettings, 'provider' | 'rate'>,
  approval: string,
) {
  const segment = engineeringLimits(model, spec.context?.window);
  const unit = spec.suite;
  const jsx = hasComponents(spec.files);
  const selected = spec.checkBase
    ? undefined
    : spec.files.find((file) => {
        if (!checkable.test(file) || testEntry.test(file)) return false;
        try {
          return (
            hash(timedSuite(checkSuite(file, true, spec.target?.lines, jsx), spec.regression)) ===
              hash(unit) ||
            (unit.program === 'node' &&
              ['--check', '-c'].includes(unit.args[0] ?? '') &&
              unit.args.length === 2 &&
              unit.args[1]?.replace(/^\.\//, '') === file)
          );
        } catch {
          return false;
        }
      });
  const required = spec.target
    ? targetFiles(spec.target)
    : creationTargets(spec).length
      ? creationTargets(spec)
      : spec.writable.length === 1
        ? spec.writable.slice()
        : [];
  const commandOnly = spec.commandOnly;
  const scope: WorkScope = {
    mode: commandOnly ? 'inspect' : 'change',
    primary: 'developer',
    advisors: spec.independentReview ? ['reviewer'] : [],
    environment: process.platform === 'win32' && !spec.bridge ? 'windows-appcontainer' : 'linux-container',
    approval,
    // An observation is of one immutable candidate. It does not prove
    // coverage of its files, or that an exit was successful.
    targets: commandOnly ? [spec.base] : spec.files,
    required: commandOnly || spec.units ? [] : required,
    checks: commandOnly ? [] : [{ id: 'unit', covers: selected ? [selected] : spec.files }],
    tools: {
      read: commandOnly ? executionTool(commandOnly) : 'read',
      edit: 'edit',
      ...(spec.createRoots?.length ? { create: 'create' } : {}),
      test: commandOnly === 'test' ? 'unused' : 'test',
      auxiliary: commandOnly ? [] : [...spec.extras, ...diagnostics(spec)],
    },
    ...(spec.createRoots ? { createRoots: spec.createRoots } : {}),
    minimum: { tokens: 1, costMicros: 0, durationMs: 1000 },
    optionalRequests: spec.mainReport ? 1 : 0,
  };
  const access = {
    remainingMs: Math.max(0, spec.expires - Date.now()),
    planning: !spec.direct,
    authorized: true,
    environment: scope.environment,
    capabilities: commandOnly
      ? [executionTool(commandOnly)]
      : [
          'read',
          'edit',
          ...(spec.createRoots?.length ? ['create'] : []),
          'test',
          ...spec.extras,
          ...diagnostics(spec),
        ],
  };
  // A batch may validate one complete module and hand the remaining ones
  // back to Main. Forecast all requested targets even when progress may be
  // partial. OWA still checks the actual scope and ledger at dispatch.
  const forecast = (capacity: typeof segment) =>
    assessWork(spec.units ? { ...scope, required } : scope, {
      ...access,
      ...capacity.perRun,
      requests: capacity.requests,
    });
  const initial = forecast(segment);
  const reservation = initial.fits ? segment : engineeringLimits(model, spec.context?.window, initial.need);
  const assessment = initial.fits ? initial : forecast(reservation);
  const groupCheck = commandOnly === 'command' ? undefined : groupSuite(spec.files, jsx);
  const covered =
    commandOnly === 'command'
      ? []
      : selected
        ? [selected]
        : spec.checkBase || (groupCheck && hash(timedSuite(groupCheck, spec.regression)) === hash(unit))
          ? spec.files
          : [];
  return { scope, assessment, ...reservation, selected, covered };
}

export function requireCapacity(spec: CapacitySpec, model: Pick<ModelSettings, 'provider' | 'rate'>) {
  const { assessment } = buildCapacity(spec, model, spec.base);
  if (assessment.issues.includes('coverage')) throw new TargetError('TARGET_COVERAGE');
  if (!assessment.fits) throw new TargetError('TARGET_BUDGET');
}

/** Only issued after the developer has settled, including all tool receipts. */
export class BuildStopped extends Error {
  readonly reason:
    | 'BUDGET'
    | 'PLAN_REJECTED'
    | 'NO_CHANGE'
    | 'NO_PROGRESS'
    | 'TARGET_MISMATCH'
    | 'TARGET_CONTENT';
  constructor(reason: BuildStopped['reason']) {
    super(reason);
    this.reason = reason;
  }
}

/** Reconstruct the exact authenticated candidate from its immutable chunks. */
export function pinnedEntries({ spec, content, chunks }: PinnedPlan): FileEntry[] {
  const entries: FileEntry[] = content.map((file, i) => {
    const name = spec.files[i];
    const bytes = chunks.get(file.name);
    requireThat(name && bytes && hash(['content', name]) === file.name, 'CONFLICT');
    return [name, new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(bytes)];
  });
  requireThat(treeDigest(entries) === spec.base, 'CONFLICT');
  return entries;
}

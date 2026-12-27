import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { activateCodingPack, codingManifest } from '@omnioperator/coding-pack';
import { discoverSuites, proposeIntegration } from '@omnioperator/coding-pack/governance-v1';
import { observedActions } from '@omnioperator/coding-pack/project-v2';
import { openTaskWorkbench } from '@omnioperator/coding-pack/workbench-v1';
import { createQualifiedDevelopmentKernel } from '@omnioperator/composition/qualification-v1';
import type { Command } from '@omnioperator/cp-contracts';
import {
  developmentLimits,
  bindScope,
  type FileEntry,
  hash,
  pathOf,
  type Scope,
  treeDigest,
} from '@omnioperator/cp-core';
import { createCodingHost } from '@omnioperator/engineering-host';
import { snapshotInput } from '@omnioperator/engineering-host/snapshot-v1';
import { openCandidateWorkspace } from '@omnioperator/engineering-host/workspace-v1';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { type Options, openProject } from '@omnioperator/owa-composition';
import { control } from '@omnioperator/owa-composition/control-v1';
import {
  assessWork,
  type WorkScope,
  withWorkScope,
  workResult,
} from '@omnioperator/owa-composition/module-v1';
import type { ProductProject, WorkspaceItem } from '@omnioperator/pd-contracts';
import { validate as checkRecord } from '@omnioperator/pd-contracts';
import { cleanText, requireThat } from '@omnioperator/product-core';
import { digest as storedDigest, type Journal } from '@omnioperator/product-store';
import { digest as frameDigest, fail, ok, type Result } from '@omnioperator/protocols';
import {
  bindingOf,
  describeContent,
  type ExecutionRef,
  manifestDigest,
  openContent,
} from '@omnioperator/protocols/isolation-v4';
import { defaults } from '@omnioperator/rt-budget';
import { gateway, type ModelSource } from '@omnioperator/rt-gateway';
import { bindObjective } from '@omnioperator/rt-gateway/turn-v1';
import type { Policy } from '@omnioperator/sb-contracts';
import { developmentResources, directoryPort, openContainer, openJournal } from '@omnioperator/sb-providers';
import { WorkspaceRegistry } from '@omnioperator/sb-workspace';
import { candidateFileLimit, type ModelBinding as ModelSettings } from '@omnioperator/wb-contracts';
import {
  absentFile,
  additionalChecks,
  checkable,
  candidateBytes,
  checkSuite,
  companionTests,
  declaredTest,
  extendedRegression,
  timedSuite,
  creationRoots,
  creationTargets,
  fitsCandidate,
  fixedSuite,
  groupSuite,
  maxBuildFileBytes,
  moduleChecks,
  type Regression,
  starterBase,
  starterFile,
  starterModules,
  testEntry,
  withinRoots,
} from './build-files.js';
import { ownsDefault } from './build-setup.js';
import {
  type BuildTarget,
  newTargets,
  pageRequest,
  plainName,
  requestBody,
  requestedTarget,
  TargetError,
  targetFiles,
} from './build-target.js';
import { summarizeCases } from './cases.js';
import { taskGroups, teamDriver } from './development-team.js';
import { diagnosticOutput, diagnostics } from './diagnostics.js';
import { parentRequests, sequential } from './dispatch-budget.js';
import {
  boundEngine,
  declaration,
  extensionFiles,
  managedDeclaration,
  matchesIndex,
  projectPins,
  validForModel,
  validity,
} from './environment.js';
import { checksum } from './link.js';
import { engineeringOutputLimit, engineeringSource } from './main.js';
import { projectMcp } from './mcp.js';
import { promptBytes, scopeSuffix } from './model-context.js';
import {
  type Continuation,
  existingModules,
  independentUnits,
  inventoryStamp,
  moduleTarget,
} from './module-progress.js';
import { observeTask, observeWorker } from './observed-work.js';
import { recordReview } from './review.js';
import { matchOperations } from './worker-receipts.js';
import { materialize, openSource, scope as snapshotScope } from './snapshot.js';
import {
  changeTokens,
  developmentWindow,
  diagnosticWallMs,
  engineeringLeaseMs,
  engineeringTimeouts,
} from './turn-budget.js';
import {
  type FailedTest,
  type Recheck,
  suiteController,
  policy as verificationPolicy,
} from './verification.js';
import { approvedWorkerHistory, observeMessages } from './worker-thread.js';
import { readSource } from './workspace.js';
import { workerPrompt } from './harness-prompts.js';

// Creation roots are a separate candidate-only grant. Original files use
// the exact read and write lists, including during restoration.
type WorkerScope = Scope & { create?: string[] };

function take<T>(r: Result<T>): T {
  if (!r.ok) throw Error('REVIEW');
  return r.value;
}
export function checkReference(ref: ExecutionRef) {
  return take(bindingOf(ref));
}
export function prepareBuild(
  directory: string,
  p: ProductProject,
  index: WorkspaceItem[],
  model: ModelSettings,
  workspaceRevision: number,
  identities: string[],
  blocks: string[][],
  mandate?: import('./collaboration.js').Mandate,
  recheck?: { check: Recheck; files: FileEntry[]; target?: BuildTarget | undefined },
  message = '',
  delivered?: string,
  direct = false,
  host?: {
    journal: Journal;
    run?: string;
    mainReport: boolean;
    allowBatch?: boolean;
    continuation?: Continuation | undefined;
    tuning?: import('./connections.js').TurnTuning;
  },
) {
  const journal = host?.journal;
  const link = host?.continuation;
  const requested = recheck
    ? recheck.target
    : link
      ? moduleTarget(
          link.units.flatMap((u) => u.required),
          link.creates,
        )
      : requestedTarget(message, () => index);
  // Rechecks consume the immutable candidate. Keep the original target only
  // as policy metadata and never reopen its creation scope here.
  const namedText = !recheck && requested && plainName(requested.file) ? requested : undefined;
  const target = namedText?.file ?? starterFile(requestBody(message));
  const config = declaration(directory, p.id, target);
  const { cfg, raw, project, term, extensions, https, image, executableDigest, catalogRows, explicit } =
    config;
  // An existing approval is checked again against the complete disclosure in
  // runs.ts. A recheck must be the exact job that the saved instruction owns.
  const now = journal?.now() ?? Date.now();
  const approval = host?.run && journal?.get<{ state: string; expires: number }>('approval', host.run);
  const follow =
    recheck && journal?.get<{ job?: string; approved?: string }>('save-request', recheck.check.run);
  const continuing = !!(
    host?.run &&
    ((approval && approval.state === 'approved' && approval.expires > now) ||
      (follow?.job === host.run && follow.approved))
  );
  const { expires, admission, startBefore } = developmentWindow(config.expires, config.duration, continuing);
  requireThat(validForModel(config, model) && validity(admission, now) === 'declared', 'DENIED');
  if (link) {
    requireThat(
      journal &&
        journal.generation === link.generation &&
        link.configDigest === checksum(raw) &&
        link.trust === p.revision &&
        link.inventory === inventoryStamp(journal) &&
        ownsDefault(journal, directory, raw),
      'CONFLICT',
    );
    // A saved sibling is outside the remaining worker's read scope. An
    // external change there must stop admission before the next model call.
    if (!recheck) requireThat(link.inventory === inventoryStamp(journal, p.path), 'CONFLICT');
  } else
    requireThat(cfg['managed'] !== 'wb-1' || matchesIndex(config, workspaceRevision, delivered), 'CONFLICT');
  if (process.platform === 'linux') boundEngine(directory, config, p.revision);
  const bridge =
    process.platform === 'linux' ? undefined : projectPins(directory, config, p.revision).environment;
  // A fresh document is scoped to this approval only. Never amend a manual
  // declaration, include the default page, or copy it into the candidate.
  const fresh = namedText?.create === true;
  const automatic = !!journal && managedDeclaration(cfg) && ownsDefault(journal, directory, raw);
  const development =
    automatic &&
    !recheck &&
    !term &&
    !namedText &&
    !extensions.length &&
    cfg['language'] !== 'clangd' &&
    !mandate &&
    !cfg['independentReview'];
  const creationFiles = recheck
    ? []
    : link
      ? link.creates
      : requested
        ? newTargets(requested)
        : config.starter
          ? starterModules(requestBody(message), target)
          : [];
  const scopedText = namedText && (fresh || !config.writable.includes(namedText.file));
  if (!recheck && requested && !namedText) {
    if (creationFiles.some((file) => index.some((row) => row.file.toUpperCase() === file.toUpperCase())))
      throw new TargetError('TARGET_EXISTS');
    if (
      (!link && config.starter && creationFiles.length !== targetFiles(requested).length) ||
      (!config.starter && creationFiles.length && !automatic)
    )
      throw new TargetError('TARGET_SCOPE');
  }
  if (
    scopedText &&
    (!journal ||
      !managedDeclaration(cfg) ||
      !ownsDefault(journal, directory, raw) ||
      (!fresh &&
        !index.some(
          (item) => item.file === namedText.file && item.size > 0 && item.size <= maxBuildFileBytes,
        )))
  )
    throw new TargetError('TARGET_SCOPE');
  // The automatically chosen entry point is a default, not an extra
  // target. Bind even a single explicitly named source to its own check.
  // Preserve every manual declaration and its original check.
  const requestedFiles = requested ? targetFiles(requested) : creationFiles;
  const supporting =
    link && !recheck
      ? link.units.flatMap((unit) => unit.files.filter((file) => !unit.required.includes(file)))
      : automatic && !config.starter && !recheck && !namedText
        ? existingModules(message, index, requestedFiles)
        : [];
  const group =
    !recheck && link
      ? link.units.flatMap((u) => u.files)
      : supporting.length
        ? [...requestedFiles, ...supporting]
        : !recheck &&
            !namedText &&
            requestedFiles.length &&
            (config.starter ||
              (automatic &&
                (creationFiles.length ||
                  requestedFiles.length > 1 ||
                  !config.writable.includes(requestedFiles[0] ?? ''))))
          ? requestedFiles
          : undefined;
  const checks = group ? moduleChecks(group, development ? creationFiles : []) : undefined;
  const groupCheck = checks?.suite;

  if (
    group &&
    (!groupCheck ||
      !group.every(
        (f) =>
          creationFiles.includes(f) ||
          index.some((item) => item.file === f && item.size > 0 && item.size <= maxBuildFileBytes),
      ))
  )
    throw new TargetError('TARGET_SCOPE');
  // pendingRecheck has already checked the approval, source seal, policy
  // and operation receipts. Reconstruct the independent input from that
  // original disclosure and the pinned index, never from candidate paths.
  const original = recheck
    ? journal?.need<{
        spec: {
          project: string;
          files: string[];
          writable: string[];
          base: string;
          suite: Command;
          workspaceRevision: number;
          configDigest: string;
          target?: BuildTarget;
          create?: string;
          createFiles?: string[];
          createRoots?: string[];
          checkBase?: string[];
          regression?: Regression;
          verification?: string;
        };
      }>('disclosure', recheck.check.run).spec
    : undefined;
  const originalFiles = new Set(original?.files);
  const verifiedFiles = new Set(recheck?.files.map(([file]) => file));
  if (recheck)
    requireThat(
      original &&
        original.project === p.id &&
        !original.verification &&
        original.workspaceRevision === workspaceRevision &&
        original.configDigest === checksum(raw) &&
        manifestBinding(original.target ?? null) === manifestBinding(requested ?? null) &&
        recheck.files.length >= original.files.length &&
        originalFiles.size === original.files.length &&
        verifiedFiles.size === recheck.files.length &&
        original.files.every((file) => verifiedFiles.has(file)) &&
        recheck.files.every(([file]) => originalFiles.has(file) || withinRoots(file, original.createRoots)) &&
        original.writable.every((f) => originalFiles.has(f)),
      'CONFLICT',
    );
  const files = original?.files ?? group ?? (scopedText ? [namedText.file] : config.files);
  const writable = original?.writable ?? group ?? (scopedText ? [namedText.file] : config.writable);
  const permitted = group ?? (requested ? targetFiles(requested) : writable);
  const regression =
    original?.regression ?? (development && permitted.length ? ('behavior-v3' as const) : undefined);
  if (!recheck && !requested && writable.every(plainName) && pageRequest(message))
    throw new TargetError('TARGET_SCOPE');
  if (!recheck && requested && !targetFiles(requested).every((file) => writable.includes(file)))
    throw new TargetError('TARGET_SCOPE');
  if (
    !recheck &&
    requested?.create &&
    index.some((item) => item.file.toUpperCase() === requested.file.toUpperCase())
  )
    throw new TargetError('TARGET_EXISTS');
  if (config.starter && namedText && !fresh) throw new TargetError('TARGET_SCOPE');
  const starters = original ? creationTargets(original) : creationFiles;
  const starterPaths = new Set(starters);
  requireThat(files.length <= candidateFileLimit, 'BUDGET');
  const positions = new Map(index.map((item, i) => [item.file, i]));
  let remainingBytes: number = candidateBytes;
  const entries: FileEntry[] = files.map((f) => {
    if (starterPaths.has(f)) {
      try {
        return starterBase(p.path, f, index);
      } catch {
        throw new TargetError('TARGET_EXISTS');
      }
    }
    const at = positions.get(f) ?? -1;
    const old = index[at];
    requireThat(old && old.size <= maxBuildFileBytes, 'CONFLICT');
    remainingBytes -= old.size;
    requireThat(remainingBytes >= 0, 'BUDGET');
    return [f, readSource(p.path, old, identities[at]).text];
  });
  // Discover only co-located tests declaring a supported runner for this approved source set.
  // Never run an unrelated Jest/Vitest suite, add an existing test to
  // writable, or rediscover project files during independent verification.
  if (regression && !original) {
    const included = new Set(files);
    for (const file of companionTests(
      permitted,
      index.map((item) => item.file),
    )) {
      const at = positions.get(file) ?? -1;
      const item = index[at];
      if (!item || included.has(file) || item.size > maxBuildFileBytes) continue;
      const text = readSource(p.path, item, identities[at]).text;
      if (declaredTest(file, text)) {
        remainingBytes -= item.size;
        requireThat(remainingBytes >= 0 && entries.length < candidateFileLimit, 'BUDGET');
        entries.push([file, text]);
      }
    }
  }
  requireThat(entries.length <= candidateFileLimit, 'BUDGET');
  if (recheck) {
    const { check, files: candidate } = recheck;
    // CP exports its tree in sorted path order. The approval also binds
    // command argv order. Compare by path, then restore the approved order.
    const byFile = new Map(candidate);
    const editable = new Set(writable);
    requireThat(
      original &&
        p.revision === check.trust &&
        treeDigest(entries) === original.base &&
        byFile.size >= entries.length &&
        treeDigest(candidate) === check.candidate,
      'CONFLICT',
    );
    for (const [file, text] of candidate) {
      pathOf(file);
      requireThat(
        text.isWellFormed() && !text.includes('\0') && Buffer.byteLength(text) <= maxBuildFileBytes,
        'BUDGET',
      );
      if (!originalFiles.has(file)) {
        requireThat(withinRoots(file, original?.createRoots), 'DENIED');
        absentFile(p.path, file, index);
        entries.push([file, text]);
      }
    }
    requireThat(byFile.size === entries.length, 'CONFLICT');
    for (const [i, [file, source]] of entries.entries()) {
      const text = byFile.get(file);
      requireThat(
        typeof text === 'string' &&
          Buffer.byteLength(text) <= maxBuildFileBytes &&
          (!originalFiles.has(file) || editable.has(file) || text === source),
        'CONFLICT',
      );
      entries[i] = [file, text];
    }
  }
  const chosen = explicit ? undefined : discoverSuites(entries, catalogRows, () => treeDigest(entries));
  if (chosen) requireThat(chosen.unresolved.length === 0 && chosen.suites.length === 1, 'CONFLICT');
  const selectedSuite =
    (original && fixedSuite(original.suite, regression)) ??
    groupCheck ??
    (namedText && (scopedText || (managedDeclaration(cfg) && cfg['checkFile'] === namedText.file))
      ? checkSuite(namedText.file, true, namedText.lines)
      : (explicit ?? fixedSuite(catalogRows.find((r) => r.id === chosen?.suites[0])?.command)));
  const suite = original ? selectedSuite : timedSuite(selectedSuite, regression);
  const extras: string[] = [];
  for (const e of extensions) {
    const names = extensionFiles(e);
    const approved = names.map((name) => entries.find(([f]) => f === name));
    requireThat(
      approved.every((v) => v && !writable.includes(v[0])) &&
        hash(e.kind === 'https' ? [approved, https] : approved) === e.digest,
      'DENIED',
    );
    extras.push(e.kind === 'skill' ? 'skill' : 'mcp_query');
  }
  if (cfg['language'] === 'clangd') extras.push('symbols', 'definition');
  requireThat(fitsCandidate(entries), 'BUDGET');
  requireThat(workspaceRevision > 0, 'CONFLICT');
  if (recheck) extras.length = 0;
  const chunks = new Map<string, Uint8Array>();
  const content = entries.map(([name, text]) => {
    const key = hash(['content', name]);
    const bytes = new TextEncoder().encode(text);
    chunks.set(key, bytes);
    return take(describeContent(key, bytes));
  });
  requireThat(!mandate?.kinds.length || cfg['independentReview'] === true, 'DENIED');
  // Work never bypasses a project-mandated second reviewer or a delegation.
  if (direct && (mandate || cfg['independentReview'] === true)) throw Error('SUPER_REQUIRED');
  const checkBase = original?.checkBase ?? original?.files ?? checks?.primary ?? files;
  const units =
    !recheck &&
    !direct &&
    automatic &&
    host?.mainReport &&
    host.allowBatch &&
    !mandate &&
    !sequential(message) &&
    !extras.length &&
    !cfg['independentReview'] &&
    !term
      ? independentUnits(
          link?.units.map((u) => u.files) ?? taskGroups({ writable: permitted }, message),
          requestedFiles,
        )
      : undefined;
  const spec = {
    ...(units && { units }),
    ...(development && permitted.length && { diagnostic: 'bash-v1' as const }),
    ...(regression && { regression }),

    ...(supporting.length && { supporting }),
    ...(host?.tuning && !recheck && { context: { ...host.tuning, historyUnits: 0 } }),
    ...(direct ? { direct: true as const } : {}),
    ...(!recheck && creationFiles.length ? { create: creationFiles[0], createFiles: creationFiles } : {}),
    ...(requested && { target: requested }),
    ...(host?.mainReport && !direct && !recheck && { mainReport: true as const }),
    ...(recheck ? { verification: recheck.check.run } : {}),
    ...(mandate ? { mandate } : {}),
    configDigest: checksum(raw),
    ...(chosen ? { testSelection: { catalog: chosen.catalogDigest, suites: chosen.suites } } : {}),
    extras,
    extensions,
    ...(https ? { https } : {}),
    ...(term ? { terminal: term.binding } : {}),
    ...(!recheck && cfg['independentReview'] === true ? { independentReview: true as const } : {}),
    ...(model.provider === 'go'
      ? { disclose: 'go' as const }
      : model.provider !== 'local'
        ? { disclose: 'remote' as const }
        : {}),
    ...(bridge ? { bridge } : {}),
    ...(cfg['inventoryDigest'] !== undefined
      ? { mirror: snapshotScope(cfg['inventoryDigest'], index, blocks) }
      : {}),
    project,
    workspaceRevision,
    manifest: take(manifestDigest(content)),
    image,
    executableDigest,
    files: entries.map(([name]) => name),
    writable: recheck ? [] : permitted,
    createRoots: recheck || namedText || !automatic ? [] : creationRoots(permitted),
    ...(checkBase && entries.length > checkBase.length && { checkBase }),
    base: treeDigest(entries),
    suite,
    expires,
    ...(startBefore !== undefined &&
      !(follow && follow.job === host?.run && follow.approved) && { startBefore }),
  };
  if (recheck) requireThat(verificationPolicy(spec) === recheck.check.policy, 'CONFLICT');
  if (!recheck && message && !fitsInstruction(spec, model, message + scopeSuffix(spec)))
    throw new TargetError('MODEL_CONTEXT');
  return { spec, content, chunks };
}
export type Plan = ReturnType<typeof prepareBuild>;
// Preserve every previously issued binding. Large scope metadata is
// authenticated with the product's canonical digest inside a tagged frame.
function manifestBinding(value: unknown) {
  const single = frameDigest('engineering.v1', value);
  if (single.ok) return single.value;
  requireThat(single.error.code === 'LIMIT', 'INVALID');
  return hash(['engineering.manifest.v2', storedDigest(value)]);
}
export function inputBinding(spec: Plan['spec']) {
  return manifestBinding([spec.files, spec.mirror ?? null]);
}
export function outputBinding(spec: Plan['spec']) {
  return spec.createRoots?.length || spec.checkBase
    ? manifestBinding([spec.writable, spec.createRoots ?? [], spec.checkBase ?? null])
    : manifestBinding(spec.writable);
}
export function prepareTeam(
  db: Journal,
  id: string,
  plan: Plan,
  meter: Instrument,
  s: ModelSettings,
  live: () => boolean,
) {
  return teamDriver(db, id, plan, meter, s, proposeIntegration, live);
}

// OW planning may ask once more with a fixed repair suffix. Only replace
// the top-level field of the exact serialized plan, never arbitrary text.
export function expandPlan(raw: string, reference: string, text: string) {
  const suffix = ' Correct invalid structure or references.';
  const end = raw.endsWith(suffix) ? suffix : '';
  const body = raw.slice(0, raw.length - end.length);
  let plan: { kind: unknown; objective: unknown; criteria: unknown; profiles: unknown; instruction: unknown };
  try {
    plan = JSON.parse(body);
  } catch {
    throw Error('DENIED');
  }
  requireThat(
    plan?.kind === 'plan' &&
      plan.objective === reference &&
      typeof plan.criteria === 'string' &&
      Array.isArray(plan.profiles) &&
      typeof plan.instruction === 'string' &&
      JSON.stringify({
        kind: plan.kind,
        objective: reference,
        criteria: plan.criteria,
        profiles: plan.profiles,
        instruction: plan.instruction,
      }) === body,
    'DENIED',
  );
  return JSON.stringify({ ...plan, objective: text }) + end;
}
export type Instrument = {
  context?: import('./model-context.js').PromptContext;
  assigned?: () => void;
  guidance?: import('./team-tasks.js').Guidance;
  reserve?: import('./team-tasks.js').Reserve;
  available?: () => number;
  credential?: () => string;
  failure?: (reason: string) => void;
  started: () => void;
  usage: (n: number) => void;
  valid: () => boolean;
};

// RT10 deliberately keeps each segment within its frozen 1.0.0 contract.
// Managed engineering runs continue on the same Worker after a settled
// segment, so the total task is not capped at this number.
const executionSlots = 512;
export function engineeringLimits(
  s: Pick<ModelSettings, 'provider' | 'rate'> & Partial<Pick<ModelSettings, 'tokens'>>,
  _files = 1,
  window = defaults.window,
) {
  const tools = executionSlots;
  const tokens = s.tokens ?? changeTokens;
  // OW24 is a closed scheduling budget. Only the runtime limits carry the
  // provider's per-response cap, including for the Main planning request.
  const perRun: Options['perRun'] = {
    tokens,
    // RT rounds individual requests up, while PD charges the settled total.
    costMicros: Math.ceil((tokens * s.rate) / 1000000) + 512,
    steps: executionSlots,
    tools,
  };
  const limits = {
    ...defaults,
    ...perRun,
    runMs: engineeringLeaseMs,
    ...engineeringTimeouts,
    window,
    output: Math.min(engineeringOutputLimit(s.provider), Math.floor(window / 2)),
    parallel: 1,
    batch: 1,
    retries: 0,
  };
  return { perRun, limits };
}

const developerSystem = workerPrompt;
const developerCriteria = 'Verified unit suite on the final candidate.';

// RT receives the scoped objective inside a JSON assignment, itself a
// string in the model request. Both escaping layers and the full output
// allowance are mandatory. Use a lower bound here so optional history or
// a later tool observation cannot reject an otherwise usable instruction.
export function fitsInstruction(
  spec: Pick<Plan['spec'], 'context' | 'writable'>,
  model: Pick<ModelSettings, 'provider' | 'rate'>,
  objective: string,
): boolean {
  const { limits } = engineeringLimits(model, spec.writable.length, spec.context?.window);
  const assignment = JSON.stringify({ objective, inputs: [], criteria: developerCriteria, format: 'json' });
  return (
    Array.from(assignment).length <= 65536 &&
    promptBytes(assignment) + promptBytes(developerSystem) + limits.output <=
      Math.min(limits.window, limits.tokens)
  );
}

export function requiredRequests(spec: Plan['spec'], text: string) {
  const groups = spec.units?.length ?? taskGroups(spec, text).length;
  return (groups > 1 ? groups : 0) + parentRequests(spec, groups) + Number(!spec.direct);
}

// A fixed syntax check has a specific input. A project suite is not line or per-file coverage.
export function buildCapacity(
  spec: Plan['spec'],
  model: Pick<ModelSettings, 'provider' | 'rate'>,
  approval: string,
) {
  const { perRun } = engineeringLimits(model, spec.writable.length);
  const unit = spec.suite;
  const selected = spec.checkBase
    ? undefined
    : spec.files.find((file) => {
        if (!checkable.test(file) || testEntry.test(file)) return false;
        try {
          return (
            hash(timedSuite(checkSuite(file, true, spec.target?.lines), spec.regression)) === hash(unit) ||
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
  const scope: WorkScope = {
    mode: 'change',
    primary: 'developer',
    advisors: spec.independentReview ? ['reviewer'] : [],
    environment: 'linux-container',
    approval,
    targets: spec.files,
    required: spec.units ? [] : required,
    checks: [{ id: 'unit', covers: selected ? [selected] : spec.files }],
    tools: {
      read: 'read',
      edit: 'edit',
      ...(spec.createRoots?.length ? { create: 'create' } : {}),
      test: 'test',
      auxiliary: [...spec.extras, ...diagnostics(spec)],
    },
    createRoots: spec.createRoots,
    minimum: { tokens: 1, costMicros: 0, durationMs: 1000 },
    optionalRequests: spec.mainReport ? 1 : 0,
  };
  const assessment = assessWork(scope, {
    ...perRun,
    requests: perRun.steps,
    remainingMs: Math.max(0, spec.expires - Date.now()),
    planning: !spec.direct,
    authorized: true,
    environment: scope.environment,
    capabilities: [
      'read',
      'edit',
      ...(spec.createRoots?.length ? ['create'] : []),
      'test',
      ...spec.extras,
      ...diagnostics(spec),
    ],
  });
  const groupCheck = groupSuite(spec.files);
  const covered = selected
    ? [selected]
    : spec.checkBase || (groupCheck && hash(timedSuite(groupCheck, spec.regression)) === hash(unit))
      ? spec.files
      : [];
  return { scope, assessment, perRun, selected, covered };
}
export function requireCapacity(spec: Plan['spec'], model: Pick<ModelSettings, 'provider' | 'rate'>) {
  const { assessment } = buildCapacity(spec, model, spec.base);
  if (assessment.issues.includes('coverage')) throw new TargetError('TARGET_COVERAGE');
  if (!assessment.fits) throw new TargetError('TARGET_BUDGET');
}

// Only issued after the developer has settled, including all tool receipts.
// Interruptions, unknown effects and lost replies never use this path.
export class BuildStopped extends Error {
  readonly reason: 'PLAN_REJECTED' | 'NO_CHANGE' | 'NO_PROGRESS' | 'TARGET_MISMATCH' | 'TARGET_CONTENT';
  constructor(reason: BuildStopped['reason']) {
    super(reason);
    this.reason = reason;
  }
}
export function pinnedEntries({ spec, content, chunks }: Plan): FileEntry[] {
  const entries: FileEntry[] = content.map((file, i) => {
    const name = spec.files[i],
      bytes = chunks.get(file.name);
    requireThat(name && bytes && hash(['content', name]) === file.name, 'CONFLICT');
    return [name, new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(bytes)];
  });
  requireThat(treeDigest(entries) === spec.base, 'CONFLICT');
  return entries;
}

export async function build(
  directory: string,
  db: Journal,
  id: string,
  objective: string,
  s: ModelSettings,
  plan: Plan,
  instrument: Instrument,
  signal: AbortSignal,
  upstream?: ModelSource,
) {
  requireThat(process.platform === 'linux', 'UNAVAILABLE');
  const { spec, content, chunks } = plan;
  requireThat(!spec.direct || (!spec.mandate && !spec.independentReview), 'DENIED');
  const { image, executableDigest } = spec;
  const ticket = checkRecord('pd12', db.need('approval', id));
  requireThat(
    ticket.run === id &&
      ticket.project === db.project &&
      ticket.action === 'execute' &&
      ticket.state === 'approved' &&
      ticket.expires > Date.now(),
    'DENIED',
  );
  // Reconstruct the pinned source from the already authenticated content
  // parts before opening the container. This lets the guest receive one
  // immutable snapshot while the later channel read still verifies the same
  // parts and tree digest.
  const initialEntries = pinnedEntries(plan);
  const writablePaths = new Set(spec.writable);
  // A small host/guest clock offset must not put a valid grant beyond
  // the kernel's one-day identity bound. Never extend either signed date.
  const expires = Math.min(spec.expires, ticket.expires, Date.now() + engineeringLeaseMs);
  const live = () =>
    Date.now() < expires &&
    !signal.aborted &&
    instrument.valid() &&
    db.get<number>('workspace', 'revision') === spec.workspaceRevision;
  requireThat(live(), 'DENIED');
  if (spec.mirror && !upstream) {
    const trust = db.need<{ trust: number }>('binding', id).trust;
    const src = openSource(db, spec.mirror, live);
    const summary = await materialize(
      join(directory, 'snapshots', String(trust)),
      id,
      spec.mirror,
      src.entries,
      live,
      async (keys) => src.read(keys),
    );
    src.verify();
    db.atomic(() => db.put('materialized', id, { ...summary, run: id, trust }));
  }
  const dir = join(directory, 'jobs', id),
    pool = join(dir, 'pool'),
    root = join(pool, 'work'),
    scratch = join(dir, 'scratch'),
    storage = join(dir, 'kernel'),
    database = join(dir, 'isolation'),
    output = join(root, 'out');
  mkdirSync(join(directory, 'jobs'), { recursive: true, mode: 0o700 });
  for (const path of [dir, pool, root, output, scratch, storage, database]) mkdirSync(path, { mode: 0o700 });
  // The fixed guest is loaded as data for the container and never executed by the host.
  const guest = readFileSync(
    new URL('./development-guest.js', import.meta.resolve('@omnioperator/sb-providers')),
  );
  writeFileSync(join(root, 'start.mjs'), guest, { flag: 'wx', mode: 0o600 });
  // Keep the authenticated candidate in one immutable input. Tool plans can
  // then reference this snapshot instead of duplicating a large file in every
  // request frame.
  // Reserve room for output, the assignment, tool definitions and the
  // developer instructions. Narrow windows need smaller authenticated pages.
  const pageBytes = Math.min(
    16384,
    Math.max(512, Math.floor((spec.context?.window ?? defaults.window) / 2) - 3072),
  );
  // Give the authenticated reader an opportunity to process renewals between
  // independent CPU-heavy digest passes on large inputs.
  await delay(0, undefined, { signal });
  const candidateSnapshot = snapshotInput(initialEntries, pageBytes);
  writeFileSync(join(root, 'candidate.json'), candidateSnapshot, { flag: 'wx', mode: 0o600 });
  const options = {
    root,
    inputs: ['start.mjs', 'candidate.json'],
    image,
    executableDigest,
    spaceId: id,
    targetId: 'root',
    bootId: randomUUID(),
  };
  await delay(0, undefined, { signal });
  const probe = await openContainer(options);
  requireThat(probe.ok, 'UNAVAILABLE');
  const { workspace, identity, inputDigest } = probe.value;
  const ref: ExecutionRef = {
    version: '4.0.0',
    project: db.project,
    job: id,
    snapshot: spec.base,
    manifest: spec.manifest,
    workspaceRevision: spec.workspaceRevision,
    guest: hash(identity),
    bootId: options.bootId,
    generation: db.generation,
    toolchain: hash([image, executableDigest, spec.suite]),
    inputs: inputBinding(spec),
    outputs: outputBinding(spec),
    delivery: hash(['candidate-only', id]),
    approval: ticket.digest,
    until: expires,
  };
  const binding = take(bindingOf(ref));
  db.atomic(() => db.put('execution-ref', id, { ref, binding }));
  const channel = take(
    openContent(ref, content, {
      now: Date.now,
      current: (value) =>
        value === binding && live() && db.get<number>('workspace', 'revision') === spec.workspaceRevision,
      read: (name, start, length) => {
        const bytes = chunks.get(name);
        requireThat(bytes, 'DENIED');
        return bytes.subarray(start, start + length);
      },
    }),
  );
  let entries: FileEntry[];
  try {
    await delay(0, undefined, { signal });
    entries = [];
    let processed = 0;
    for (const [i, file] of content.entries()) {
      const name = spec.files[i];
      requireThat(name && hash(['content', name]) === file.name, 'CONFLICT');
      const parts = [];
      for (const part of file.parts) {
        const data = take(channel.read(part));
        parts.push(data);
        processed += data.length;
        if (processed >= 4 * 1024 * 1024) {
          await delay(0, undefined, { signal });
          processed = 0;
        }
      }
      const text = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(parts));
      // pinnedEntries has already proved the whole tree. Exact equality
      // binds each authenticated block without hashing that tree a second time.
      requireThat(initialEntries[i]?.[0] === name && initialEntries[i]?.[1] === text, 'CONFLICT');
      entries.push([name, text]);
    }
    requireThat(entries.length === initialEntries.length, 'CONFLICT');
    await delay(0, undefined, { signal });
  } finally {
    channel.close();
  }
  const registry = new WorkspaceRegistry(
    take(directoryPort({ pool, scratch, protectedPaths: [storage, database] })),
  );
  const registration = take(
    registry.register('work', {
      targetId: 'root',
      revision: 1,
      readable: ['.'],
      writable: ['out'],
      denied: [],
    }),
  );
  const policy: Policy = {
    revision: 1,
    backendId: 'linux-container',
    backendRevision: 1,
    mode: 'workspace-write',
    requirements: {
      features: [
        'read',
        'tree',
        'stop',
        'offline',
        'wallMs',
        'outputBytes',
        'concurrent',
        'write',
        'scratchBytes',
        'memoryBytes',
      ],
    },
    workspace: { ...workspace, writable: ['out'] },
    program: { executable: 'node', executableDigest, cwd: '.', args: ['start.mjs'], environment: [] },
    // Managed reads and edits have their own 60-second intent deadline.
    budget: {
      wallMs: diagnostics(spec).length
        ? diagnosticWallMs
        : extendedRegression(spec.regression)
          ? developmentLimits.testWindowMs + 10_000
          : 55000,
      outputBytes: 4096,
      concurrent: 1,
      ...developmentResources,
    },
    network: { mode: 'offline', routes: [] },
    credentials: [],
  };
  const journal = take(openJournal(database));
  const subject = { spaceId: id, principalId: 'worker' };
  const principals = (['identity', 'approval', 'audit', 'grants', 'review'] as const).map((role) => ({
    role,
    actor: { spaceId: id, principalId: 'owner' },
  }));
  let primary: ReturnType<typeof createCodingHost> | undefined;
  let workbench: ReturnType<typeof openTaskWorkbench> | undefined;
  const auxKeys = new Set<string>();
  let active = '',
    assigned = '',
    scope: WorkerScope | undefined;
  const baseTools = ['read', 'edit', 'test'];
  const tools = spec.verification
    ? ['test']
    : [...baseTools, ...(spec.createRoots?.length ? ['create'] : []), ...spec.extras, ...diagnostics(spec)];
  const pack = activateCodingPack(
    { project: id, revision: 1, expires, packages: ['coding'], permissions: baseTools },
    Date.now,
    (h) => live() && h === hash(codingManifest()),
    async () => {},
  );
  const candidate = openCandidateWorkspace(id, 'owner', scratch, {
    allow: (d) => d === active && live(),
    now: Date.now,
  });
  const kernel = take(
    createQualifiedDevelopmentKernel(
      {
        principals,
        storage: { kind: 'sqlite', directory: storage },
        host: { maxTimeoutMs: Math.max(60000, policy.budget.wallMs + 10000) },
      },
      {
        version: '2.0.0',
        source: { kind: 'linux-container', options },
        policy,
        inputDigest,
        identity,
        journal,
        registry,
        capacity: policy.budget,
        limits: () =>
          ok({
            host: structuredClone(policy),
            grant: structuredClone(policy),
            registration,
            validUntil: expires,
          }),
      },
      (r) => live() && r.scope === active && r.assignment === assigned && r.generation === db.generation,
    ),
  );
  try {
    take(await kernel.kernel.start());
    const api = take(kernel.kernel.management()),
      admin = take(api.admin('approval', id));
    const connected = take(await api.connect(take(api.admin('identity', id)), subject, expires));
    // Keep the expensive container refresh outside K06. This does not start
    // an operation, relax the fresh probe or authorize a retry of a write.
    const client: typeof connected = {
      ...connected,
      async submit(grantId, request) {
        const binding = request.args['binding'];
        if (typeof binding !== 'string' || !live()) return fail('DENIED');
        const ready = await kernel.prepareQualification(binding);
        if (!ready.ok) return fail('ISOLATION');
        if (!live()) return fail('DENIED');
        return connected.submit(grantId, request);
      },
    };
    const grant = take(
      await api.grant(take(api.admin('grants', id)), {
        subject,
        action: 'invoke',
        capability: { name: 'sandbox.run', version: '3.0.0', generation: 1 },
        approval: true,
        targetId: 'root',
        until: expires,
      }),
    );
    const { perRun, limits } = engineeringLimits(s, spec.writable.length, spec.context?.window);
    const requests = spec.mandate?.kinds ?? [];
    const replacing = requests.includes('takeover');
    const checks = new Map<string, string>();
    function confirm(kind: (typeof requests)[number], facts: unknown) {
      requireThat(live() && requests.includes(kind) && !checks.has(kind), 'REVIEW');
      checks.set(kind, hash([id, kind, ticket.digest, facts]));
    }
    // The scheduler conservatively holds a cancelled attempt's entire
    // reservation. Provision for that attempt before starting, never reclaim
    // unknown usage. Tool access and project spend remain independently gated.
    const slots = replacing ? 4 : spec.independentReview ? 3 : 2;
    const budget = {
      // OWA reserves each profile separately before release. Model spending
      // still uses the one product hold and the user's per-turn limits.
      tokens: slots * perRun.tokens,
      costMicros: slots * perRun.costMicros,
      steps: slots * perRun.steps,
      tools: slots * perRun.tools,
    };
    const actual = spec.verification
      ? suiteController(s.model, spec.direct)
      : (upstream ??
        engineeringSource(
          s,
          db.project,
          id,
          spec.extras,
          spec,
          instrument.credential,
          instrument.failure,
          observeMessages(db, id, spec.files, true, instrument.assigned, initialEntries),
          db.get<{ text: string }>('input', id)?.text ?? objective,
          !spec.verification
            ? approvedWorkerHistory(db, id, objective.slice(spec.context?.historyUnits ?? 0))
            : undefined,
          prepareTeam(db, id, plan, instrument, s, live),
          instrument,
        ));
    // A bridge has a single authenticated model lane. Workers may overlap
    // computation, but metering and stream replies must stay paired.
    let lane = Promise.resolve();
    const source: ModelSource = {
      model: s.model,
      async *stream(req, inner) {
        const turn = Promise.withResolvers<void>();
        const previous = lane;
        lane = turn.promise;
        await previous;
        try {
          requireThat(live() && !inner.aborted, 'DENIED');
          const current = AbortSignal.any([inner, signal]);
          const prepared = upstream ? req : await projectMcp(req, spec, db, id, live, current);
          requireThat(live() && !current.aborted, 'DENIED');
          if (!spec.verification && upstream) instrument.started();
          for await (const f of actual.stream(prepared, current)) {
            if (upstream && !spec.verification && f.kind === 'usage' && f.usage)
              instrument.usage(f.usage.input + f.usage.output);
            yield f;
          }
        } finally {
          turn.resolve();
        }
      },
    };
    let reviewerId = '',
      previousReviewer = '';
    const reviewAccess = new Set<string>();
    let held = false,
      stopped = false;
    // Hold the original reviewer before any provider dispatch. This profile
    // has no tools, grants, physical workspace or ability to claim K12 leases.
    const heldSource: ModelSource = {
      model: s.model,
      async *stream(_, cancel) {
        held = true;
        if (!cancel.aborted)
          await new Promise<void>((resolve) =>
            cancel.addEventListener('abort', () => resolve(), { once: true }),
          );
        stopped = cancel.aborted;
        if (!stopped) throw Error('REVIEW');
        return;
      },
    };
    const approved = bindObjective(
      cleanText(objective.slice(spec.context?.historyUnits ?? 0)) + scopeSuffix(spec),
    );
    const runtime = runtimeAdapter({ memory: true, maxWorkers: 2 }, (assignment, profile, ws) => {
      requireThat(!spec.direct || profile === 'developer', 'DENIED');
      const main = profile === 'main';
      const reviewer = spec.independentReview && profile === 'reviewer';
      const hold = reviewer && replacing && !previousReviewer;
      const system = reviewer
        ? 'Independent reviewer. Inspect the acceptance criteria only. Do not claim to have run code. Give a concrete regression check and its expected result. Return only JSON {"summary":"a concrete check with expected behavior","remaining":[],"artifacts":[],"requests":[],"risks":[]}.'
        : main && spec.independentReview
          ? 'Plan exactly TWO independent parallel tasks. Keep local, profile, criteria and requires exactly as shown. No prose or Markdown. Return only this JSON array with both objectives filled in. [{"local":"repair","profile":"developer","objective":"briefly summarize the change, paths and constraints","criteria":"pass unit","requires":[]},{"local":"review","profile":"reviewer","objective":"propose a regression check with expected behavior for this change","criteria":"independent verification strategy","requires":[]}]'
          : main
            ? 'Return only this one-task JSON array. Replace only the objective with a concrete task in the user’s language. End at the closing bracket. [{"local":"repair","profile":"developer","objective":"describe the requested change and checks","criteria":"pass unit","requires":[]}]'
            : developerSystem;
      const agent = {
        id: assignment,
        identity: subject,
        bindings: [],
        config: {
          definition: { id: 'coding', revision: 1, model: s.model, system, tools: [] },
          limits: { ...limits },
          price: { input: s.rate, output: s.rate, cached: s.rate, revision: 1 },
          ...(main || reviewer
            ? {}
            : {
                continueOnLimit: true,
                requireToolUse: true,
                requireFinalTool: true,
                requiredTools: spec.verification ? ['test'] : ['edit', 'test'],
              }),
        },
        gateway: gateway(hold ? heldSource : source, {
          binding: assignment,
          allow: (r) =>
            live() &&
            (!reviewer || reviewAccess.has(assignment)) &&
            (main || reviewer ? !r.tools.length : r.tools.every((t) => tools.includes(t.name))),
        }),
      };
      if (!reviewer) approved.bind(agent.gateway, main ? expandPlan : undefined);
      if (main) return agent;
      if (reviewer) {
        requireThat(!reviewerId && ws === 'analysis', 'DENIED');
        if (hold) previousReviewer = assignment;
        reviewerId = assignment;
        reviewAccess.add(assignment);

        const actor = { spaceId: id, principalId: replacing && !hold ? 'replacement' : 'reviewer' };
        return { ...agent, identity: actor };
      }
      requireThat(!assigned && profile === 'developer', 'DENIED');
      assigned = assignment;
      scope = {
        actor: subject.principalId,
        assignment,
        project: id,
        revision: 1,
        workspace: ws,
        generation: db.generation,
        tools: diagnostics(spec).length ? [...tools, 'shell'] : tools,
        expires,
        policy: manifestBinding([spec, binding]),
        read: spec.files,
        write: spec.writable,
        create: spec.createRoots,
      };
      active = bindScope(scope, Date.now, () => active).binding;
      const options = {
        ledger: candidate.ledger,
        scope,
        host: kernel,
        client,
        subject,
        now: Date.now,
        current: () => (live() ? active : ''),
        grantId: grant.id,
        targetId: 'root',
        outputs: output,
        entries: initialEntries,
        suites: { unit: spec.suite },
        ...(extendedRegression(spec.regression) && { extendedChecks: true }),
        ...(diagnostics(spec).length && { diagnosticOutput }),
        additionalChecks: (files: string[]) =>
          additionalChecks(files, spec.checkBase ?? spec.files, spec.regression),
      };
      const base =
        spec.verification || spec.extras.length || spec.createRoots?.length || diagnostics(spec).length
          ? createCodingHost(options)
          : pack.attach(options);
      primary = base;
      const bindings = [...base.bindings];
      if (spec.extras.length) {
        const service = spec.extensions.find((e) => e.kind !== 'skill');
        const file = 'services/' + service?.id + '.mjs';
        workbench = openTaskWorkbench(options, {
          activeTree: () =>
            base.inspect().pending.length
              ? ''
              : candidate.ledger.pending(ws).length
                ? spec.base
                : base.candidate().digest,
          allowed: (name) => live() && spec.extras.includes(name),
          ...(service
            ? {
                mcp: {
                  server: file,
                  program: new Map(entries).get(file) ?? '',
                  tool: service.id,
                  schema: { type: 'object' },
                },
              }
            : {}),
        });
        bindings.push(...workbench.bindings.filter((b) => spec.extras.includes(b.spec.name)));
        requireThat(bindings.length === tools.length, 'DENIED');
      }
      return {
        ...agent,
        bindings,
        config: {
          ...agent.config,
          definition: { ...agent.config.definition, tools: bindings.map((b) => b.spec.name) },
        },
      };
    });
    let verified: string | undefined;
    let failed: FailedTest | undefined;
    let incomplete: 'NO_CHANGE' | 'NO_PROGRESS' | undefined;
    // A deterministic proof failure requires review. Waiting on a completed
    // worker until the entire host deadline cannot change its receipts.
    let validationFailed = false;
    const jobOptions: Options = {
      projectId: id,
      owner: 'owner',
      runtime,
      budget,
      perRun,
      // During takeover advance only after release() returns. An event tick
      // scheduled by the handoff transaction could otherwise race RT14.
      autonomous: !replacing,
      concurrency: spec.independentReview ? 2 : 1,
      profiles: [
        ...(spec.independentReview
          ? [
              {
                id: 'reviewer',
                role: 'reviewer',
                model: s.model,
                capabilities: [],
                workspace: 'analysis',
                window: limits.window,
                cost: 1,
                concurrency: 1,
                canPropose: false,
              },
            ]
          : []),
        {
          id: 'developer',
          role: 'developer',
          model: s.model,
          capabilities: tools,
          workspace: 'candidate',
          window: limits.window,
          cost: 1,
          concurrency: 1,
          canPropose: false,
        },
      ],
      authorize: () => live(),
      ...(replacing
        ? {
            transfer: async (old, next) => {
              const before = host.observe(old.id);
              requireThat(
                live() &&
                  held &&
                  stopped &&
                  old.id === previousReviewer &&
                  old.id === reviewerId &&
                  old.generation === 1 &&
                  next === 'reviewer' &&
                  before?.state === 'cancelled' &&
                  before.operations.length === 0,
                'REVIEW',
              );
              const revoked = reviewAccess.delete(old.id);
              reviewerId = '';
              return {
                assignmentId: old.id,
                generation: old.generation,
                revoked,
                stopped,
                effectsSettled: before.operations.length === 0,
                workspaceFree: !reviewAccess.size,
                replacementGranted: live() && revoked,
              };
            },
          }
        : {}),
      validator: {
        id: 'receipts',
        author: 'validator',
        environment: 'linux-container',
        version: '1.0.0',
        verify: ({ operations, allocation, task, output: result }) => {
          try {
            if (spec.independentReview && task.profile === 'reviewer') {
              requireThat(
                allocation.id === reviewerId &&
                  operations.length === 0 &&
                  result.summary.trim().length >= 12 &&
                  !result.remaining.length &&
                  !result.requests.length,
                'REVIEW',
              );
              return { content: hash(['advisory', result.summary]), valid: true, ttl: 60000, visibility: [] };
            }
            requireThat(primary, 'REVIEW');
            const head = primary.candidate();
            const report = { candidate: head.digest, revision: head.revision, operations: primary.facts() };
            const extraProofs = operations.flatMap((op) => {
              const key = op.key;
              if (!auxKeys.has(key)) return [];
              requireThat(op.state === 'settled' && op.operationId && op.result?.digest, 'REVIEW');
              return [{ key, operationId: op.operationId, digest: op.result.digest }];
            });
            const proofsAll = [...extraProofs, ...report.operations];
            const last = report.operations.at(-1),
              edit = report.operations.findLast((o) => o.kind === 'edit');
            const refusal = matchOperations(operations, proofsAll);
            const evidence = take(journal.load()).map((e) => e.evidence);
            const stops = new Map(evidence.filter((e) => e?.stopped).map((e) => [e?.attempt.operationId, e]));
            requireThat(
              scope &&
                allocation.id === assigned &&
                extraProofs.length === auxKeys.size &&
                proofsAll.every((f) => stops.get(f.operationId)?.resultDigest === f.digest),
              'REVIEW',
            );
            if (refusal) {
              requireThat(
                !spec.verification && !spec.independentReview && !spec.extras.length && !spec.https,
                'REVIEW',
              );
              // No arguments, paths or model text in the guest's fault record.
              db.atomic(() => db.put('execution-refusal', id, refusal));
              incomplete = edit ? 'NO_PROGRESS' : 'NO_CHANGE';
              return { content: hash([incomplete, refusal]), valid: false, ttl: 60000, visibility: [] };
            }
            // A single stopped, nonzero unit test is a conclusive *negative*
            // observation only on the fixed, read-only verification path.
            const testFailed =
              last?.kind === 'test' &&
              last.test?.status === 'failed' &&
              last.test.exit !== null &&
              Number.isSafeInteger(last.test.exit) &&
              last.test.exit > 0 &&
              last.test.exit <= 255;
            const rejected =
              testFailed &&
              spec.verification &&
              !spec.writable.length &&
              !requests.length &&
              proofsAll.length === 1;
            if (testFailed && !spec.verification) {
              incomplete = edit ? 'NO_PROGRESS' : 'NO_CHANGE';
              return { content: hash([incomplete, last.digest]), valid: false, ttl: 60000, visibility: [] };
            }
            requireThat(
              last?.test &&
                (rejected || (last.test.status === 'passed' && last.test.exit === 0)) &&
                last.test.candidate === report.candidate,
              'REVIEW',
            );
            const restored = edit ? candidate.restore(edit.key, scope) : undefined;
            if (edit)
              requireThat(
                restored?.digest === report.candidate &&
                  restored.operation === edit.operationId &&
                  restored.receipt === edit.digest,
                'REVIEW',
              );
            else requireThat(report.candidate === spec.base, 'REVIEW');
            // Each requested intervention has a separate admission predicate.
            // An unchanged passing suite is not proof of repair or integration.
            if (requests.includes('arbitration')) {
              const failed = report.operations.find(
                (o) => o.test?.status === 'failed' && o.test.candidate === spec.base,
              );
              requireThat(
                failed && last.operationId !== failed.operationId && last.test.candidate !== spec.base,
                'REVIEW',
              );
              confirm('arbitration', [failed.digest, last.digest, report.candidate]);
            }
            if (requests.includes('recovery')) {
              requireThat(edit && restored && treeDigest(restored.files) === report.candidate, 'REVIEW');
              confirm('recovery', [restored.operation, restored.digest, restored.receipt]);
            }
            if (requests.includes('integration')) {
              requireThat(restored, 'REVIEW');
              const output = new Map(restored.files);
              const originalPaths = new Set(spec.files);
              const merged = entries.map(([file, original]): FileEntry => {
                const next = output.get(file);
                requireThat(next !== undefined && (next === original || writablePaths.has(file)), 'DENIED');
                return [file, next];
              });
              for (const entry of restored.files) {
                if (originalPaths.has(entry[0])) continue;
                requireThat(withinRoots(entry[0], spec.createRoots), 'DENIED');
                merged.push(entry);
              }
              requireThat(
                report.candidate !== spec.base && treeDigest(merged) === report.candidate,
                'REVIEW',
              );
              confirm('integration', [spec.base, report.candidate, last.digest]);
            }
            let unchanged = false;
            db.atomic(() => {
              const files = restored?.files ?? entries;
              db.put('candidate', id, { report, files, base: spec.base });
              const proofs = proofsAll.map((op) => {
                const stop = stops.get(op.operationId);
                requireThat(stop?.stopped, 'REVIEW');
                return { operation: op.operationId, result: op.digest, stop: hash(stop) };
              });
              db.put('execution-evidence', id, { binding, proofs });
              if (!rejected) {
                const changes = recordReview(
                  db,
                  id,
                  entries,
                  files,
                  spec.writable,
                  report.candidate,
                  proofsAll.map((o) => o.operationId),
                  report.operations.flatMap((o) =>
                    o.test ? [{ operation: o.operationId, status: o.test.status, exit: o.test.exit }] : [],
                  ),
                  creationTargets(spec),
                  spec.createRoots,
                );
                unchanged = !spec.verification && changes === 0;
              }
            });
            if (rejected) {
              requireThat(last.test.exit !== null, 'REVIEW');
              failed = { operation: last.operationId, status: 'failed', exit: last.test.exit };
              return { content: hash(failed), valid: false, ttl: 60000, visibility: [] };
            }
            if (!spec.verification && !spec.units && spec.target && !unchanged) {
              const onHead = new Map(head.files);
              if (
                targetFiles(spec.target).some((file) =>
                  entries.some(([p, v]) => p === file && onHead.get(file) === v),
                )
              ) {
                incomplete = 'NO_PROGRESS';
                return {
                  content: hash(['partial', report.candidate]),
                  valid: false,
                  ttl: 60000,
                  visibility: [],
                };
              }
            }
            if (unchanged) {
              incomplete = 'NO_CHANGE';
              return {
                content: hash(['no-change', report.candidate]),
                valid: false,
                ttl: 60000,
                visibility: [],
              };
            }
            verified = report.candidate;
            return { content: verified, valid: true, ttl: 60000, visibility: [] };
          } catch (error) {
            validationFailed = true;
            throw error;
          }
        },
      },
    };
    // A recheck uses the existing fixed, zero-model controller. Its negative exit is an independent result.
    const scoped = !spec.verification;
    const host = openProject(
      scoped
        ? withWorkScope(jobOptions, {
            scope: () => buildCapacity(spec, s, ticket.digest).scope,
            available: () => ({
              authorized: live() && ticket.expires > Date.now(),
              environment: 'linux-container',
              requests: perRun.steps,
            }),
            snapshot(allocation) {
              requireThat(primary && assigned === allocation.id && live(), 'REVIEW');
              const head = primary.candidate();
              const prior = new Map(entries);
              const currentNames = new Set(head.files.map(([name]) => name));
              requireThat(
                head.files.length >= prior.size && [...prior.keys()].every((file) => currentNames.has(file)),
                'REVIEW',
              );
              const changed = head.files
                .filter(([file, text]) => prior.get(file) !== text || !prior.has(file))
                .map(([file]) => file);
              requireThat(
                changed.every(
                  (file) =>
                    writablePaths.has(file) || (!prior.has(file) && withinRoots(file, spec.createRoots)),
                ),
                'REVIEW',
              );
              const actions = observedActions(primary).map((a) =>
                a.kind === 'test' && a.covers
                  ? { ...a, covers: a.covers.filter((file) => !prior.has(file)) }
                  : a,
              );
              return { candidate: head.digest, changed, actions };
            },
          })
        : jobOptions,
    );
    try {
      await host.ready;
      const c = host.connect();
      // Persist a status projection only. Goals, contracts, prompts and tool input
      // remain in their owning systems and never reach the HTTP read scope.
      const { explain } = control(host);
      let cursor = '';
      function observe() {
        const liveTasks = c.listTasks();
        const tasks = liveTasks.map(({ id: task, goalId, state, generation, revision, profile }) => ({
          run: id,
          id: task,
          goalId,
          state,
          generation,
          revision,
          profile,
        }));
        const workers = host.allocations().map(({ id: assignment, taskId, state, generation, attempt }) => ({
          run: id,
          id: assignment,
          taskId,
          state,
          generation,
          attempt,
        }));
        const summaries = tasks.map((t) => summarizeCases(t.id, explain(t.id), checks));
        const next = JSON.stringify([tasks, workers, summaries]);
        if (next === cursor) return;
        db.atomic(() => {
          for (const t of tasks) observeTask(db, t);
          for (const { id: task, goalRevision, planId, workstream, requires } of liveTasks) {
            db.put('web-dependencies', task, { task, run: id, goalRevision, planId, workstream, requires });
          }
          db.event({ kind: 'organization.changed', subject: id, run: id, revision: db.generation });
          for (const w of workers) observeWorker(db, w);
          for (const s of summaries) db.put('case-view', s.task, s);
        });
        cursor = next;
      }
      const goal = c.createGoal(id, {
        objective: approved.reference,
        criteria: developerCriteria,
        deadline: expires,
        priority: 'normal',
        budget,
      });
      // A rejected, fully settled plan has no tool effects. The approved
      // developer owns the original scope, including the same module roster
      // and dependencies. Never replace an independent review or retry a denial.
      const singleDeveloper = () =>
        host.commitPlan(randomUUID(), goal.id, goal.revision, 0, [
          {
            local: spec.direct ? 'direct' : 'repair',
            profile: 'developer',
            objective: goal.objective,
            criteria: goal.criteria,
            requires: [],
          },
        ]);
      const result = spec.direct
        ? singleDeveloper()
        : await host.plan(randomUUID(), goal.id).catch((error: unknown) => {
            if (
              !(error instanceof Error) ||
              !['PLAN_REJECTED', 'DENIED', 'MODEL'].includes(error.message) ||
              spec.verification ||
              spec.independentReview ||
              !live() ||
              assigned ||
              c.listTasks().length ||
              host.allocations().length ||
              db.list<{ id: string }>('operation').some((op) => op.id === id)
            )
              throw error;
            if (error.message === 'PLAN_REJECTED') return singleDeveloper();
            // A real refusal is never a structural correction. Seal the
            // empty ledger so a confirmed pre-dispatch stop can be told
            // apart from losing the execution bridge mid-operation.
            requireThat(!candidate.ledger.pending('candidate').length, 'REVIEW');
            db.atomic(() => db.put('execution-evidence', id, { binding, proofs: [] }));
            throw new BuildStopped('PLAN_REJECTED');
          });
      // The Web conversation uses this durable event to show the Main → Work
      // handoff in the original chat. The task projection remains the source
      // of truth for assignments, while this event gives the user a readable
      // milestone even before the first worker heartbeat arrives.
      db.atomic(() => {
        const run = db.need<{ session: string; revision: number }>('run', id);
        db.event({
          // Direct Work has no Main planner. Keep the same durable milestone
          // shape while using a label that matches the actual lane.
          kind: spec.direct ? 'model.dispatch' : 'model.plan',
          subject: id,
          run: id,
          session: run.session,
          revision: run.revision,
        });
      });
      const required = spec.independentReview ? 2 : 1;
      requireThat(
        result.tasks.length === required && new Set(c.listTasks().map((t) => t.profile)).size === required,
        'REVIEW',
      );
      const change = host.intervention.change;
      const tasksAtPlan = c.listTasks();
      const dev = tasksAtPlan.find((t) => t.profile === 'developer');
      requireThat(dev, 'REVIEW');
      const cases = requests
        .filter((k) => k !== 'takeover')
        .map((kind) => {
          const r = c.requestIntervention(
            randomUUID(),
            dev.id,
            dev.revision,
            kind,
            'owner requested ' + kind,
          );
          const target =
            kind === 'domain'
              ? 'acceptance'
              : kind === 'human'
                ? 'owner'
                : kind === 'review'
                  ? 'validator'
                  : 'reviewer';
          for (const phase of ['evaluating', 'approved', 'assigned', 'running'] as const)
            change(randomUUID(), r.id, phase, target);
          return r;
        });
      let transferred = false;
      const seen = new Set<string>();
      while (live()) {
        if (replacing) await host.tick();
        if (replacing && !transferred && held) {
          const prior = c.listTasks().find((t) => t.profile === 'reviewer');
          requireThat(prior?.state === 'running' && prior.assignment === previousReviewer, 'REVIEW');
          const i = c.requestIntervention(
            randomUUID(),
            prior.id,
            prior.revision,
            'takeover',
            'owner requested independent reviewer replacement',
          );
          for (const phase of ['evaluating', 'approved', 'assigned', 'running'] as const)
            change(randomUUID(), i.id, phase, 'reviewer');
          const packet = await host.intervention.takeover(i.id, 'reviewer');
          requireThat(packet.previous === previousReviewer && packet.operations.length === 0, 'REVIEW');
          change(randomUUID(), i.id, 'verifying');
          change(randomUUID(), i.id, 'resolved', undefined, packet.digest);
          confirm('takeover', packet.digest);
          transferred = true;
          await host.tick();
        }
        observe();
        requireThat(!validationFailed, 'REVIEW');
        if (failed) {
          const [task] = c.listTasks();
          const [worker] = host.allocations();
          const decisions = c.getReport(goal.id).acceptance;
          requireThat(
            live() &&
              task?.id === dev.id &&
              task.state === 'replanning' &&
              worker?.id === assigned &&
              worker.state === 'settled' &&
              decisions.length === 1 &&
              decisions[0]?.taskId === dev.id &&
              decisions[0].verdict === 'rejected' &&
              !candidate.ledger.pending('candidate').length,
            'REVIEW',
          );
          return failed;
        }
        const tasks = c.listTasks();
        const developer = tasks.find((task) => task.id === dev.id && task.assignment === assigned);
        // A settled Worker can also terminate on an invalid report or a
        // runtime failure. Return a negative receipt only after matching every
        // issued operation to its stop evidence. Unknown effects stay fenced.
        if (incomplete || developer?.state === 'failed') {
          const allocations = host.allocations();
          requireThat(
            live() &&
              !spec.verification &&
              !spec.https &&
              !spec.extras.length &&
              !spec.independentReview &&
              developer &&
              (developer.state === 'failed' || developer.state === 'replanning') &&
              allocations.length === 1 &&
              allocations[0]?.id === assigned &&
              allocations[0].state === 'settled' &&
              primary &&
              !primary.inspect().pending.length &&
              !candidate.ledger.pending('candidate').length,
            'REVIEW',
          );
          const facts = primary.facts();
          const operations = db
            .list<{ id: string; assignment: string; key: string; operation: string }>('operation')
            .filter((op) => op.id === id);
          const evidence = take(journal.load()).map((e) => e.evidence);
          const auxiliary = [];
          for (const op of operations) {
            if (!auxKeys.has(op.key)) continue;
            const view = take(await client.byKey(op.key));
            requireThat(
              view.id === op.operation &&
                view.phase === 'settled' &&
                view.cleanup === 'clear' &&
                view.receipt?.effect !== 'unknown' &&
                view.receipt?.reason === 'succeeded' &&
                typeof view.receipt.result === 'string',
              'REVIEW',
            );
            auxiliary.push({ key: op.key, operationId: op.operation, digest: view.receipt.result });
          }
          const settled = [...facts, ...auxiliary];
          requireThat(
            auxiliary.length === auxKeys.size &&
              operations.length === settled.length &&
              new Set(settled.map((f) => f.key)).size === settled.length,
            'REVIEW',
          );
          const proofs = settled.map((f) => {
            const stop = evidence.find(
              (e) => e?.stopped && e.attempt.operationId === f.operationId && e.resultDigest === f.digest,
            );
            requireThat(
              stop &&
                operations.some(
                  (op) => op.assignment === assigned && op.key === f.key && op.operation === f.operationId,
                ),
              'REVIEW',
            );
            return { operation: f.operationId, result: f.digest, stop: hash(stop) };
          });
          const reason = incomplete ?? (facts.some((f) => f.kind === 'edit') ? 'NO_PROGRESS' : 'NO_CHANGE');
          db.atomic(() => {
            db.put('execution-evidence', id, { binding, proofs });
            db.remove('review', id);
            db.remove('candidate', id);
          });
          throw new BuildStopped(reason);
        }
        const state = c.getGoal(goal.id).state;
        if (state === 'completed') break;
        requireThat(!['cancelled', 'failed', 'blocked'].includes(state), 'REVIEW');
        requireThat(
          !tasks.some((t) => ['failed', 'waiting-review', 'replanning', 'blocked'].includes(t.state)),
          'REVIEW',
        );
        if (assigned) {
          const item = candidate.ledger.pending('candidate')[0];
          const key = item?.key;
          if (item && primary && !primary.inspect().pending.includes(item.key)) auxKeys.add(item.key);
          if (key && !seen.has(key)) {
            const op = await client.byKey(key);
            if (op.ok && op.value.phase === 'waiting' && op.value.approvalId) {
              const a = take(api.approval(admin, op.value.approvalId));
              requireThat(live(), 'DENIED');
              db.atomic(() =>
                db.put('operation', key, {
                  id,
                  key,
                  assignment: assigned,
                  operation: op.value.id,
                  approval: a.id,
                  digest: a.fingerprint,
                }),
              );
              seen.add(key);
              take(await api.decide(admin, a.id, a.fingerprint, true));
            }
          }
        }
        await delay(40);
      }
      requireThat(
        live() &&
          verified &&
          c.getGoal(goal.id).state === 'completed' &&
          c.getReport(goal.id).acceptance.length === required &&
          !candidate.ledger.pending('candidate').length,
        'REVIEW',
      );
      if (replacing)
        requireThat(
          transferred && reviewerId && reviewerId !== previousReviewer && !reviewAccess.has(previousReviewer),
          'REVIEW',
        );
      if (cases.length) {
        const proof = host
          .evidence()
          .find((e) => c.getArtifact(e.artifact).taskId === dev.id && e.state === 'verified');
        const reviewer = c.listTasks().find((t) => t.profile === 'reviewer' && t.state === 'completed');
        const advice = host
          .evidence()
          .find((e) => e.state === 'verified' && c.getArtifact(e.artifact).taskId === reviewer?.id);
        requireThat(
          proof &&
            advice &&
            reviewer &&
            reviewer.assignment === reviewerId &&
            reviewer.assignment !== assigned,
          'REVIEW',
        );
        if (requests.includes('assist')) confirm('assist', [advice.id, advice.digest, reviewer.generation]);
        if (requests.includes('review')) {
          requireThat(
            proof.author === 'validator' &&
              proof.validator === 'receipts' &&
              proof.environment === 'linux-container' &&
              proof.until > Date.now(),
            'REVIEW',
          );
          confirm('review', [proof.id, proof.digest, advice.digest]);
        }
        if (requests.includes('domain')) {
          const verdict = c
            .getReport(goal.id)
            .acceptance.find(
              (item) =>
                item.taskId === dev.id && item.verdict === 'accepted' && item.evidence.includes(proof.id),
            );
          requireThat(verdict, 'REVIEW');
          confirm('domain', [verdict.id, verdict.reviewer, verdict.checks]);
        }
        if (requests.includes('human')) {
          const decision = checkRecord('pd12', db.need('approval', id));
          requireThat(
            decision.action === 'execute' &&
              decision.state === 'approved' &&
              decision.revision >= 2 &&
              decision.digest === ticket.digest &&
              decision.expires > Date.now(),
            'REVIEW',
          );
          confirm('human', [decision.id, decision.revision, decision.state]);
        }
        requireThat(
          requests.every((kind) => checks.has(kind)),
          'REVIEW',
        );
        for (const i of cases) {
          change(randomUUID(), i.id, 'verifying');
          change(randomUUID(), i.id, 'resolved', undefined, proof.id);
        }
        observe();
      }
      if (scoped) {
        const outcome = workResult(host, goal.id);
        requireThat(
          outcome.state === 'completed' &&
            outcome.progress?.candidate === verified &&
            outcome.progress.complete &&
            outcome.rows.some((row) => row.assignment === assigned && row.accepted),
          'REVIEW',
        );
      }
      return 'Verified isolated candidate ' + verified;
    } finally {
      await host.close();
    }
  } finally {
    try {
      await kernel.kernel.close();
    } finally {
      await workbench?.close();
      journal.close();
      candidate.close();
      await pack.close();
    }
  }
}

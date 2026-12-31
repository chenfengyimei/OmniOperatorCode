import { discoverSuites } from '@omnioperator/coding-pack/governance-v1';
import { hash, treeDigest } from '@omnioperator/cp-core';
import type { ProductProject, WorkspaceItem } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import type { Result } from '@omnioperator/protocols';
import {
  bindingOf,
  describeContent,
  type ExecutionRef,
  manifestDigest,
} from '@omnioperator/protocols/isolation-v4';
import type { ModelBinding as ModelSettings } from '@omnioperator/wb-contracts';
import {
  executionRequestKind,
  supportsDevelopmentProgram,
  supportsLanguageService,
} from './agent-capabilities.js';
import { fitsInstruction } from './build-budget.js';
import {
  additionalChecks,
  checkSuite,
  creationRoots,
  fixedSuite,
  starterFile,
  timedSuite,
} from './build-files.js';
import {
  type ApprovedInputs,
  type CandidateCheck,
  manifestBinding,
  restoreInputs,
  selectInputs,
} from './build-inputs.js';
import { plainName, requestBody, requestedTarget, TargetError } from './build-target.js';
import { sequential } from './dispatch-budget.js';
import {
  declaration,
  developmentEngine,
  extensionFiles,
  managedDeclaration,
  matchesIndex,
  projectPins,
  validForModel,
  validity,
} from './environment.js';
import { checksum } from './link.js';
import { scopeSuffix } from './model-context.js';
import { scriptInputIndices, supportsScriptCheck } from './script-check.js';
import { type Continuation, independentUnits, inventoryStamp, moduleTarget } from './module-progress.js';
import { scope as snapshotScope } from './snapshot.js';
import { developmentWindow } from './turn-budget.js';
import { policy as verificationPolicy } from './verification.js';
import { taskGroups } from './worker-planning.js';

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
  recheck?: CandidateCheck,
  message = '',
  delivered?: string,
  direct = false,
  host?: {
    journal: Journal;
    run?: string;
    mainReport: boolean;
    allowBatch?: boolean;
    assigned?: string[][] | undefined;
    continuation?: Continuation | undefined;
    tuning?: import('./connections.js').TurnTuning;
  },
) {
  const journal = host?.journal;
  const link = host?.continuation;
  const commandOnly = recheck || link ? undefined : executionRequestKind(message);
  const requested = commandOnly
    ? undefined
    : recheck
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
  const configDigest = checksum(raw);
  const {
    automatic,
    diagnostic,
    terminal,
    execution: declared,
  } = developmentEngine(directory, config, p.revision, journal);
  if (link) {
    requireThat(
      journal &&
        journal.generation === link.generation &&
        link.configDigest === configDigest &&
        link.trust === p.revision &&
        link.inventory === inventoryStamp(journal) &&
        automatic,
      'CONFLICT',
    );
    // A saved sibling is outside the remaining worker's read scope. An
    // external change there must stop admission before the next model call.
    if (!recheck) requireThat(link.inventory === inventoryStamp(journal, p.path), 'CONFLICT');
  } else
    requireThat(cfg['managed'] !== 'wb-1' || matchesIndex(config, workspaceRevision, delivered), 'CONFLICT');
  const bridge =
    process.platform === 'linux' || diagnostic === 'powershell-v1'
      ? undefined
      : projectPins(directory, config, p.revision).environment;
  // External VZ/WSL declarations have no launcher registration. Only a
  // checked project binding establishes their Linux execution environment.
  const execution = bridge ? 'linux-bash' : declared;
  requireThat(execution !== 'unavailable', 'UNAVAILABLE');
  if (cfg['language'] === 'clangd') requireThat(supportsLanguageService(execution), 'UNAVAILABLE');
  const diagnosticEligible = terminal && !recheck && !namedText && !mandate;
  // An explicit shell request must never silently become a writable job when
  // the user has not granted the terminal. Fixed unit checks are read-only and
  // remain available without that grant. Both paths still use the authenticated
  // candidate and the same final receipt validator.
  const readOnlyEligible = !recheck && !term && !extensions.length && !mandate && !cfg['independentReview'];
  if (commandOnly === 'command') requireThat(diagnosticEligible, 'UNAVAILABLE');
  if (commandOnly === 'test') requireThat(readOnlyEligible && cfg['language'] !== 'clangd', 'UNAVAILABLE');
  const allowCommands = diagnosticEligible;
  const development = automatic && allowCommands;
  const source = { project: p, index, identities };
  const {
    original,
    entries,
    permitted,
    requestedFiles,
    creationFiles,
    supporting,
    writable,
    checks,
    scopedText,
    regression,
    checkBase,
  } = recheck
    ? restoreInputs(source, recheck, journal, workspaceRevision, configDigest)
    : selectInputs(source, {
        automatic,
        development,
        requested,
        target,
        config,
        link,
        message,
        ...(commandOnly && { commandOnly }),
      });
  const chosen = explicit ? undefined : discoverSuites(entries, catalogRows, () => treeDigest(entries));
  if (chosen) requireThat(chosen.unresolved.length === 0 && chosen.suites.length === 1, 'CONFLICT');
  const selectedSuite =
    (original && fixedSuite(original.suite, regression)) ??
    checks?.suite ??
    (namedText && (scopedText || (managedDeclaration(cfg) && cfg['checkFile'] === namedText.file))
      ? checkSuite(namedText.file, true, namedText.lines)
      : (explicit ?? fixedSuite(catalogRows.find((r) => r.id === chosen?.suites[0])?.command)));
  const suite = original ? selectedSuite : timedSuite(selectedSuite, regression);
  const files = entries.map(([file]) => file);
  const scriptInputs = original
    ? original.scriptInputs
    : regression === 'behavior-v3' && !commandOnly
      ? scriptInputIndices(files, permitted)
      : undefined;
  // The native Windows kit deliberately contains Node/TypeScript and
  // PowerShell only. Reject a Python/Go/Rust/C++ fixed check at admission so
  // it cannot reach the guest and fail later as an opaque tool error. A
  // registered WSL2 bridge is classified as linux-bash and keeps the complete
  // Linux toolchain.
  if (commandOnly !== 'command') {
    requireThat(
      supportsDevelopmentProgram(execution, suite.program) && supportsScriptCheck(execution, suite),
      'UNAVAILABLE',
    );
    if (entries.length > checkBase.length) {
      additionalChecks(files, checkBase, regression, execution, {
        files,
        writable: permitted,
        ...(scriptInputs?.length && { scriptInputs }),
      });
    }
  }
  const extras: string[] = [];
  if (extensions.length) {
    const inputs = new Map(entries.map((entry) => [entry[0], entry]));
    const editable = new Set(writable);
    requireThat(inputs.size === entries.length, 'CONFLICT');
    for (const e of extensions) {
      const approved = extensionFiles(e).map((name) => inputs.get(name));
      requireThat(
        approved.every((v) => v && !editable.has(v[0])) &&
          hash(e.kind === 'https' ? [approved, https] : approved) === e.digest,
        'DENIED',
      );
      extras.push(e.kind === 'skill' ? 'skill' : 'mcp_query');
    }
  }
  if (cfg['language'] === 'clangd') extras.push('symbols', 'definition');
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
  const groups = recheck
    ? []
    : commandOnly
      ? []
      : taskGroups(
          { writable: permitted, direct },
          message,
          link?.units.map((u) => u.files) ?? host?.assigned,
        );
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
    !commandOnly &&
    !term
      ? independentUnits(groups, requestedFiles)
      : undefined;
  const spec = {
    ...(units && { units }),
    ...(allowCommands && (permitted.length || commandOnly === 'command') && { diagnostic }),
    ...(regression && { regression }),

    ...(supporting.length && { supporting }),
    ...(host?.tuning && !recheck && { context: { ...host.tuning, historyUnits: 0 } }),
    ...(direct ? { direct: true as const } : {}),
    ...(!recheck && creationFiles.length ? { create: creationFiles[0], createFiles: creationFiles } : {}),
    ...(requested && { target: requested }),
    ...(host?.mainReport && !direct && !recheck && !commandOnly && { mainReport: true as const }),
    ...(recheck ? { verification: recheck.check.run } : {}),
    ...(commandOnly && { commandOnly }),
    ...(commandOnly === 'command' && !checkBase.length && { emptyDiagnostic: true as const }),
    ...(mandate ? { mandate } : {}),
    configDigest,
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
    files,
    ...(scriptInputs?.length && { scriptInputs }),
    writable: recheck ? [] : permitted,
    createRoots: commandOnly || recheck || namedText || !automatic ? [] : creationRoots(permitted),
    ...(commandOnly !== 'command' && entries.length > checkBase.length && { checkBase }),
    base: treeDigest(entries),
    suite,
    expires,
    ...(startBefore !== undefined &&
      !(follow && follow.job === host?.run && follow.approved) && { startBefore }),
  } satisfies ApprovedInputs & Record<string, unknown>;
  if (recheck) requireThat(verificationPolicy(spec) === recheck.check.policy, 'CONFLICT');
  if (!recheck && message && !fitsInstruction(spec, model, message + scopeSuffix(spec)))
    throw new TargetError('MODEL_CONTEXT');
  return { spec, content, chunks, groups };
}
export type Plan = Pick<ReturnType<typeof prepareBuild>, 'spec' | 'content' | 'chunks'>;
export function inputBinding(spec: Plan['spec']) {
  return manifestBinding([spec.files, spec.mirror ?? null]);
}
export function outputBinding(spec: Plan['spec']) {
  return spec.createRoots?.length || spec.checkBase
    ? manifestBinding([spec.writable, spec.createRoots ?? [], spec.checkBase ?? null])
    : manifestBinding(spec.writable);
}

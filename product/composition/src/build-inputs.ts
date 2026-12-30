import { versionProbe } from './fixed-probes.js';
import type { Command } from '@omnioperator/cp-contracts';
import { type FileEntry, hash, treeDigest } from '@omnioperator/cp-core';
import type { ProductProject, WorkspaceItem } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { type Journal, digest as storedDigest } from '@omnioperator/product-store';
import { digest as frameDigest } from '@omnioperator/protocols';
import { candidateFileLimit } from '@omnioperator/wb-contracts';
import {
  absentFile,
  candidateBytes,
  companionTests,
  creationTargets,
  declaredTest,
  fitsCandidate,
  insideDirectories,
  maxBuildFileBytes,
  moduleChecks,
  type Regression,
  starterBase,
  starterModules,
} from './build-files.js';
import {
  type BuildTarget,
  checkable,
  newTargets,
  pageRequest,
  plainName,
  requestBody,
  TargetError,
  targetFiles,
} from './build-target.js';
import type { declaration } from './environment.js';
import { toolchainRequest, type ExecutionRequestKind } from './agent-capabilities.js';
import { type Continuation, existingModules } from './module-progress.js';
import type { Recheck } from './verification.js';
import { readCompanion, readSource } from './workspace.js';
import { occupiedPaths, PathClaims } from './workspace-paths.js';

// Shared with the writer of the disclosure. Independent verification can
// only replay these approved inputs and the candidate bound by pendingRecheck.
export type ApprovedInputs = {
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
export type CandidateCheck = { check: Recheck; files: FileEntry[]; target?: BuildTarget | undefined };

// Preserve every previously issued binding. Large scope metadata is
// authenticated with the product's canonical digest inside a tagged frame.
export function manifestBinding(value: unknown) {
  const single = frameDigest('engineering.v1', value);
  if (single.ok) return single.value;
  requireThat(single.error.code === 'LIMIT', 'INVALID');
  return hash(['engineering.manifest.v2', storedDigest(value)]);
}

type Source = {
  project: ProductProject;
  index: WorkspaceItem[];
  identities: string[];
};

function sourceIndex({ project, index, identities }: Source) {
  const occupied = occupiedPaths(index);
  const positions = new Map(index.map((item, i) => [item.file, i]));
  function readable(file: string) {
    const item = index[positions.get(file) ?? -1];
    return !!item && item.size > 0 && item.size <= maxBuildFileBytes;
  }
  function load(files: string[], creates: Set<string>, discoverFor?: string[]) {
    requireThat(files.length <= candidateFileLimit, 'BUDGET');
    let remaining: number = candidateBytes;
    const entries: FileEntry[] = files.map((file) => {
      if (creates.has(file)) {
        try {
          return starterBase(project.path, file, occupied);
        } catch {
          throw new TargetError('TARGET_EXISTS');
        }
      }
      const i = positions.get(file) ?? -1;
      const item = index[i];
      requireThat(item && item.size <= maxBuildFileBytes, 'CONFLICT');
      remaining -= item.size;
      requireThat(remaining >= 0, 'BUDGET');
      return [file, readSource(project.path, item, identities[i]).text];
    });
    // Only co-located tests declaring a supported runner are added. They
    // never become writable, and a recheck never discovers new tests.
    if (discoverFor) {
      const included = new Set(files);
      for (const file of companionTests(discoverFor, [...positions.keys()])) {
        const i = positions.get(file) ?? -1;
        const item = index[i];
        if (!item || included.has(file) || item.size > maxBuildFileBytes) continue;
        const text = readCompanion(project.path, item, identities[i]);
        if (!text || !declaredTest(file, text)) continue;
        remaining -= item.size;
        requireThat(remaining >= 0 && entries.length < candidateFileLimit, 'BUDGET');
        entries.push([file, text]);
      }
    }
    return entries;
  }
  return { occupied, readable, load };
}

type Selection = {
  entries: FileEntry[];
  writable: string[];
  permitted: string[];
  requestedFiles: string[];
  supporting: string[];
  creationFiles: string[];
  checkBase: string[];
  scopedText?: boolean;
  checks?: NonNullable<ReturnType<typeof moduleChecks>>;
  regression?: Regression;
  original?: ApprovedInputs;
};

export function selectInputs(
  source: Source,
  options: {
    automatic: boolean;
    development: boolean;
    requested: BuildTarget | undefined;
    target: string;
    config: ReturnType<typeof declaration>;
    link: Continuation | undefined;
    message: string;
    commandOnly?: ExecutionRequestKind;
  },
): Selection {
  const { automatic, development, requested, target, config, link, message, commandOnly } = options;
  const { occupied, readable, load } = sourceIndex(source);
  if (commandOnly) {
    // Never select new targets or fabricate a passing starter test. P15
    // authenticates an empty project with a control entry, omitted by CP.
    if (config.starter && commandOnly === 'test') throw new TargetError('TARGET_SCOPE');
    const inventory = commandOnly === 'command' && (toolchainRequest(message) || !!versionProbe(message));
    let files = config.starter || inventory ? [] : config.files.slice();
    if (commandOnly === 'command' && automatic && !inventory) {
      const text = requestBody(message);
      // A binary version probe doesn't need to disclose the project's
      // default entry point or any inferred sources to an execution peer.
      const probe =
        /^(?:(?:请|帮我|只|运行|执行|查询|查看|显示|\/run|\/shell|run|please|check)\s*)*(?:node|tsc|python3?|pip3?|go|rustc|cargo|cmake|ctest|gcc|g\+\+|javac?|npm|pnpm|yarn|git|bash|zsh|pwsh|powershell|rg|jq|tree)\s+(?:--?version|-v|版本|version)[。？！?!]?$/i.test(
          text,
        );
      const selected = new Set(probe ? [] : files);
      // Public indexed sources only. A shell never gets a workspace mount,
      // local packages, Git data, user profiles or an inferred write scope.
      const project =
        !probe &&
        /(?:全项目|整个项目|所有文件|项目目录|全仓|项目结构|项目文件|project files|workspace files|project tree|\bnode(?:\.exe)?\s+--(?:run|test)\b|\bpython3?\s+-m\s+(?:pytest|unittest)\b|\btsc\b|\bgo\s+(?:build|test|list|run)\b|\b(?:npm|pnpm|yarn|npx|pytest|cargo|cmake|ctest|make|rg|find|tree|grep|ls|dir|Get-ChildItem)\b)/i.test(
          text,
        );
      for (const item of probe ? [] : source.index) {
        const name = item.file;
        if (
          selected.has(name) ||
          !readable(name) ||
          /(?:^|\/)(?:node_modules|vendor|dist|build|out|generated|\.[^/]+)\//.test(name)
        )
          continue;
        if (
          !checkable.test(name) &&
          !/(?:^|\/)(?:package(?:-lock)?\.json|pnpm-(?:workspace|lock)\.yaml|tsconfig(?:\.\w+)?\.json|Makefile|go\.(?:mod|sum|work)|Cargo\.(?:toml|lock)|pyproject\.toml|pytest\.ini|README\.md|[^/]+\.(?:jsx|tsx|vue|svelte|scss|h|hpp|hxx|cmake|sh|zsh|ps1|cmd|bat))$/i.test(
            name,
          )
        )
          continue;
        if (project || text.includes(name) || text.includes(name.split('/').at(-1) ?? name))
          selected.add(name);
      }
      files = [...selected];
    }
    const regression = commandOnly === 'test' && automatic ? 'behavior-v3' : undefined;
    const entries: FileEntry[] = files.length
      ? load(files, new Set(), regression ? files : undefined)
      : [['omni-empty', '']];
    requireThat(fitsCandidate(entries), 'BUDGET');
    return {
      entries,
      writable: [],
      permitted: [],
      requestedFiles: [],
      supporting: [],
      creationFiles: [],
      checkBase: files,
      ...(regression && { regression }),
    };
  }
  const namedText = requested && plainName(requested.file) ? requested : undefined;
  const creationFiles = link
    ? link.creates
    : requested
      ? newTargets(requested)
      : config.starter
        ? starterModules(requestBody(message), target)
        : [];
  const requestedFiles = requested ? targetFiles(requested) : creationFiles;
  const creates = new Set(creationFiles);
  const proposed = new PathClaims();
  for (const file of creationFiles) {
    if (!occupied.available(file)) throw new TargetError('TARGET_EXISTS');
    if (!proposed.available(file)) throw new TargetError('TARGET_AMBIGUOUS');
    proposed.claim(file);
  }
  if (
    requested &&
    !namedText &&
    ((!link && config.starter && creationFiles.length !== requestedFiles.length) ||
      (!config.starter && creationFiles.length && !automatic))
  )
    throw new TargetError('TARGET_SCOPE');

  const scopedText = !!namedText && (namedText.create || !config.writable.includes(namedText.file));
  if (
    namedText &&
    ((config.starter && !namedText.create) ||
      (scopedText && (!automatic || (!namedText.create && !readable(namedText.file)))))
  )
    throw new TargetError('TARGET_SCOPE');

  // An explicitly named source replaces the automatically chosen default
  // entry point. Manual declarations retain their full, fixed check.
  const supporting = link
    ? link.units.flatMap((unit) => {
        const required = new Set(unit.required);
        return unit.files.filter((file) => !required.has(file));
      })
    : automatic && !config.starter && !namedText
      ? existingModules(message, source.index, requestedFiles)
      : [];
  let group: string[] | undefined;
  if (link) group = link.units.flatMap((u) => u.files);
  else if (supporting.length) group = [...requestedFiles, ...supporting];
  else if (
    !namedText &&
    requestedFiles.length &&
    (config.starter ||
      (automatic &&
        (creationFiles.length ||
          requestedFiles.length > 1 ||
          !config.writable.includes(requestedFiles[0] ?? ''))))
  )
    group = requestedFiles;

  const checks = group ? moduleChecks(group, development ? creationFiles : []) : undefined;
  if (group && (!checks || !group.every((f) => creates.has(f) || readable(f))))
    throw new TargetError('TARGET_SCOPE');
  const selection = group ?? (namedText && scopedText ? [namedText.file] : undefined);
  const files = selection ?? config.files;
  const writable = selection ?? config.writable;
  const permitted = group ?? (requested ? requestedFiles : writable);
  if (!requested && writable.every(plainName) && pageRequest(message)) throw new TargetError('TARGET_SCOPE');
  if (requested) {
    const allowed = new Set(writable);
    if (requestedFiles.some((file) => !allowed.has(file))) throw new TargetError('TARGET_SCOPE');
  }
  const regression = development && permitted.length ? 'behavior-v3' : undefined;
  const entries = load(files, creates, regression ? permitted : undefined);
  requireThat(fitsCandidate(entries), 'BUDGET');
  return {
    entries,
    writable,
    permitted,
    requestedFiles,
    supporting,
    creationFiles,
    checkBase: checks?.primary ?? files,
    scopedText,
    ...(checks && { checks }),
    ...(regression && { regression }),
  };
}

export function restoreInputs(
  source: Source,
  recheck: CandidateCheck,
  journal: Journal | undefined,
  workspaceRevision: number,
  configDigest: string,
): Selection {
  const { check, files: candidate, target } = recheck;
  const original = journal?.need<{ spec: ApprovedInputs }>('disclosure', check.run).spec;
  requireThat(
    original &&
      !original.verification &&
      original.project === source.project.id &&
      check.trust === source.project.revision &&
      original.workspaceRevision === workspaceRevision &&
      original.configDigest === configDigest &&
      manifestBinding(original.target ?? null) === manifestBinding(target ?? null),
    'CONFLICT',
  );

  const originals = new Set(original.files);
  const byFile = new Map(candidate);
  const editable = new Set(original.writable);
  const granted = insideDirectories(original.createRoots);
  requireThat(
    originals.size === original.files.length &&
      byFile.size === candidate.length &&
      original.files.every((file) => byFile.has(file)) &&
      original.writable.every((file) => originals.has(file)) &&
      candidate.every(([file]) => originals.has(file) || granted(file)),
    'CONFLICT',
  );
  requireThat(fitsCandidate(candidate), 'BUDGET');
  requireThat(treeDigest(candidate) === check.candidate, 'CONFLICT');
  const { load, occupied } = sourceIndex(source);
  const base = load(original.files, new Set(creationTargets(original)));
  requireThat(treeDigest(base) === original.base, 'CONFLICT');

  // CP may export sorted paths. Preserve the approved command's argv order,
  // then append only verified additions, without renewing creation rights.
  const entries: FileEntry[] = base.map(([file, text]) => {
    const next = byFile.get(file);
    requireThat(next !== undefined && (editable.has(file) || text === next), 'CONFLICT');
    return [file, next];
  });
  for (const entry of candidate) {
    if (originals.has(entry[0])) continue;
    absentFile(source.project.path, entry[0], occupied);
    entries.push(entry);
  }
  return {
    original,
    entries,
    writable: original.writable,
    permitted: [],
    requestedFiles: [],
    supporting: [],
    creationFiles: [],
    checkBase: original.checkBase ?? original.files,
    ...(original.regression && { regression: original.regression }),
  };
}

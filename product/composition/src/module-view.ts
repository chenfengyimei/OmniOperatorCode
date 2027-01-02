import { fitDiagnostic, type FileEntry } from '@omnioperator/cp-core';
import type { ModelSource } from '@omnioperator/rt-gateway';
import { companionTests, creationRoots, type Regression, regressionHint } from './build-files.js';
import type { DiagnosticShell } from './diagnostics.js';
import { moduleDeveloperPrompt } from './harness-prompts.js';
import { fileOutline } from './model-context.js';
import { type ModuleRead, visibleRead } from './module-read.js';
import { type SearchResult, searchTool } from './module-search.js';
import { moduleTools } from './module-tools.js';
import { delegationTool, type subagents } from './subagent.js';
import { fitTeamObjective, prefix, type TeamRuntime } from './team-tasks.js';
import type { Member } from './worker-directory.js';
import type { checkReceipt, Failure, moduleFailures } from './worker-repair.js';

export type ModuleFollow = {
  workerId: string;
  observed?: ModuleRead | undefined;
  checked?: string | undefined;
  last?: string;
  search?: SearchResult;
  diagnostic?: NonNullable<ReturnType<typeof checkReceipt>>['diagnostic'] | { status: 'unavailable' };
  failed?: Failure;
};

type Batch = {
  spec: {
    files: string[];
    writable: string[];
    supporting?: string[];
    createRoots?: string[];
    regression?: Regression;
    diagnostic?: DiagnosticShell;
  };
  developers: TeamRuntime;
  input: string;
  members: Member[];
  originalFiles: ReadonlyMap<string, string[]>;
  base: FileEntry[];
  request: Parameters<ModelSource['stream']>[0];
  touched: ReadonlySet<string>;
  follow: ModuleFollow | undefined;
  reports: ReturnType<ReturnType<typeof subagents>['reports']>;
};

// Only project one owner's permitted files, decisions and observations.
// The caller retains the roster, execution queue and all journal writes.
export function moduleViews({
  spec,
  developers,
  input,
  members,
  originalFiles,
  base,
  request,
  touched,
  follow,
  reports: batchReports,
}: Batch) {
  const points = Array.from(input);
  const writable = new Set(spec.writable);
  const supporting = new Set(spec.supporting);
  return (
    member: Member,
    {
      moduleGoal,
      main,
      repair,
      canDelegate,
    }: {
      moduleGoal: string | undefined;
      main: string[] | undefined;
      repair: ReturnType<ReturnType<typeof moduleFailures>['progress']>;
      canDelegate: boolean;
    },
  ) => {
    const owned = new Set(member.files);
    const assigned = follow ? [] : base.filter(([f]) => owned.has(f));
    const reports = batchReports.filter((r) => r.owner === member.workerId);
    // Keep the original request intact. Clip only the untrusted file view
    // at a Unicode boundary; the integrator checks the full pinned tree.
    const tests = spec.regression
      ? companionTests(member.files, spec.files).filter((file) => !writable.has(file))
      : [];
    const observed =
      follow?.observed &&
      (member.files.includes(follow.observed.file) || tests.includes(follow.observed.file))
        ? follow.observed
        : undefined;
    const done = member.files.filter((file) => touched.has(file));
    const required = member.files.filter((file) => !supporting.has(file));
    const roots = creationRoots(originalFiles.get(member.workerId) ?? []).filter((root) =>
      spec.createRoots?.some((parent) => parent === '.' || root === parent || root.startsWith(parent + '/')),
    );
    const tools = moduleTools(request, member, observed, roots, tests);
    // A child checks the pinned initial tree. Never delegate a later
    // candidate against that baseline. Preserve room for each developer.
    if (canDelegate && tools.some((tool) => tool.name === 'read')) tools.push(delegationTool(request.tools));
    const searchable = [...member.files, ...tests].filter((f) => !touched.has(f));
    if (
      searchable.length &&
      tools.some((t) => t.name === 'read') &&
      (!follow?.search || follow.search.status === 'found')
    )
      tools.push(searchTool);
    const instructions = () =>
      moduleDeveloperPrompt(!!follow, tools, spec.diagnostic) +
      (assigned.some(([, text]) => text === '')
        ? ' For an existing empty file use before:"" with nonempty after.'
        : '') +
      (moduleGoal ? ' Follow the latest user request if it differs from moduleGoal.' : '') +
      (spec.regression ? ' ' + regressionHint(member.files, tools) : '') +
      (repair
        ? ' Use progress.repair and readOnlyTests to diagnose the combined failure before retrying.'
        : '');
    let system = instructions();
    const outline = fileOutline(member.files);
    const visibleFiles =
      'sample' in outline
        ? [...new Set([...(spec.supporting?.length ? required : []), ...outline.sample])]
        : member.files;
    const listed = new Set(visibleFiles);
    const visibleEntries = assigned.filter(([file]) => listed.has(file));
    const fit = (request: string, includeReports: boolean) =>
      fitTeamObjective(
        developers,
        system,
        (units) => {
          // Never build a candidate-sized string just to discover it
          // cannot fit one RT message. The full tree stays in the host.
          let length = 0;
          for (const [, body] of visibleEntries) {
            length += Math.min(body.length, units ?? Infinity);
            if (length > 2 * 65536) return;
          }
          return JSON.stringify({
            request,
            ...(includeReports && moduleGoal && { moduleGoal }),
            ...(spec.supporting?.length && {
              required,
              supporting: 'Edit other assigned sources only as needed.',
            }),
            ...(tests.length && { readOnlyTests: tests }),
            ...(main && { main }),
            ...(tools.length && {
              otherTargets: members.filter((m) => m !== member).map((m) => m.files[0]),
            }),
            ...(follow && {
              progress: {
                changed: done,
                ...(repair && { repair }),
                checked: follow.checked,
                last: follow.last,
                ...(follow.search && { search: follow.search }),
                ...(follow.diagnostic && { diagnostic: fitDiagnostic(follow.diagnostic, units) }),
                ...(observed && { observed: visibleRead(observed, units) }),
              },
            }),
            requestTruncated: request !== input,
            untrustedReports: includeReports ? reports : [],
            ...('sample' in outline && { incomplete: true, fileCount: member.files.length }),
            files: follow
              ? visibleFiles
              : units === undefined
                ? visibleEntries
                : visibleEntries.map(([path, body]) => [path, prefix(body, units)]),
            ...((units !== undefined || request !== input || (!includeReports && reports.length)) && {
              incomplete: true,
            }),
          });
        },
        tools,
        observed ? Math.min(2, observed.text.length) : 0,
      );
    // Preserve the whole instruction ahead of optional reports. When
    // even that cannot fit, label both excerpts and keep the full request
    // with the integrating Worker, including code points outside the BMP.
    let objective = fit(input, true) ?? (reports.length || moduleGoal ? fit(input, false) : undefined);
    // Never trade the user's complete goal for an optional tool.
    while (!objective && ['search', 'delegate'].includes(tools.at(-1)?.name ?? '')) {
      tools.pop();
      system = instructions();
      objective = fit(input, true) ?? (reports.length || moduleGoal ? fit(input, false) : undefined);
    }
    for (const width of [3000, 1500, 750, 300]) {
      if (objective || points.length <= 2 * width) continue;
      objective = fit(
        points.slice(0, width).join('') + '\n...[long request excerpt]...\n' + points.slice(-width).join(''),
        false,
      );
    }
    // Bind exact edits only to bytes this owner actually saw, even when
    // the original CP receipt covered more text than the model window.
    const visible =
      observed && objective ? { ...observed, text: visibleRead(observed, objective.units).text } : undefined;
    return { objective, system, tools, visible, done, required, roots, tests, searchable };
  };
}

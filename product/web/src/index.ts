import { Ajv2020 } from 'ajv/dist/2020.js';
import type {
  ActivityPage,
  BranchPage,
  BudgetCenter,
  BudgetPolicy,
  BuildDefaults,
  BuildOptions,
  ClearPreview,
  DevelopmentTeam,
  ExecutionPage,
  Layout,
  LayoutView,
  ModelBinding,
  ModelCatalogue,
  ModelConnections,
  ModelDiscovery,
  ModelScope,
  OverviewPage,
  PersonalProfile,
  Preferences,
  Readiness,
  ReplyFile,
  TasksPage,
  ThreadPage,
  SessionDirectory,
  MergedHistory,
  ToolTrace,
  TurnPoint,
  TurnPreview,
  WebCommand,
  WorkerSession,
  WorkerStep,
  WorkerThread,
} from './generated.js';
import origins from './provider-ids.json' with { type: 'json' };
import {
  activitySchema,
  branchPageSchema,
  branchPageSchema36,
  budgetCenterSchema,
  budgetPolicySchema,
  buildDefaultsSchema,
  buildOptionsSchema39,
  catalogue,
  latestCatalogue,
  catalogue36,
  catalogue37,
  catalogue38,
  catalogue39,
  sessionDirectorySchema,
  mergedHistorySchema,
  currentCatalogue,
  clearPreviewSchema,
  developmentTeamSchema39,
  eighteenth,
  eighth,
  eleventh,
  executionSchema,
  fifteenth,
  fifth,
  fourteenth,
  fourth,
  layoutSchema,
  layoutViewSchema,
  layoutViewSchema31,
  layoutViewSchema32,
  local,
  modelBindingSchema,
  modelCatalogueSchema,
  modelConnectionsSchema30,
  modelDiscoverySchema,
  modelScopeSchema,
  nineteenth,
  ninth,
  original,
  overviewSchema,
  personalProfileSchema,
  preferencesSchema,
  preferencesSchema25,
  readinessSchema39,
  replyFileSchema,
  replySchema,
  routed,
  second,
  seventeenth,
  seventh,
  sixteenth,
  sixth,
  tasksSchema,
  tenth,
  third,
  thirteenth,
  thirtieth,
  thirtyFirst,
  thirtySecond,
  thirtyThird,
  thirtyFourth,
  threadPageSchema28,
  threadPageSchema36,
  toolTraceSchema,
  toolTraceSchema37,
  tracePageSize,
  turnPointSchema,
  turnPreviewSchema39,
  twelfth,
  twentieth,
  twentyEighth,
  twentyFifth,
  twentyFirst,
  twentyFourth,
  twentyNinth,
  twentySecond,
  twentySeventh,
  twentySixth,
  twentyThird,
  wire,
  workerSessionSchema,
  workerStepSchema35,
  workerThreadSchema35,
  workerThreadSchema36,
  workerThreadSchema39,
  workerStepSchema37,
  workerPageSize,
} from './schema.js';

export type {
  ActivityPage,
  BranchPage,
  BudgetCenter,
  BudgetPolicy,
  BuildDefaults,
  BuildOptions,
  ClearPreview,
  DevelopmentTeam,
  ExecutionPage,
  Layout,
  LayoutView,
  ModelBinding,
  ModelCatalogue,
  ModelConnections,
  ModelDiscovery,
  ModelScope,
  OverviewPage,
  PersonalProfile,
  Preferences,
  Readiness,
  ReplyFile,
  TasksPage,
  ThreadPage,
  SessionDirectory,
  MergedHistory,
  ToolTrace,
  TurnPoint,
  TurnPreview,
  WebCommand,
  WorkerSession,
  WorkerStep,
  WorkerThread,
};
export type Envelope = {
  version:
    | '1.0.0'
    | '1.1.0'
    | '1.2.0'
    | '1.3.0'
    | '1.4.0'
    | '1.5.0'
    | '1.6.0'
    | '1.7.0'
    | '1.8.0'
    | '1.9.0'
    | '1.10.0'
    | '1.11.0'
    | '1.12.0'
    | '1.13.0'
    | '1.14.0'
    | '1.15.0'
    | '1.16.0'
    | '1.17.0'
    | '1.18.0'
    | '1.19.0'
    | '1.20.0'
    | '1.21.0'
    | '1.22.0'
    | '1.23.0'
    | '1.24.0'
    | '1.25.0'
    | '1.26.0'
    | '1.27.0'
    | '1.28.0'
    | '1.29.0'
    | '1.30.0'
    | '1.31.0'
    | '1.32.0'
    | '1.33.0'
    | '1.34.0'
    | '1.35.0'
    | '1.36.0'
    | '1.37.0'
    | '1.38.0'
    | '1.39.0'
    | '1.40.0';
  request: string;
  build: string;
  instance: string;
  connection: string;
  activity: boolean;
  project?: string;
  trust?: number;
  generation?: number;
  body: WebCommand;
};
export type WorkbenchRequest = {
  jsonrpc: '2.0';
  id: string;
  method: 'workbench.v1';
  params: {
    project: string;
    trust: number;
    generation: number;
    body: Exclude<
      WebCommand,
      {
        action:
          | 'pair'
          | 'claim'
          | 'hello'
          | 'projects'
          | 'lock'
          | 'chooseProject'
          | 'addLocalProject'
          | 'showDirectory'
          | 'chooseEngine';
      }
    >;
  };
};
let engine: Ajv2020 | undefined;
function checker<T>(schema: object) {
  let check: ((x: unknown) => boolean) | undefined;
  return (raw: unknown): T => {
    engine ??= new Ajv2020({ ownProperties: true, strict: true });
    check ??= engine.compile(schema);
    if (!check(raw)) throw Error('INVALID');
    return structuredClone(raw) as T;
  };
}
function field(v: unknown, key: string): unknown {
  return v && typeof v === 'object' && Object.hasOwn(v, key) ? Reflect.get(v, key) : undefined;
}
// Each oneOf arm requires a different action constant. Compile the complete
// selected envelope, including its version and every surrounding constraint.
// Only the static catalogue creates cache entries.
function byAction<T>(commands: typeof catalogue, version?: Envelope['version']) {
  const checks = new Map<string, (v: unknown) => T>();
  for (const cmd of commands) {
    const tag = cmd.schema.properties['action'];
    if (
      checks.has(cmd.action) ||
      !cmd.schema.required.includes('action') ||
      field(tag, 'const') !== cmd.action
    )
      throw Error('INVALID');
    checks.set(cmd.action, checker<T>(version ? wire(version, [cmd]) : local([cmd])));
  }
  return (raw: unknown): T => {
    const body = field(version ? raw : field(raw, 'params'), 'body');
    const action = field(body, 'action');
    const selected = typeof action === 'string' && checks.get(action);
    if (!selected) throw Error('INVALID');
    return selected(raw);
  };
}
const first = byAction<Envelope>(original, '1.0.0');
const prior = byAction<Envelope>(second, '1.1.0');
const v12 = byAction<Envelope>(third, '1.2.0');
const v13 = byAction<Envelope>(fourth, '1.3.0');
const v14 = byAction<Envelope>(fifth, '1.4.0');
const v15 = byAction<Envelope>(sixth, '1.5.0');
const v16 = byAction<Envelope>(seventh, '1.6.0');
const v17 = byAction<Envelope>(eighth, '1.7.0');
const v18 = byAction<Envelope>(ninth, '1.8.0');
const v19 = byAction<Envelope>(tenth, '1.9.0');
const v110 = byAction<Envelope>(eleventh, '1.10.0');
const v111 = byAction<Envelope>(twelfth, '1.11.0');
const v112 = byAction<Envelope>(thirteenth, '1.12.0');
const v113 = byAction<Envelope>(fourteenth, '1.13.0');
const v114 = byAction<Envelope>(fifteenth, '1.14.0');
const v115 = byAction<Envelope>(sixteenth, '1.15.0');
const v116 = byAction<Envelope>(seventeenth, '1.16.0');
const v117 = byAction<Envelope>(eighteenth, '1.17.0');
const v118 = byAction<Envelope>(nineteenth, '1.18.0');
const v119 = byAction<Envelope>(twentieth, '1.19.0');
const v120 = byAction<Envelope>(twentyFirst, '1.20.0');
const v121 = byAction<Envelope>(twentySecond, '1.21.0');
const v122 = byAction<Envelope>(twentyThird, '1.22.0');
const v123 = byAction<Envelope>(twentyFourth, '1.23.0');
const v124 = byAction<Envelope>(twentyFifth, '1.24.0');
const v125 = byAction<Envelope>(twentySixth, '1.25.0');
const v126 = byAction<Envelope>(twentySeventh, '1.26.0');
const v127 = byAction<Envelope>(twentyEighth, '1.27.0');
const v128 = byAction<Envelope>(twentyNinth, '1.28.0');
const v129 = byAction<Envelope>(thirtieth, '1.29.0');
const v130 = byAction<Envelope>(thirtyFirst, '1.30.0');
const v131 = byAction<Envelope>(thirtySecond, '1.31.0');
const v132 = byAction<Envelope>(thirtyThird, '1.32.0');
const v133 = byAction<Envelope>(thirtyFourth, '1.33.0');
const v134 = byAction<Envelope>(catalogue, '1.34.0');
const priorCurrent = byAction<Envelope>(latestCatalogue, '1.35.0');
const v136 = byAction<Envelope>(catalogue36, '1.36.0');
const v137 = byAction<Envelope>(catalogue37, '1.37.0');
const v138 = byAction<Envelope>(catalogue38, '1.38.0');
const v139 = byAction<Envelope>(catalogue39, '1.39.0');
const current = byAction<Envelope>(currentCatalogue, '1.40.0');
export const sessionDirectory = checker<SessionDirectory>(sessionDirectorySchema);
export const mergedHistory = checker<MergedHistory>(mergedHistorySchema);

export { candidateLimits, candidateFileLimit, maxRequests, maxTeamSize, minRequests } from './schema.js';
export const budgetPolicy = checker<BudgetPolicy>(budgetPolicySchema);
export const budgetCenter = checker<BudgetCenter>(budgetCenterSchema);
export const developmentTeam = checker<DevelopmentTeam>(developmentTeamSchema39);
export const turnPreview = checker<TurnPreview>(turnPreviewSchema39);

// WB 1.19 reserves these prefixes only at the start of an engineering turn.
// The gateway checks client capability. The project host alone selects files.
export function inspectionPrefix(text: string) {
  return /^(?:\/inspect(?=\s|[:：]|$)|(?:请\s*)?(?:只读(?:调查|分析|查看|检查|解释|审查)?|(?:仅|只)(?:查看|分析|调查|解释))|read[- ]only(?:\s+(?:inspect|review|analy[sz]e))?\b)/i.exec(
    text.trimStart(),
  )?.[0];
}
export const workerSession = checker<WorkerSession>(workerSessionSchema);
export const replyFile = checker<ReplyFile>(replyFileSchema);
export const workerStep = checker<WorkerStep>(workerStepSchema35);
export const workerThread = checker<WorkerThread>(workerThreadSchema35);
export const workerThread36 = checker<WorkerThread>(workerThreadSchema36);
export { workerPageSize, tracePageSize };
export const workerStep37 = checker<WorkerStep>(workerStepSchema37);
const thread37 = checker<WorkerThread>(workerThreadSchema39);
function pageLength(offset: number, total: number, width: number) {
  return Math.min(width, Math.max(0, total - offset));
}
export function workerThread37(value: unknown) {
  const result = thread37(value);
  if (result.page) {
    const { offset, calls, operations } = result.page;
    const total = Math.max(calls, operations);
    if (
      total <= workerPageSize ||
      offset >= total ||
      offset % workerPageSize ||
      result.calls.length !== pageLength(offset, calls, workerPageSize) ||
      result.operations.length !== pageLength(offset, operations, workerPageSize)
    )
      throw Error('INVALID');
  }
  return result;
}
export const layout = checker<Layout>(layoutSchema);
export const layoutView31 = checker<LayoutView>(layoutViewSchema31);
export const layoutView32 = checker<LayoutView>(layoutViewSchema32);
export const layoutView = checker<LayoutView>(layoutViewSchema);
export const personalProfile = checker<PersonalProfile>(personalProfileSchema);
export const buildDefaults = checker<BuildDefaults>(buildDefaultsSchema);
export const buildOptions = checker<BuildOptions>(buildOptionsSchema39);
export const legacyPreferences = checker<Preferences>(preferencesSchema);
export const preferences = checker<Preferences>(preferencesSchema25);
const point = checker<TurnPoint>(turnPointSchema);
export function turnPoint(raw: unknown) {
  const view = point(raw);
  if (
    view.partial &&
    (view.mode === 'build' || view.mode === 'work' || !['review', 'failed', 'cancelled'].includes(view.state))
  )
    throw Error('INVALID');
  return view;
}
export const modelBinding = checker<ModelBinding>(modelBindingSchema);
export const modelCatalogue = checker<ModelCatalogue>(modelCatalogueSchema);
export const modelDiscovery = checker<ModelDiscovery>(modelDiscoverySchema);
export const modelConnections = checker<ModelConnections>(modelConnectionsSchema30);
export const boardPages = {
  overview: checker<OverviewPage>(overviewSchema),
  activity: checker<ActivityPage>(activitySchema),
  tasks: checker<TasksPage>(tasksSchema),
  execution: checker<ExecutionPage>(executionSchema),
};
export const clearPreview = checker<ClearPreview>(clearPreviewSchema);
const declaration = checker<Readiness>(readinessSchema39);
const trace = checker<ToolTrace>(toolTraceSchema);
const trace37 = checker<ToolTrace>(toolTraceSchema37);
export function readiness(value: unknown) {
  const r = declaration(value);
  if (r.state === 'declared' && r.writable > r.files) throw Error('INVALID');
  return r;
}
export function toolTrace(value: unknown) {
  return checkedTrace(trace(value));
}
export function toolTrace37(value: unknown) {
  return checkedTrace(trace37(value));
}
function checkedTrace(t: ToolTrace) {
  const offset = t.page?.offset ?? 0;
  if (
    (t.page &&
      (t.page.total <= tracePageSize ||
        offset >= t.page.total ||
        offset % tracePageSize ||
        t.operations.length !== pageLength(offset, t.page.total, tracePageSize))) ||
    t.operations.some((op, i) => op.ordinal !== offset + i + 1) ||
    (t.terminal?.service === 'stopped' && !t.terminal.verified) ||
    (t.terminal?.verified &&
      (!t.operations.length ||
        t.operations.some((o) => !o.result || !o.stop) ||
        !['none', 'stopped'].includes(t.terminal.service))) ||
    (t.approval === 'unavailable') !== (t.scope === null) ||
    ((t.operations.length || t.terminal) && !['approved', 'unavailable'].includes(t.approval))
  )
    throw Error('INVALID');
  return t;
}
export const threadPage = checker<ThreadPage>(threadPageSchema28);
export const branchPage = checker<BranchPage>(branchPageSchema);
export const threadPage36 = checker<ThreadPage>(threadPageSchema36);
export const branchPage36 = checker<BranchPage>(branchPageSchema36);
const scope = checker<ModelScope>(modelScopeSchema);
export function modelScope(value: unknown) {
  const result = scope(value);
  const m = result.model;
  if (
    m &&
    (m.provider === 'local' ? !m.origin.startsWith('http://127.0.0.1:') : origins[m.provider] !== m.origin)
  )
    throw Error('INVALID');
  return result;
}
export function envelope(raw: unknown) {
  if (raw && typeof raw === 'object' && 'version' in raw) {
    if (raw.version === '1.23.0') return v123(raw);
    if (raw.version === '1.24.0') return v124(raw);
    if (raw.version === '1.25.0') return v125(raw);
    if (raw.version === '1.26.0') return v126(raw);
    if (raw.version === '1.27.0') return v127(raw);
    if (raw.version === '1.28.0') return v128(raw);
    if (raw.version === '1.29.0') return v129(raw);
    if (raw.version === '1.31.0') return v131(raw);
    if (raw.version === '1.32.0') return v132(raw);
    if (raw.version === '1.33.0') return v133(raw);
    if (raw.version === '1.34.0') return v134(raw);
    if (raw.version === '1.35.0') return priorCurrent(raw);
    if (raw.version === '1.36.0') return v136(raw);
    if (raw.version === '1.37.0') return v137(raw);
    if (raw.version === '1.38.0') return v138(raw);
    if (raw.version === '1.40.0') return current(raw);
    if (raw.version === '1.39.0') return v139(raw);
    if (raw.version === '1.30.0') return v130(raw);
    if (raw.version === '1.22.0') return v122(raw);
    if (raw.version === '1.21.0') return v121(raw);
    if (raw.version === '1.20.0') return v120(raw);
    if (raw.version === '1.19.0') return v119(raw);
    if (raw.version === '1.18.0') return v118(raw);
    if (raw.version === '1.17.0') return v117(raw);
    if (raw.version === '1.0.0') return first(raw);
    if (raw.version === '1.1.0') return prior(raw);
    if (raw.version === '1.2.0') return v12(raw);
    if (raw.version === '1.3.0') return v13(raw);
    if (raw.version === '1.4.0') return v14(raw);
    if (raw.version === '1.5.0') return v15(raw);
    if (raw.version === '1.6.0') return v16(raw);
    if (raw.version === '1.16.0') return v116(raw);
    if (raw.version === '1.15.0') return v115(raw);
    if (raw.version === '1.14.0') return v114(raw);
    if (raw.version === '1.13.0') return v113(raw);
    if (raw.version === '1.12.0') return v112(raw);
    if (raw.version === '1.11.0') return v111(raw);
    if (raw.version === '1.10.0') return v110(raw);
    if (raw.version === '1.9.0') return v19(raw);
    if (raw.version === '1.8.0') return v18(raw);
    if (raw.version === '1.7.0') return v17(raw);
  }
  return current(raw);
}
export const workbenchRequest = byAction<WorkbenchRequest>(currentCatalogue.filter(routed));
export const reply = checker<unknown>(replySchema);
export function descriptions() {
  return structuredClone(currentCatalogue);
}

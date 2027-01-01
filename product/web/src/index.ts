import { Ajv2020 } from 'ajv/dist/2020.js';
import type {
  ExternalRegistry,
  ExternalHistory,
  ExternalReceipt,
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
  eventFilterSchema,
  externalRegistrySchema48,
  externalHistorySchema51,
  communitySchema,
  externalReceiptSchema,
  activitySchema,
  branchPageSchema,
  branchPageSchema36,
  budgetCenterSchema,
  budgetPolicySchema,
  buildDefaultsSchema,
  buildOptionsSchema54,
  type catalogue,
  catalogue54,
  latestWebVersion,
  sessionDirectorySchema,
  sessionDirectorySchema40,
  mergedHistorySchema,
  protocolCatalogues,
  clearPreviewSchema,
  developmentTeamSchema54,
  executionSchema,
  layoutSchema,
  layoutViewSchema,
  layoutViewSchema31,
  layoutViewSchema32,
  local,
  modelBindingSchema47,
  modelCatalogueSchema,
  modelConnectionsSchema30,
  modelDiscoverySchema,
  modelScopeSchema47,
  overviewSchema,
  personalProfileSchema,
  preferencesSchema,
  preferencesSchema25,
  readinessSchema54,
  replyFileSchema,
  replySchema,
  routed,
  tasksSchema,
  threadPageSchema28,
  threadPageSchema36,
  threadPageSchema49,
  threadPageSchema53,
  toolTraceSchema,
  toolTraceSchema37,
  tracePageSize,
  turnPointSchema,
  turnPreviewSchema54,
  wire,
  workerSessionSchema,
  workerStepSchema35,
  workerThreadSchema35,
  workerThreadSchema36,
  workerThreadSchema39,
  workerThreadSchema46,
  workerThreadSchema54,
  workerStepSchema37,
  workerPageSize,
} from './schema.js';

export type {
  ExternalRegistry,
  ExternalHistory,
  ExternalReceipt,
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
  version: keyof typeof protocolCatalogues;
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
export { latestWebVersion };
export const webVersions = Object.freeze(Object.keys(protocolCatalogues) as Envelope['version'][]);
const readers = new Map<string, (raw: unknown) => Envelope>(
  webVersions.map((version) => [version, byAction<Envelope>(protocolCatalogues[version], version)]),
);

export function webMinor(version: string): number {
  if (!readers.has(version)) throw Error('INVALID');
  return Number(version.split('.')[1]);
}

export function envelope(raw: unknown) {
  const version = field(raw, 'version');
  const parse = typeof version === 'string' && readers.get(version);
  if (!parse) throw Error('INVALID');
  return parse(raw);
}
export { eventTopics, externalSearchFields } from './schema.js';
export const externalEventFilter =
  checker<NonNullable<Extract<WebCommand, { action: 'externalEvents' }>['filter']>>(eventFilterSchema);
export const externalRegistry = checker<ExternalRegistry>(externalRegistrySchema48);
export const externalHistory = checker<ExternalHistory>(externalHistorySchema51);
export const communityEvent =
  checker<NonNullable<ExternalHistory['items'][number]['community']>>(communitySchema);
export const externalReceipt = checker<ExternalReceipt>(externalReceiptSchema);
const legacyDirectory = checker<SessionDirectory>(sessionDirectorySchema40);
const activeDirectory = checker<SessionDirectory>(sessionDirectorySchema);
export function sessionDirectory(raw: unknown, activity = false): SessionDirectory {
  if (!activity) return legacyDirectory(raw);
  const page = activeDirectory(raw);
  if (
    page.sessions.some((row) => row.running === undefined) ||
    page.workers.some((row) => row.running === undefined)
  )
    throw Error('INVALID');
  return page;
}
export const mergedHistory = checker<MergedHistory>(mergedHistorySchema);

export {
  pendingRunLimit,
  candidateLimits,
  candidateFileLimit,
  extendedCandidateLimits,
  extendedCandidateFileLimit,
  maxRequests,
  maxTeamSize,
  minRequests,
} from './schema.js';
export const budgetPolicy = checker<BudgetPolicy>(budgetPolicySchema);
export const budgetCenter = checker<BudgetCenter>(budgetCenterSchema);
export const developmentTeam = checker<DevelopmentTeam>(developmentTeamSchema54);
export const turnPreview = checker<TurnPreview>(turnPreviewSchema54);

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
const thread46 = checker<WorkerThread>(workerThreadSchema46);
const thread54 = checker<WorkerThread>(workerThreadSchema54);
function pageLength(offset: number, total: number, width: number) {
  return Math.min(width, Math.max(0, total - offset));
}
export function workerThread37(value: unknown) {
  return checkThreadPage(thread37(value));
}
export function workerThread46(value: unknown) {
  const result = thread46(value);
  if (result.calls.some((call) => call.shell !== undefined && call.name !== 'other')) throw Error('INVALID');
  return checkThreadPage(result);
}
export function workerThread54(value: unknown) {
  const result = thread54(value);
  if (result.calls.some((call) => call.shell !== undefined && call.name !== 'other')) throw Error('INVALID');
  return checkThreadPage(result);
}
function checkThreadPage(result: WorkerThread) {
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
export const buildOptions = checker<BuildOptions>(buildOptionsSchema54);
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
export const modelBinding = checker<ModelBinding>(modelBindingSchema47);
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
const declaration = checker<Readiness>(readinessSchema54);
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
export const threadPage49 = checker<ThreadPage>(threadPageSchema49);
export const threadPage53 = checker<ThreadPage>(threadPageSchema53);
export const branchPage36 = checker<BranchPage>(branchPageSchema36);
const scope = checker<ModelScope>(modelScopeSchema47);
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
export const workbenchRequest = byAction<WorkbenchRequest>(catalogue54.filter(routed));
export const reply = checker<unknown>(replySchema);
export function descriptions() {
  return structuredClone(protocolCatalogues[latestWebVersion]);
}

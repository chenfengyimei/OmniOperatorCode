import { Ajv2020 } from 'ajv/dist/2020.js';
import type {
  ActivityPage,
  BranchPage,
  BuildDefaults,
  BuildOptions,
  ClearPreview,
  ExecutionPage,
  ModelBinding,
  ModelCatalogue,
  ModelConnections,
  ModelDiscovery,
  ModelScope,
  OverviewPage,
  PersonalProfile,
  Preferences,
  Readiness,
  TasksPage,
  ThreadPage,
  ToolTrace,
  TurnPoint,
  WebCommand,
} from './generated.js';
import origins from './provider-ids.json' with { type: 'json' };
import {
  activitySchema,
  branchPageSchema,
  buildDefaultsSchema,
  buildOptionsSchema,
  catalogue,
  clearPreviewSchema,
  eighth,
  fourteenth,
  thirteenth,
  personalProfileSchema,
  twelfth,
  eleventh,
  executionSchema,
  fifth,
  fourth,
  local,
  modelBindingSchema,
  modelCatalogueSchema,
  modelConnectionsSchema,
  modelDiscoverySchema,
  modelScopeSchema,
  ninth,
  original,
  overviewSchema,
  preferencesSchema,
  readinessSchema,
  replySchema,
  routed,
  second,
  seventh,
  sixth,
  tasksSchema,
  tenth,
  third,
  threadPageSchema,
  toolTraceSchema,
  turnPointSchema,
  wire,
} from './schema.js';

export type {
  ActivityPage,
  BranchPage,
  BuildDefaults,
  BuildOptions,
  ClearPreview,
  ExecutionPage,
  ModelBinding,
  ModelCatalogue,
  ModelConnections,
  ModelDiscovery,
  ModelScope,
  OverviewPage,
  PersonalProfile,
  Preferences,
  Readiness,
  TasksPage,
  ThreadPage,
  ToolTrace,
  TurnPoint,
  WebCommand,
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
    | '1.14.0';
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
const current = byAction<Envelope>(catalogue, '1.14.0');
export const personalProfile = checker<PersonalProfile>(personalProfileSchema);
export const buildDefaults = checker<BuildDefaults>(buildDefaultsSchema);
export const buildOptions = checker<BuildOptions>(buildOptionsSchema);
export const preferences = checker<Preferences>(preferencesSchema);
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
export const modelConnections = checker<ModelConnections>(modelConnectionsSchema);
export const boardPages = {
  overview: checker<OverviewPage>(overviewSchema),
  activity: checker<ActivityPage>(activitySchema),
  tasks: checker<TasksPage>(tasksSchema),
  execution: checker<ExecutionPage>(executionSchema),
};
export const clearPreview = checker<ClearPreview>(clearPreviewSchema);
const declaration = checker<Readiness>(readinessSchema);
const trace = checker<ToolTrace>(toolTraceSchema);
export function readiness(value: unknown) {
  const r = declaration(value);
  if (r.state === 'declared' && r.writable > r.files) throw Error('INVALID');
  return r;
}
export function toolTrace(value: unknown) {
  const t = trace(value);
  if (
    t.operations.some((op, i) => op.ordinal !== i + 1) ||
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
export const threadPage = checker<ThreadPage>(threadPageSchema);
export const branchPage = checker<BranchPage>(branchPageSchema);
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
    if (raw.version === '1.0.0') return first(raw);
    if (raw.version === '1.1.0') return prior(raw);
    if (raw.version === '1.2.0') return v12(raw);
    if (raw.version === '1.3.0') return v13(raw);
    if (raw.version === '1.4.0') return v14(raw);
    if (raw.version === '1.5.0') return v15(raw);
    if (raw.version === '1.6.0') return v16(raw);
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
export const workbenchRequest = byAction<WorkbenchRequest>(catalogue.filter(routed));
export const reply = checker<unknown>(replySchema);
export function descriptions() {
  return structuredClone(catalogue);
}

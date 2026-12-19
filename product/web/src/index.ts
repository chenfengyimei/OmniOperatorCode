import { Ajv2020 } from 'ajv/dist/2020.js';
import type {
  ActivityPage,
  ExecutionPage,
  OverviewPage,
  TasksPage,
  BranchPage,
  ClearPreview,
  ModelScope,
  Readiness,
  ThreadPage,
  ToolTrace,
  WebCommand,
} from './generated.js';
import {
  eighth,
  overviewSchema,
  activitySchema,
  tasksSchema,
  executionSchema,
  branchPageSchema,
  catalogue,
  clearPreviewSchema,
  fifth,
  fourth,
  local,
  modelScopeSchema,
  original,
  readinessSchema,
  replySchema,
  routed,
  second,
  seventh,
  sixth,
  third,
  threadPageSchema,
  toolTraceSchema,
  wire,
} from './schema.js';

export type {
  ActivityPage,
  ExecutionPage,
  OverviewPage,
  TasksPage,
  BranchPage,
  ClearPreview,
  ModelScope,
  Readiness,
  ThreadPage,
  ToolTrace,
  WebCommand,
};
export type Envelope = {
  version: '1.0.0' | '1.1.0' | '1.2.0' | '1.3.0' | '1.4.0' | '1.5.0' | '1.6.0' | '1.7.0' | '1.8.0';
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
          | 'showDirectory';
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
const current = byAction<Envelope>(catalogue, '1.8.0');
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
export const modelScope = checker<ModelScope>(modelScopeSchema);
export function envelope(raw: unknown) {
  if (raw && typeof raw === 'object' && 'version' in raw) {
    if (raw.version === '1.0.0') return first(raw);
    if (raw.version === '1.1.0') return prior(raw);
    if (raw.version === '1.2.0') return v12(raw);
    if (raw.version === '1.3.0') return v13(raw);
    if (raw.version === '1.4.0') return v14(raw);
    if (raw.version === '1.5.0') return v15(raw);
    if (raw.version === '1.6.0') return v16(raw);
    if (raw.version === '1.7.0') return v17(raw);
  }
  return current(raw);
}
export const workbenchRequest = byAction<WorkbenchRequest>(catalogue.filter(routed));
export const reply = checker<unknown>(replySchema);
export function descriptions() {
  return structuredClone(catalogue);
}

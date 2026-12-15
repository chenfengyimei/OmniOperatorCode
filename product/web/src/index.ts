import { Ajv2020 } from 'ajv/dist/2020.js';
import type { WebCommand, ModelScope } from './generated.js';
import {
  catalogue,
  ipcSchema,
  modelScopeSchema,
  originalRequest,
  secondRequest,
  replySchema,
  requestSchema,
} from './schema.js';

export type { WebCommand, ModelScope };
export type Envelope = {
  version: '1.0.0' | '1.1.0' | '1.2.0';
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
    body: Exclude<WebCommand, { action: 'pair' | 'claim' | 'hello' | 'projects' | 'lock' }>;
  };
};
function checker<T>(schema: object) {
  let check: ((x: unknown) => boolean) | undefined;
  return (raw: unknown): T => {
    check ??= new Ajv2020({ ownProperties: true, strict: true }).compile(schema);
    if (!check(raw)) throw Error('INVALID');
    return structuredClone(raw) as T;
  };
}
const first = checker<Envelope>(originalRequest);
const prior = checker<Envelope>(secondRequest);
const current = checker<Envelope>(requestSchema);
export const modelScope = checker<ModelScope>(modelScopeSchema);
export function envelope(raw: unknown) {
  if (raw && typeof raw === 'object' && 'version' in raw) {
    if (raw.version === '1.0.0') return first(raw);
    if (raw.version === '1.1.0') return prior(raw);
  }
  return current(raw);
}
export const workbenchRequest = checker<WorkbenchRequest>(ipcSchema);
export const reply = checker<unknown>(replySchema);
export function descriptions() {
  return structuredClone(catalogue);
}

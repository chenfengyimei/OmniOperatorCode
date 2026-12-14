import { Ajv2020 } from 'ajv/dist/2020.js';
import { canonicalize } from '@omnioperator/protocols';
import type { LocalRequest } from './operator.js';

export const caseKinds = [
  'assist',
  'takeover',
  'integration',
  'review',
  'arbitration',
  'recovery',
  'human',
  'domain',
] as const;
export type CaseKind = (typeof caseKinds)[number];
export const edits = [
  'subject',
  'propose',
  'activate',
  'suspend',
  'resume',
  'close',
  'change',
  'vote',
  'approve',
  'publish',
  'dependency',
  'sync',
  'ack',
  'obligation',
  'group',
  'members',
  'integrate',
  'intervene',
] as const;
export const queries = [
  'list',
  'relationship',
  'history',
  'graph',
  'changes',
  'contract',
  'validate',
  'impact',
  'dependencies',
  'membership',
  'templates',
  'pending',
] as const;
export type Action = (typeof edits)[number] | (typeof queries)[number];
export interface Collaboration {
  action: Action;
  trust: number;
  key: string;
  data: Record<string, unknown>;
}
export interface CollaborationRequest {
  jsonrpc: '2.0';
  id: string;
  method: 'collaboration.v1';
  params: Collaboration & { project: string };
}
export type ChannelRequest = LocalRequest | CollaborationRequest;
const id = { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,63}$' };
const record = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
export const collaborationSchema = record({
  jsonrpc: { const: '2.0' },
  id,
  method: { const: 'collaboration.v1' },
  params: record({
    project: id,
    trust: { type: 'integer', minimum: 1, maximum: 2147483647 },
    key: id,
    action: { enum: [...edits, ...queries] },
    data: { type: 'object', maxProperties: 24 },
  }),
});
const definition = structuredClone(collaborationSchema);
const compile = () =>
  new Ajv2020({ strict: true, ownProperties: true }).compile<CollaborationRequest>(definition);
let check: ReturnType<typeof compile> | undefined;
export function collaborationRequest(raw: unknown): CollaborationRequest {
  check ??= compile();
  if (!canonicalize(raw).ok || !check(raw) || JSON.stringify(raw).length > 32768) throw Error('INVALID');
  return structuredClone(raw);
}

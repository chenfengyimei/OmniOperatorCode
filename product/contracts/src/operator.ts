import { Ajv2020 } from 'ajv/dist/2020.js';
import { canonicalize } from '@omnioperator/protocols';
import type { RpcRequest } from './generated.js';

export type OperatorCommand =
  | { action: 'prepare'; run: string; kind: 'apply' | 'undo' | 'commit'; key: string }
  | { action: 'approve' | 'reject' | 'resolve'; ticket: string; digest: string; key: string }
  | { action: 'inspect'; ticket: string }
  | { action: 'search'; query: string; after: number }
  | { action: 'terminal'; run: string }
  | { action: 'take'; run: string; owner: string; generation: number; key: string }
  | { action: 'publish'; run: string; key: string }
  | { action: 'send' | 'reconcile' | 'withdraw' | 'repair'; ticket: string; digest: string; key: string }
  | { action: 'draft'; session: string }
  | { action: 'save'; session: string; revision: number; text: string; key: string };
export type OperatorRequest = {
  jsonrpc: '2.0';
  method: 'operator.v1';
  id: string;
  params: OperatorCommand & { project: string };
};
export type LocalRequest = RpcRequest | OperatorRequest;
const id = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$' };
const nat = { type: 'integer', minimum: 0, maximum: 2147483647 };
const record = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const command = (action: string, ...fields: [Record<string, unknown>]) =>
  record({ project: id, action: { const: action }, ...fields[0] });
export const operatorSchema = record({
  jsonrpc: { const: '2.0' },
  method: { const: 'operator.v1' },
  id,
  params: {
    oneOf: [
      command('prepare', { run: id, key: id, kind: { enum: ['apply', 'undo', 'commit'] } }),
      ...['approve', 'reject', 'resolve'].map((a) =>
        command(a, { ticket: id, key: id, digest: { type: 'string', pattern: '^[0-9a-f]{64}$' } }),
      ),
      command('inspect', { ticket: id }),
      command('search', { query: { type: 'string', minLength: 1, maxLength: 128 }, after: nat }),
      command('terminal', { run: id }),
      command('take', { run: id, owner: id, generation: nat, key: id }),
      command('publish', { run: id, key: id }),
      ...['send', 'reconcile', 'withdraw', 'repair'].map((a) =>
        command(a, { ticket: id, key: id, digest: { type: 'string', pattern: '^[0-9a-f]{64}$' } }),
      ),
      command('draft', { session: id }),
      command('save', { session: id, revision: nat, text: { type: 'string', maxLength: 4096 }, key: id }),
    ],
  },
});
// Snapshot before exposing the schema. Most processes never exercise owner commands.
const definition = structuredClone(operatorSchema);
const compile = () => new Ajv2020({ strict: true, ownProperties: true }).compile<OperatorRequest>(definition);
let valid: ReturnType<typeof compile> | undefined;
export function operatorRequest(data: unknown): OperatorRequest {
  valid ??= compile();
  if (!canonicalize(data).ok || !valid(data)) throw Error('INVALID');
  return structuredClone(data);
}

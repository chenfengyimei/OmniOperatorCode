import { Ajv2020 } from 'ajv/dist/2020.js';
import { canonicalize } from '@omnioperator/protocols';
import { commonSchemas, type ModelSetParams, productSchemas } from './generated.js';

type Budget = 'tokens' | 'cost' | 'rate';
export type ModelConfiguration = Omit<ModelSetParams, 'project' | Budget> &
  Partial<Pick<ModelSetParams, Budget>>;
export type ModelRequest = {
  jsonrpc: '2.0';
  id: string;
  method: 'model.configure.v1';
  params: ModelConfiguration & { project: string; trust: number };
};

// Keep the PD05 destinations, request keys and revisions. Omitted allowances
// inherit the current project's values under the host's command transaction.
const { RpcRequest, ModelSetParams: settings } = productSchemas.pd05.$defs;
const { revision: natural } = settings.properties;
export const modelRequestSchema: Record<string, unknown> = structuredClone({
  ...RpcRequest,
  properties: {
    ...RpcRequest.properties,
    method: { const: 'model.configure.v1' },
    params: {
      ...settings,
      properties: { ...settings.properties, trust: natural, tokens: natural, cost: natural },
      required: [...settings.required.filter((k) => !['tokens', 'cost', 'rate'].includes(k)), 'trust'],
    },
  },
});
const definition = structuredClone(modelRequestSchema);
function compile() {
  const ajv = new Ajv2020({ strict: true, ownProperties: true });
  for (const schema of commonSchemas) ajv.addSchema(schema);
  return ajv.compile<ModelRequest>(definition);
}
let valid: ReturnType<typeof compile> | undefined;
export function modelRequest(data: unknown): ModelRequest {
  valid ??= compile();
  if (!canonicalize(data).ok || !valid(data)) throw Error('INVALID');
  return structuredClone(data);
}

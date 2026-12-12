import type { Client } from '@omnioperator/sdk';
import * as P from '@omnioperator/protocols';
import {
  ensure,
  hash,
  check,
  type ToolSpec,
  type ToolPort,
  type Operation,
} from '@omnioperator/rt-contracts';
import type { Binding } from '@omnioperator/rt-tools';
function project(view: P.View, callId: string): Operation {
  const operationId = view.id;
  const { receipt, resolution } = view;
  if (view.phase === 'review' && !resolution) return { operationId, state: 'review' };
  if (!receipt || view.cleanup === 'held') return { operationId, state: 'waiting' };
  const effect = resolution ?? receipt.effect;
  if (effect === 'unknown' || receipt.operationId !== operationId) return { operationId, state: 'review' };
  const status =
    receipt.reason === 'succeeded'
      ? 'ok'
      : receipt.reason === 'cancel'
        ? 'cancelled'
        : ['denied', 'revoked'].includes(receipt.reason)
          ? 'denied'
          : 'failed';
  const digest =
    typeof receipt.result === 'string' && /^[0-9a-f]{64}$/.test(receipt.result) ? receipt.result : undefined;
  return {
    operationId,
    state: 'settled',
    result: {
      callId,
      status,
      effect,
      ...(digest ? { digest } : {}),
      ...(receipt.code ? { code: receipt.code } : {}),
    },
  };
}
export interface KernelTool {
  client: Client;
  grantId: string;
  request: Omit<P.Request, 'key'>;
  name: string;
  description: string;
  workspace: string;
  mode: Binding['mode'];
}
export function bindKernel(input: KernelTool): Binding {
  const { client, grantId, name, description, workspace, mode } = input;
  check('Id', grantId);
  const checked = P.validate('Request', { ...input.request, key: 'preflight' });
  ensure(
    checked.ok &&
      checked.value.isolation === 'isolated' &&
      checked.value.capability.name === 'sandbox.run' &&
      checked.value.capability.version === '2.0.0',
    'DENIED',
  );
  const template = checked.value;
  const spec: ToolSpec = {
    name,
    description,
    parameters: JSON.stringify({ type: 'object', properties: {}, additionalProperties: false }),
  };
  const port: ToolPort = {
    async submit(key, callId, args) {
      ensure(!Object.keys(args).length, 'DENIED');
      const found = await client.discover(template.capability.name, template.targetId);
      if (
        !found.ok ||
        !found.value.some(
          (c) =>
            c.state === 'active' &&
            c.ref.version === template.capability.version &&
            c.ref.generation === template.capability.generation,
        )
      )
        return { state: 'settled', result: { callId, status: 'denied', effect: 'none', code: 'DENIED' } };
      const response = await client.submit(grantId, { ...template, key });
      if (response.ok) return project(response.value, callId);
      if (P.retryHint(response.error.code) === 'stop' && !response.error.operationId)
        return {
          state: 'settled',
          result: { callId, status: 'denied', effect: 'none', code: response.error.code },
        };
      return { state: 'review' };
    },
    async inspect(key, callId, cancel) {
      const found = await client.byKey(key);
      if (!found.ok) return { state: 'review' };
      const current =
        cancel && !found.value.receipt
          ? await client.cancel(found.value.id)
          : await client.get(found.value.id);
      return current.ok ? project(current.value, callId) : { state: 'review', operationId: found.value.id };
    },
  };
  return { spec, workspace, mode, identity: hash([workspace, template, grantId]), port };
}

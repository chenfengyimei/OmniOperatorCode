import { withToolFault } from '@omnioperator/rt-contracts/tool-fault-v1';
import type { Client } from '@omnioperator/sdk';
import * as P from '@omnioperator/protocols';
import { ensure, hash, check, type ToolSpec, type ToolPort } from '@omnioperator/rt-contracts';
import type { Binding } from '@omnioperator/rt-tools';
import { beforeSubmitFailure, project } from './operation.js';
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
      let found: P.Result<P.Capability[]>;
      try {
        found = await client.discover(template.capability.name, template.targetId);
      } catch (error) {
        return beforeSubmitFailure(callId, error);
      }
      if (!found.ok) return beforeSubmitFailure(callId, found.error.code);
      if (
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
      return withToolFault(
        { state: 'review', ...(response.error.operationId && { operationId: response.error.operationId }) },
        response.error.code,
      );
    },
    async inspect(key, callId, cancel) {
      const found = await client.byKey(key);
      if (!found.ok) return withToolFault({ state: 'review' }, found.error.code);
      const current =
        cancel && !found.value.receipt
          ? await client.cancel(found.value.id)
          : await client.get(found.value.id);
      if (current.ok && current.value.id !== found.value.id)
        return withToolFault({ state: 'review', operationId: found.value.id }, 'CORRUPT');
      return current.ok
        ? project(current.value, callId)
        : withToolFault({ state: 'review', operationId: found.value.id }, current.error.code);
    },
  };
  return { spec, workspace, mode, identity: hash([workspace, template, grantId]), port };
}

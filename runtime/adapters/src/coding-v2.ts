import type { Client } from '@omnioperator/sdk';
import * as P from '@omnioperator/protocols';
import {
  ensure,
  check,
  validate,
  type ToolSpec,
  type Operation,
  type ToolPort,
} from '@omnioperator/rt-contracts';
import { attach, type Projection } from '@omnioperator/rt-tools/projection-v2';
import type { Binding } from '@omnioperator/rt-tools';
import { project } from './operation.js';
export interface BoundTool {
  client: Client;
  grantId: string;
  bindingDigest: string;
  targetId: string;
  spec: ToolSpec;
  workspace: string;
  admit(key: string, args: Readonly<Record<string, unknown>>): P.Result<P.Request>;
  read: Projection;
  collect(key: string, op: Operation): void;
}
export function bindDevelopment(input: BoundTool): Binding {
  const { client, grantId, bindingDigest, targetId, workspace, admit, read, collect } = input;
  const spec = validate('rt08', input.spec);
  check('Id', workspace);
  for (const id of [targetId, grantId]) ensure(P.validate('Id', id).ok);
  ensure(P.validate('Digest', bindingDigest).ok);
  const denied = (callId: string, code: P.Code = 'DENIED'): Operation => ({
    state: 'settled',
    result: { callId, effect: 'none', status: 'denied', code },
  });
  function summarize(key: string, view: P.View, callId: string): Operation {
    const op = project(view, callId);
    if (op.state === 'settled') {
      try {
        collect(key, structuredClone(op));
      } catch {
        return { operationId: view.id, state: 'review' };
      }
    }
    return op;
  }
  const port: ToolPort = {
    async submit(key, callId, args) {
      const accepted = admit(key, structuredClone(args));
      if (!accepted.ok) return denied(callId, accepted.error.code);
      const parsed = P.validate('Request', accepted.value);
      if (!parsed.ok) return denied(callId, parsed.error.code);
      const r = parsed.value;
      if (
        r.key !== key ||
        r.isolation !== 'isolated' ||
        r.capability.name !== 'sandbox.run' ||
        r.capability.version !== '3.0.0' ||
        r.targetId !== targetId ||
        !P.validate('Digest', r.args['binding']).ok ||
        Object.keys(r.args).length !== 1
      )
        return denied(callId);
      const v = await client.submit(grantId, r);
      if (v.ok) return summarize(key, v.value, callId);
      if (P.retryHint(v.error.code) === 'stop' && !v.error.operationId) {
        const rejection = denied(callId, v.error.code);
        collect(key, rejection);
        return rejection;
      }
      return { state: 'review' };
    },
    async inspect(key, callId, cancel) {
      const v = await client.byKey(key);
      if (!v.ok) return { state: 'review' };
      const current =
        cancel && !v.value.receipt ? await client.cancel(v.value.id) : await client.get(v.value.id);
      return current.ok
        ? summarize(key, current.value, callId)
        : { state: 'review', operationId: v.value.id };
    },
  };
  attach(port, read);
  return { identity: bindingDigest, workspace, mode: 'exclusive', spec, port };
}

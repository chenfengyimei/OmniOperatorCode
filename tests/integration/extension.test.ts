import { expect, it } from 'vitest';
import * as P from '@omnioperator/protocols';
import { createKernel, type BackendBinding, type Definition, type Options } from '@omnioperator/composition';
import type { Client } from '@omnioperator/sdk';

// An external host can compile this entire example without core, services or the test harness.
function value<T>(r: P.Result<T>): T {
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
}
const ref = { name: 'example.length', version: '1.0.0', generation: 1 };
function lengthDefinition(): Definition {
  const input = value(
    P.digest('schema', {
      type: 'object',
      required: ['text'],
      properties: { text: { type: 'string' } },
      additionalProperties: false,
    }),
  );
  const output = value(P.digest('schema', { type: 'integer', minimum: 0 }));
  return {
    declaration: {
      name: ref.name,
      version: ref.version,
      input,
      output,
      effect: 'read',
      isolation: 'mock',
      approval: false,
    },
    validator: {
      input,
      output,
      accepts: (args) => Object.keys(args).length === 1 && typeof args['text'] === 'string',
      returns: (result) => typeof result === 'number' && Number.isSafeInteger(result) && result >= 0,
    },
  };
}

function lengthBackend() {
  const backendId = 'example';
  const tickets = new WeakMap<P.Permit, P.Dispatch>();
  const live = new Map<P.Environment, P.Dispatch>();
  let calls = 0;
  const binding: BackendBinding = {
    backendId,
    revision: 1,
    issue(dispatch) {
      const permit = Object.freeze({}) as P.Permit;
      tickets.set(permit, dispatch);
      return permit;
    },
    adapter: {
      async probe() {
        return P.ok({ backendId, revision: 1, available: true, kind: 'mock' });
      },
      async create(dispatch, permit) {
        if (tickets.get(permit) !== dispatch) return P.fail('DENIED');
        tickets.delete(permit);
        const env = Object.freeze({}) as P.Environment;
        live.set(env, dispatch);
        return P.ok(env);
      },
      async execute(env, signal) {
        const d = live.get(env);
        if (!d || !P.sameCapability(d.capability, ref) || signal.aborted) return P.fail('DENIED');
        calls++;
        return P.ok({
          operationId: d.operationId,
          bootId: d.lease.bootId,
          fence: d.lease.fence,
          status: 'ok',
          effect: 'none',
          result: String(d.args['text']).length,
        });
      },
      async cancel() {
        return P.ok(undefined);
      },
      async destroy(env) {
        const d = live.get(env);
        if (!d || !live.delete(env)) return P.fail('DENIED');
        return P.ok({
          backendId,
          operationId: d.operationId,
          bootId: d.lease.bootId,
          fence: d.lease.fence,
          stopped: true,
        });
      },
      async inspect() {
        return P.ok(undefined);
      },
    },
  };
  return { binding, live, calls: () => calls };
}

it('a host adds an unrelated read capability and a new mock adapter using only published interfaces', async () => {
  const actor = { spaceId: 'example', principalId: 'host' };
  const subject = { ...actor, principalId: 'reader' };
  const backend = lengthBackend();
  const options: Options = {
    storage: { kind: 'memory' },
    principals: [
      { role: 'identity', actor },
      { role: 'grants', actor },
    ],
    backend: backend.binding,
    definitions: [lengthDefinition()],
  };
  const kernel = createKernel(options);
  value(await kernel.start());
  try {
    const manage = value(kernel.management());
    const until = Date.now() + 60000;
    const client: Client = value(
      await manage.connect(value(manage.admin('identity', actor.spaceId)), subject, until),
    );
    const targetId = 'document';
    expect(value(await client.discover(ref.name, targetId))).toEqual([]);
    const grant = value(
      await manage.grant(value(manage.admin('grants', actor.spaceId)), {
        subject,
        targetId,
        action: 'invoke',
        capability: ref,
        approval: false,
        until,
      }),
    );
    expect(value(await client.discover(ref.name, targetId))[0]?.ref).toEqual(ref);
    const request: P.Request = {
      key: 'size',
      capability: ref,
      targetId,
      args: { text: 'hello' },
      isolation: 'mock',
      timeoutMs: 5000,
    };
    expect(await client.submit(grant.id, { ...request, args: {} })).toMatchObject({
      ok: false,
      error: { code: 'INVALID' },
    });
    const op = value(await client.submit(grant.id, request));
    await new Promise<void>((done) => setImmediate(done));
    expect(value(await client.get(op.id))).toMatchObject({
      phase: 'settled',
      cleanup: 'clear',
      receipt: { reason: 'succeeded', effect: 'none', result: 5 },
    });
    expect(value(await client.submit(grant.id, request)).id).toBe(op.id);
    expect(backend.calls()).toBe(1);
    expect(backend.live.size).toBe(0);
  } finally {
    expect(value(await kernel.close()).complete).toBe(true);
  }
});

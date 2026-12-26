import { fail, ok, type View } from '@omnioperator/protocols';
import { bindKernel } from '@omnioperator/rt-adapters';
import { bindDevelopment } from '@omnioperator/rt-adapters/coding-v2';
import { RuntimeFault } from '@omnioperator/rt-contracts';
import { toolFaultOf } from '@omnioperator/rt-contracts/tool-fault-v1';
import type { Client } from '@omnioperator/sdk';
import { expect, test, vi } from 'vitest';
import { answer, calls, mock, port, settled, tool } from './fixtures.ts';
import { fixture } from './runner.ts';

function kernel(client: Partial<Client>) {
  return bindKernel({
    ...tool,
    mode: 'read',
    workspace: 'workspace',
    grantId: 'grant',
    client: client as Client,
    request: {
      targetId: 'source',
      capability: { name: 'sandbox.run', version: '2.0.0', generation: 1 },
      args: {},
      isolation: 'isolated',
      timeoutMs: 5000,
    },
  }).port;
}

test.each(['TIMEOUT', 'UNAVAILABLE', 'UNKNOWN', 'CONFLICT'] as const)(
  'a local %s before submit is final and the model can respond',
  async (reason) => {
    const submit = vi.fn();
    const client = {
      submit,
      async discover() {
        if (reason === 'UNAVAILABLE') return fail(reason);
        if (reason === 'UNKNOWN') throw Error('do not expose private details');
        throw new RuntimeFault(reason);
      },
    };
    const binding =
      reason === 'CONFLICT'
        ? bindDevelopment({
            client: client as unknown as Client,
            grantId: 'grant',
            targetId: 'source',
            bindingDigest: 'a'.repeat(64),
            spec: tool,
            workspace: 'workspace',
            admit() {
              throw new RuntimeFault(reason);
            },
            collect() {
              throw Error('unexpected collection');
            },
            read: () => undefined,
          }).port
        : kernel(client);
    let seen = '';
    const f = fixture(
      mock((request) => {
        if (request.messages.at(-1)?.role !== 'tool') return calls('read');
        seen = request.messages.at(-1)?.content ?? '';
        return answer('informed');
      }),
      binding,
    );
    try {
      const id = f.runner.submit('read');
      await f.runner.idle();
      expect(submit).not.toHaveBeenCalled();
      expect(f.run(id).view.state).toBe('completed');
      expect(JSON.parse(seen)).toEqual({ callId: 'c0', code: reason, status: 'failed', effect: 'none' });
      expect(f.book.read().audit).toContainEqual(expect.objectContaining({ kind: 'tool', code: reason }));
      expect(JSON.stringify(f.book.read())).not.toContain('private details');
    } finally {
      await f.close();
    }
  },
);

test.each(['DENIED', 'CONFLICT', 'INVALID'] as const)(
  'post-submit %s stays unresolved and never resubmits',
  async (code) => {
    const submit = vi.fn(async () => {
      if (code === 'INVALID') return settled('wrong-id');
      throw new RuntimeFault(code);
    });
    const f = fixture(
      mock(() => calls('read')),
      {
        ...port,
        submit,
        async inspect() {
          return { state: 'review' };
        },
      },
    );
    try {
      const id = f.runner.submit('read');
      await f.runner.idle();
      expect(f.run(id).view).toMatchObject({ state: 'waiting-review', reason: code });
      f.runner.wake();
      await f.runner.idle();
      expect(f.run(id).intents[0]?.result).toBeUndefined();
      expect(submit).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  },
);

test('a failed lookup keeps the known operation, diagnoses changes and recovers by the same key', async () => {
  const keys: string[] = [];
  let lookup: 'UNAVAILABLE' | 'TIMEOUT' | 'ok' = 'UNAVAILABLE';
  const submit = vi.fn(async () => ({ state: 'waiting' as const, operationId: 'original' }));
  const view: View = { id: 'original', phase: 'ready', revision: 1, cleanup: 'clear' };
  const { inspect } = kernel({
    async byKey(key) {
      keys.push(key);
      return lookup === 'ok' ? ok(view) : fail(lookup);
    },
    async get() {
      return ok({
        ...view,
        phase: 'settled',
        receipt: { operationId: view.id, effect: 'none', reason: 'succeeded', at: 1 },
      });
    },
  });
  const plan = [calls('read'), answer()];
  const f = fixture(
    mock(() => plan.shift() ?? answer()),
    { submit, inspect },
  );
  try {
    const id = f.runner.submit('read');
    await f.runner.idle();
    const key = f.run(id).intents[0]?.key;
    let count = 1;
    for (lookup of ['UNAVAILABLE', 'TIMEOUT', 'TIMEOUT', 'ok'] as const) {
      f.runner.wake();
      await f.runner.idle();
      expect(keys).toHaveLength(++count);
      if (lookup === 'ok') break;
      expect(f.run(id).view).toMatchObject({ state: 'waiting-review', reason: lookup });
      expect(f.run(id).intents[0]).toMatchObject({ state: 'review', key, operationId: view.id });
    }
    expect(f.run(id).view.state).toBe('completed');
    // One initial lookup plus its single transient recheck, followed by
    // exactly one lookup per explicit wake from waiting-review.
    expect(keys).toEqual([key, key, key, key, key]);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(
      f.book
        .read()
        .audit.filter((a) => a.operationId === view.id && a.code)
        .map((a) => a.code),
    ).toEqual(['UNAVAILABLE', 'TIMEOUT']);
  } finally {
    await f.close();
  }
});

test.each(['waiting', 'settled', 'different'] as const)(
  'a %s observation cannot clear or replace the original operation id',
  async (type) => {
    const f = fixture(
      mock(() => calls('read')),
      {
        async submit() {
          return { state: 'waiting', operationId: 'original' };
        },
        async inspect(_, id) {
          if (type === 'different') return { state: 'review', operationId: 'other' };
          if (type === 'waiting') return { state: 'waiting' };
          return { state: 'settled', result: { callId: id, status: 'ok', effect: 'none' } };
        },
      },
    );
    try {
      const id = f.runner.submit('read');
      await f.runner.idle();
      f.runner.wake();
      await f.runner.idle();
      expect(f.run(id).view).toMatchObject({ state: 'waiting-review', reason: 'INVALID' });
      expect(f.run(id).intents[0]).toMatchObject({ state: 'review', operationId: 'original' });
      expect(f.run(id).intents[0]?.result).toBeUndefined();
    } finally {
      await f.close();
    }
  },
);

test('inspection requires a matching id and preserves a matching uncertain receipt reason', async () => {
  const base: View = { id: 'original', phase: 'ready', revision: 1, cleanup: 'clear' };
  const receipt = {
    operationId: base.id,
    effect: 'unknown',
    reason: 'timeout',
    code: 'TIMEOUT',
    at: 1,
  } as const;
  const inspect = (current: View) =>
    kernel({ byKey: async () => ok(base), get: async () => ok(current) }).inspect('key', 'call', false);
  for (const current of [
    {
      ...base,
      id: 'unrelated',
      phase: 'settled' as const,
      receipt: { ...receipt, operationId: 'unrelated', effect: 'applied' as const },
    },
    { ...base, phase: 'settled' as const },
    { ...base, phase: 'review' as const, receipt: { ...receipt, operationId: 'unrelated' } },
  ]) {
    const op = await inspect(current);
    expect(op).toEqual({ operationId: base.id, state: 'review' });
    expect(toolFaultOf(op)).toBe('CORRUPT');
  }
  const op = await inspect({ ...base, phase: 'review', receipt });
  expect(op.state).toBe('review');
  expect(toolFaultOf(op)).toBe('TIMEOUT');
});

test.each([
  ['STALE', 'CONFLICT'],
  ['BLOCKED', 'DENIED'],
  ['ISOLATION', 'DENIED'],
  ['BUSY', 'UNAVAILABLE'],
] as const)('kernel %s keeps the receipt code and has a stable tool diagnostic', async (code, reason) => {
  const unresolved = await kernel({ byKey: async () => fail(code) }).inspect('key', 'c0', false);
  expect(unresolved.state).toBe('review');
  expect(toolFaultOf(unresolved)).toBe(reason);
  const f = fixture(
    mock((req) => (req.messages.at(-1)?.role === 'tool' ? answer() : calls('read'))),
    {
      ...port,
      async submit(_, callId) {
        return { state: 'settled', result: { callId, status: 'failed', effect: 'none', code } };
      },
    },
  );
  try {
    const id = f.runner.submit('check');
    await f.runner.idle();
    expect(f.run(id).view.state).toBe('completed');
    expect(f.run(id).intents[0]?.result?.code).toBe(code);
    expect(f.book.read().audit).toContainEqual(expect.objectContaining({ kind: 'tool', code: reason }));
  } finally {
    await f.close();
  }
});

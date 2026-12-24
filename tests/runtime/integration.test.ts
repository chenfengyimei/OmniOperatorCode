import { readRunFacts } from '@omnioperator/rt-composition/facts-v1';
import { test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRuntime, type HostConfig } from '@omnioperator/rt-composition';
import { bindKernel } from '@omnioperator/rt-adapters';
import { gateway } from '@omnioperator/rt-gateway';
import { chat } from '@omnioperator/rt-providers';
import { fixture, real, eventually } from '../integration/isolated-fixture.ts';
import { unwrap } from '../sandbox/fixtures.ts';
import { enabled } from '../isolation/container-fixture.ts';
import { answer, calls, definition, limits, price, assignment } from './fixtures.ts';
import { serve, sse } from './http.ts';
type Joined = Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>['start']>>;
function binding(h: Joined, name: string) {
  return bindKernel({
    client: h.client,
    grantId: h.grant.id,
    request: h.request('template'),
    name,
    description: 'Run a controlled test.',
    workspace: name,
    mode: name === 'read' ? 'read' : 'exclusive',
  });
}
function config(base: string, id: string, bindings: ReturnType<typeof binding>[]): HostConfig {
  return {
    id,
    identity: { spaceId: 'space', principalId: 'reader' },
    config: { definition: { ...definition, tools: bindings.map((b) => b.spec.name) }, limits, price },
    gateway: gateway(chat({ model: 'fixture', local: true, base }), {
      binding: 'synthetic',
      allow: (req) => req.messages.every((m) => !m.content.includes('private sentinel')),
    }),
    bindings,
  };
}
async function operation(h: Joined, id: string | undefined) {
  if (!id) throw Error('No operation');
  return h.get(id);
}
test.skipIf(!real)(
  'A: local SSE, two real approved bindings, receipts and ordered feedback',
  async () => {
    const read = await fixture('read'),
      write = await fixture();
    const rt = createRuntime({ memory: true });
    const server = await serve((req, res) =>
      sse(res, req.messages.at(-1)?.role === 'tool' ? answer('verified') : calls('read', 'write')),
    );
    try {
      const a = await read.start(),
        b = await write.start();
      try {
        const agent = await rt.createAgent(
          config(server.base, 'main', [binding(a, 'read'), binding(b, 'write')]),
        );
        const s = agent.openSession();
        const id = s.submit('Synthetic verification');
        const pending = await s.inspect(id);
        expect(pending.state).toBe('waiting-approval');
        expect(pending.operations[1]?.state).toBe('planned');
        expect(readRunFacts(s, id).calls).toMatchObject([
          { index: 0, state: 'waiting' },
          { index: 1, state: 'planned' },
        ]);
        expect(write.written()).toBe(false);
        const first = await operation(a, pending.operations[0]?.operationId);
        await a.approve(first);
        await a.completed(first.id);
        const second = await operation(b, (await s.inspect(id)).operations[1]?.operationId);
        expect(second.phase).toBe('waiting');
        expect(write.written()).toBe(false);
        await b.approve(second);
        await b.completed(second.id);
        const done = await s.inspect(id);
        expect(done).toMatchObject({ state: 'completed', answer: 'verified' });
        expect(done.operations.map((o) => o.result?.status)).toEqual(['ok', 'ok']);
        expect(done.operations[1]?.result?.effect).toBe('applied');
        expect(write.written()).toBe(true);
        if (enabled) expect(readFileSync(write.report, 'utf8')).toBe('1');
        expect(read.written()).toBe(false);
        expect(server.seen).toHaveLength(2);
        const results = server.seen[1]?.messages.filter((m) => m.role === 'tool') ?? [];
        expect(results.map((m) => m.tool_call_id)).toEqual(['c0', 'c1']);
        for (const [i, f] of [read, write].entries()) {
          const proof = unwrap(f.journal.load()).at(-1)?.evidence;
          expect(proof?.stopped).toBe(true);
          expect(readRunFacts(s, id).calls[i]).toMatchObject({
            index: i,
            operationId: proof?.attempt.operationId,
            cleanup: 'clear',
            state: 'settled',
            digest: proof?.resultDigest,
          });
          const result = JSON.parse(results[i]?.content ?? '{}');
          expect(result.digest).toMatch(/^[a-f0-9]{64}$/);
          expect(result.digest).toBe(proof?.resultDigest);
          expect(Object.keys(result).sort()).toEqual(['callId', 'digest', 'effect', 'status']);
        }
      } finally {
        await rt.close();
        await a.close();
        await b.close();
      }
    } finally {
      server.close();
      read.clean();
      write.clean();
    }
  },
  60000,
);
test.skipIf(!real)(
  'B: separate workers, approval on write does not block read or leak authority',
  async () => {
    const a = await fixture(),
      b = await fixture('read');
    const rt = createRuntime({ memory: true });
    const server = await serve((req, res) =>
      sse(
        res,
        req.messages.at(-1)?.role === 'tool' ? answer() : calls(req.tools?.[0]?.function.name ?? 'none'),
      ),
    );
    try {
      const wa = await a.start(),
        rb = await b.start();
      try {
        const write = rt.createWorker(config(server.base, 'wa', [binding(wa, 'write')]), 'write');
        const read = rt.createWorker(config(server.base, 'rb', [binding(rb, 'read')]), 'read');
        const deadline = Date.now() + 50000;
        const job = (name: string) => ({
          ...assignment,
          deadline,
          assignmentId: name,
          workspaceBinding: name,
          allowedCapabilities: [name],
        });
        await Promise.all([write.assign(job('write')), read.assign(job('read'))]);
        expect((await write.inspect()).state).toBe('waiting-approval');
        expect((await read.inspect()).state).toBe('waiting-approval');
        const approvals = unwrap(
          await rb.api.listAudit(unwrap(rb.api.admin('audit', 'space')), 'space', 100),
        ).items;
        const op = await eventually(async () => {
          for (const item of approvals)
            if (item.objectId) {
              const v = await rb.client.get(item.objectId);
              if (v.ok && v.value.phase === 'waiting') return v.value;
            }
          return undefined;
        });
        await rb.approve(op);
        await rb.completed(op.id);
        expect((await read.inspect()).state).toBe('completed');
        expect(write.report().state).toBe('waiting-approval');
        await write.cancel();
        expect((await write.inspect()).state).toBe('cancelled');
        expect(a.written()).toBe(false);
        expect(unwrap(a.journal.load())).toHaveLength(0);
        expect(read.report().output).toBe('ok');
      } finally {
        await rt.close();
        await wa.close();
        await rb.close();
      }
    } finally {
      server.close();
      a.clean();
      b.clean();
    }
  },
  60000,
);
test('explicit integration refuses unsupported platforms', () => {
  if (!real && process.env['OMNI_REQUIRE_ISOLATION'] === '1')
    throw Error('No qualified Runtime isolation backend');
  expect(typeof bindKernel).toBe('function');
});
test.skipIf(!real)(
  'revoke during isolated work: stable key, one denied result and stop evidence',
  async () => {
    const f = await fixture('wait');
    const rt = createRuntime({ memory: true });
    const server = await serve((req, res) =>
      sse(res, req.messages.at(-1)?.role === 'tool' ? answer('stopped') : calls('read')),
    );
    try {
      const h = await f.start();
      try {
        const agent = await rt.createAgent(config(server.base, 'agent', [binding(h, 'read')]));
        const s = agent.openSession();
        const run = s.submit('Synthetic withdrawal');
        const first = await s.inspect(run);
        const op = await operation(h, first.operations[0]?.operationId);
        await h.approve(op);
        await eventually(
          async () => unwrap(f.journal.load()).at(-1)?.environment.state === 'running' || undefined,
        );
        unwrap(await h.api.revoke(h.admin, h.grant.id));
        const done = await h.completed(op.id);
        expect(done.receipt).toMatchObject({ reason: 'revoked', effect: 'none' });
        const settled = await s.inspect(run);
        expect(settled.operations).toEqual([
          expect.objectContaining({
            key: first.operations[0]?.key,
            operationId: op.id,
            result: expect.objectContaining({ status: 'denied', effect: 'none' }),
          }),
        ]);
        expect(unwrap(f.journal.load()).at(-1)?.evidence?.stopped).toBe(true);
        expect(f.written()).toBe(false);
      } finally {
        await rt.close();
        await h.close();
      }
    } finally {
      server.close();
      f.clean();
    }
  },
  30000,
);

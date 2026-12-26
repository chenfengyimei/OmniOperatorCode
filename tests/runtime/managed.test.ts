import { it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createManagedRuntime } from '@omnioperator/rt-composition/managed-v1';
import { goSession } from '@omnioperator/rt-providers/go-v1';
import { chat, go } from '@omnioperator/rt-providers';
import { bindObjective } from '@omnioperator/rt-gateway/turn-v1';
import { gateway } from '@omnioperator/rt-gateway';
import {
  request,
  owner,
  assignment,
  definition,
  price,
  limits,
  mock,
  answer,
  calls,
  settled,
  port,
  tool,
} from './fixtures.js';
it('managed workers retain required steps across assignment scoping and fail closed on prose', async () => {
  const host = createManagedRuntime({ memory: true });
  const respond = vi.fn(() => answer('all done'));
  const input = {
    id: 'a',
    identity: owner,
    config: {
      definition: { ...definition, tools: ['read'] },
      price,
      limits,
      requireToolUse: true,
      requiredTools: ['read'],
    },
    bindings: [
      { spec: tool, workspace: assignment.workspaceBinding, identity: 'test', mode: 'read' as const, port },
    ],
    gateway: gateway(mock(respond), { binding: 'v1', allow: () => true }),
  };
  try {
    const job = { ...assignment, deadline: Date.now() + 60000 };
    expect(() => host.openDormant(input, job)).toThrow('DENIED');
    const worker = host.openDormant(input, { ...job, allowedCapabilities: ['read'] });
    worker.activate();
    expect(await worker.idle()).toMatchObject({ state: 'failed', reason: 'NO_PROGRESS' });
    expect(respond).toHaveBeenCalledTimes(2);
    expect(worker.inspectOperations()).toEqual([]);
    await worker.release();
  } finally {
    await host.close();
  }
});
it('dormant adoption keeps the original key and does not start inference', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'managed-'));
  const respond = vi.fn(() => answer());
  const config = {
    id: 'a',
    identity: owner,
    config: { definition, price, limits },
    bindings: [],
    gateway: gateway(mock(respond), { binding: 'v1', allow: () => true }),
  };
  const a = { ...assignment, deadline: Date.now() + 60000 };
  let host = createManagedRuntime({ directory });
  try {
    const w = host.openDormant(config, a);
    expect(w.observe()).toBeUndefined();
    expect(respond).not.toHaveBeenCalled();
    w.activate();
    w.pause();
    expect((await w.idle())?.state).toBe('paused');
    w.notify('n', 'ref');
    w.checkpoint();
    await host.close();
    host = createManagedRuntime({ directory });
    expect(() => host.openDormant({ ...config, identity: { ...owner, principalId: 'b' } }, a)).toThrow();
    const h = host.openDormant(config, a);
    expect(h.observe()?.state).toBe('paused');
    expect(h.inspectOperations()).toEqual([]);
    const events: number[] = [];
    h.subscribe((e) => {
      events.push(e.seq);
    });
    await Promise.resolve();
    expect(events.length).toBeGreaterThan(0);
    expect(respond).not.toHaveBeenCalled();
    h.activate();
    h.resume();
    expect((await h.idle())?.state).toBe('completed');
    await h.release();
    expect(respond).toHaveBeenCalledTimes(1);
  } finally {
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
it('Go session headers are opaque, conversation scoped and absent on the generic transport', async () => {
  const headers: Headers[] = [];
  const modes: unknown[] = [];
  vi.stubGlobal('fetch', async (_: URL, init: RequestInit) => {
    headers.push(new Headers(init.headers));
    modes.push(JSON.parse(String(init.body)).thinking);
    return new Response('private error', { status: 403 });
  });
  const scope = { project: 'p', agent: 'a', session: 'private' },
    secret = () => 'test-only-credential';
  try {
    for (const source of [
      goSession(scope, secret),
      goSession(scope, secret),
      goSession({ ...scope, agent: 'other' }, secret),
      goSession({ ...scope, project: 'other' }, secret),
      chat({ ...go, credential: secret }),
    ]) {
      await expect(
        source
          .stream({ ...request, model: go.model }, new AbortController().signal)
          [Symbol.asyncIterator]()
          .next(),
      ).rejects.toThrow('DENIED');
    }
    const ids = headers.map((h) => h.get('x-opencode-session'));
    expect(ids[0]).toMatch(/^[a-f0-9]{64}$/);
    expect(ids[1]).toBe(ids[0]);
    expect(new Set(ids).size).toBe(4);
    expect(ids[4]).toBeNull();
    expect(modes.slice(0, 4)).toEqual(Array(4).fill({ type: 'disabled' }));
    expect(modes[4]).toBeUndefined();
    expect(headers[0]?.get('user-agent')).toMatch(/^OmniOperatorCode/);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('managed turns restore only their bound objective before window checks and model dispatch', async () => {
  const text = '开始🌱' + 'long '.repeat(3500) + '终点';
  const bound = bindObjective(text);
  const host = createManagedRuntime({ memory: true });
  const seen: string[] = [];
  const gate = bound.bind(
    gateway(
      mock((req) => {
        seen.push(req.messages.at(-1)?.content ?? '');
        return answer();
      }),
      { binding: 'turn', allow: () => true },
    ),
  );
  const config = {
    id: 'a',
    identity: owner,
    config: { definition, price, limits: { ...limits, window: 65536 } },
    bindings: [],
    gateway: gate,
  };
  const job = { ...assignment, objective: bound.reference, deadline: Date.now() + 60000 };
  try {
    expect(() =>
      host.openDormant(config, { ...job, objective: bindObjective(text + '!').reference }),
    ).toThrow('DENIED');
    expect(() => bound.bind(gate)).toThrow('CONFLICT');
    const narrow = host.openDormant(config, job);
    narrow.activate();
    expect(await narrow.idle()).toMatchObject({ state: 'failed' });
    expect(seen).toEqual([]);
    await narrow.release();
    const w = host.openDormant(config, { ...job, assignmentId: 'long', budget: config.config.limits });
    w.activate();
    expect(await w.idle()).toMatchObject({ state: 'completed' });
    expect(seen).toEqual([text]);
    expect(job.objective).toEqual(bound.reference);
    await w.release();
    const worker = host.openDormant(config, {
      ...job,
      assignmentId: 'json',
      budget: config.config.limits,
      outputContract: 'json',
    });
    worker.activate();
    await worker.idle();
    expect(JSON.parse(seen[1] ?? '{}')).toMatchObject({ objective: text, format: 'json' });
    await worker.release();
  } finally {
    await host.close();
  }
});

it('managed parallel reads fence an exclusive write until the original missing receipt is confirmed', async () => {
  const host = createManagedRuntime({ memory: true });
  const sequence: string[] = [];
  const plan = [calls('read', 'read', 'edit'), answer()];
  let lost = '';
  const names = ['read', 'edit'];
  const input = {
    id: 'worker',
    identity: owner,
    config: { definition: { ...definition, tools: names }, price, limits },
    gateway: gateway(
      mock(() => plan.shift() ?? answer()),
      { binding: 'managed', allow: () => true },
    ),
    bindings: names.map((name) => ({
      spec: { ...tool, name },
      workspace: assignment.workspaceBinding,
      identity: 'test',
      mode: name === 'read' ? ('read' as const) : ('exclusive' as const),
      port: {
        async submit(key: string, id: string) {
          sequence.push('send-' + id);
          if (id === 'c0') {
            lost = key;
            throw Error('fetch failed');
          }
          return settled(id);
        },
        async inspect(key: string, id: string) {
          sequence.push('lookup-' + id);
          expect(key).toBe(lost);
          return settled(id);
        },
      },
    })),
  };
  try {
    const worker = host.openDormant(input, {
      ...assignment,
      deadline: Date.now() + 60000,
      allowedCapabilities: names,
    });
    worker.activate();
    expect(await worker.idle()).toMatchObject({ state: 'completed' });
    expect(sequence).toEqual(['send-c0', 'send-c1', 'lookup-c0', 'send-c2']);
    await worker.release();
  } finally {
    await host.close();
  }
});

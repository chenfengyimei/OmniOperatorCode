import { it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createManagedRuntime } from '@omnioperator/rt-composition/managed-v1';
import { goSession } from '@omnioperator/rt-providers/go-v1';
import { chat, go } from '@omnioperator/rt-providers';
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

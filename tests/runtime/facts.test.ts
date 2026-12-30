import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { createRuntime } from '@omnioperator/rt-composition';
import { readRunFacts } from '@omnioperator/rt-composition/facts-v1';
import { createManagedRuntime } from '@omnioperator/rt-composition/managed-v1';
import { sqlite } from '@omnioperator/rt-persistence';
import { withCleanup, callFacts, verifyFacts } from '@omnioperator/rt-contracts/facts-v1';
import { assessBudget, breakdown } from '@omnioperator/rt-budget/plan-v1';
import { gateway } from '@omnioperator/rt-gateway';
import { chat } from '@omnioperator/rt-providers';
import { serve, sse } from './http.js';
import { context, requestSize } from '@omnioperator/rt-context';
import { fixture } from './runner.ts';
import {
  definition,
  limits,
  price,
  owner,
  calls,
  answer,
  settled,
  tool,
  port,
  mock,
  assignment,
  request,
} from './fixtures.ts';

const parameters = JSON.stringify({
  type: 'object',
  properties: { after: { type: 'string', maxLength: 2048 } },
  required: ['after'],
  additionalProperties: false,
});
function edit(text?: string) {
  const frames = calls('edit');
  frames[0] = {
    kind: 'call',
    name: 'edit',
    index: 0,
    id: 'same',
    arguments: JSON.stringify({ after: text }),
  };
  return frames;
}

test('one bound persistent run distinguishes rejected, corrected and settled calls after two reopens', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rt-facts-'));
  const text = '敏'.repeat(2049);
  const plan = [edit(text), edit('a'.repeat(2048)), answer('ok')];
  const respond = vi.fn(() => plan.shift() ?? answer());
  const submit = vi.fn(async (_key: string, id: string) => withCleanup(settled(id), 'clear'));
  const cfg = {
    id: 'a',
    identity: owner,
    config: {
      definition: { ...definition, tools: ['edit'] },
      limits,
      price,
      requireToolUse: true,
      requiredTools: ['edit'],
    },
    gateway: gateway(mock(respond), { binding: 'fixed', allow: () => true }),
    bindings: [
      {
        spec: { ...tool, name: 'edit', parameters },
        workspace: 'w',
        identity: 'input',
        mode: 'exclusive' as const,
        port: { ...port, submit },
      },
    ],
  };
  let rt = createRuntime({ directory });
  try {
    const client = (await rt.createAgent(cfg)).openSession('s');
    const id = client.submit('build');
    expect((await client.inspect(id)).state).toBe('completed');
    const facts = readRunFacts(client, id);
    expect(facts.storage).toBe('persistent');
    expect(facts.calls).toMatchObject([
      {
        name: 'edit',
        step: 1,
        index: 0,
        state: 'not-submitted',
        rejected: 'INVALID',
        rule: 'maxLength',
        length: 2049,
        limit: 2048,
      },
      {
        name: 'edit',
        step: 2,
        index: 0,
        state: 'settled',
        operationId: 'op',
        status: 'ok',
        cleanup: 'clear',
      },
    ]);
    expect(facts.calls[0]?.argumentBytes).toBe(Buffer.byteLength(JSON.stringify({ after: text })));
    expect(facts.calls[0]?.attemptId).toBe(facts.attempts[0]?.id);
    expect(facts.calls[1]?.attemptId).toBe(facts.attempts[1]?.id);
    expect(facts.usage.known).toMatchObject({ requests: 3, tokens: 36 });
    expect(facts.unlinked).toEqual([]);
    expect(JSON.stringify(facts)).not.toContain('a'.repeat(2048));
    expect(() => readRunFacts({ ...client }, id)).toThrow('DENIED');
    expect(() => readRunFacts(client, 'other')).toThrow('NOT_FOUND');
    await rt.close();
    expect(() => readRunFacts(client, id)).toThrow('CLOSED');
    expect(readFileSync(join(directory, 'runtime.sqlite')).includes(text)).toBe(false);
    for (let i = 0; i < 2; i++) {
      rt = createRuntime({ directory });
      const opened = (await rt.createAgent(cfg)).openSession('s');
      expect(readRunFacts(opened, id)).toEqual(facts);
      await rt.close();
    }
    // Preserve the original intent, checkpoint and charges, as an RT12 journal before ADR-242 would.
    const original = sqlite(directory);
    try {
      const d = original.read('s');
      const r = d?.runs[0];
      if (!d || !r) throw Error('missing journal');
      Reflect.deleteProperty(r, 'callFactsV1');
      const revision = d.session.revision++;
      d.session.generation++;
      original.commit(d, revision, []);
    } finally {
      original.close();
    }
    for (let i = 0; i < 2; i++) {
      rt = createRuntime({ directory });
      const opened = (await rt.createAgent(cfg)).openSession('s');
      expect(readRunFacts(opened, id)).toMatchObject({
        calls: [],
        unlinked: [{ key: facts.calls[1]?.key, operationId: 'op', status: 'ok' }],
        usage: facts.usage,
      });
      await rt.close();
    }
    expect(respond).toHaveBeenCalledTimes(3);
    expect(submit).toHaveBeenCalledTimes(1);
  } finally {
    await rt.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('admission errors retain sanitized reasons and older receipts are never paired by tool name', async () => {
  const f = fixture(
    mock(() => edit()),
    port,
    {},
    false,
    ['edit'],
    [],
    { edit: parameters },
  );
  try {
    const id = f.runner.submit('build');
    await f.runner.idle();
    const r = f.run(id);
    expect(callFacts(r)).toMatchObject([{ rule: 'required', rejected: 'INVALID' }]);
    expect(r.intents).toHaveLength(0);
    const first = callFacts(r)?.[0];
    if (!first) throw Error();
    first.attemptId = 'different';
    expect(() => verifyFacts(r)).toThrow('CORRUPT');
    Reflect.deleteProperty(r, 'callFactsV1');
    verifyFacts(r);
    expect(callFacts(r)).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('a managed worker exposes missing usage separately and a read cannot trigger another request', async () => {
  const rt = createManagedRuntime({ memory: true });
  const respond = vi.fn(() => answer().filter((x) => x.kind !== 'usage'));
  try {
    const worker = rt.openDormant(
      {
        id: 'agent',
        identity: owner,
        config: { definition, limits, price },
        bindings: [],
        gateway: gateway(mock(respond), { binding: 'safe', allow: () => true }),
      },
      { ...assignment, deadline: Date.now() + 30000 },
    );
    worker.activate();
    await worker.idle();
    const view = readRunFacts(worker, worker.run);
    expect(view.storage).toBe('memory');
    expect(view.usage.known.tokens).toBe(0);
    expect(view.usage.unknown.tokens).toBeGreaterThan(0);
    expect(view.usage.total.tokens).toBe(view.usage.unknown.tokens);
    expect(() => readRunFacts(worker, 'another')).toThrow('DENIED');
    expect(respond).toHaveBeenCalledTimes(1);
    await worker.release();
    expect(() => readRunFacts(worker, worker.run)).toThrow('CLOSED');
  } finally {
    await rt.close();
  }
});

test('required tools and mandatory context fail before a sent attempt, reservation or model call', async () => {
  for (const [settings, code] of [
    [{ tools: 1 }, 'BUDGET'],
    [{ batch: 1, parallel: 1, steps: 2 }, 'BUDGET'],
    [{ window: 16384, output: 2048 }, 'CONTEXT'],
  ] as const) {
    const respond = vi.fn(() => answer());
    const f = fixture(mock(respond), port, settings, true, ['read', 'edit'], ['read', 'edit']);
    try {
      const id = f.runner.submit('字'.repeat(5000));
      await f.runner.idle();
      expect(f.run(id).view.reason).toBe(code);
      expect(f.run(id).charges).toEqual([]);
      expect(f.run(id).attempts).toEqual([]);
      expect(respond).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  }
  const long = { ...request, model: 'm'.repeat(128) };
  expect(requestSize(long)).toBeGreaterThanOrEqual(Buffer.byteLength(JSON.stringify(long)));
  await expect(
    context({
      system: 'policy',
      step: 1,
      model: 'fixture',
      runId: 'r',
      tools: [],
      available: 8192,
      history: [
        {
          runId: 'other',
          message: { role: 'assistant', content: '', calls: [{ name: 'read', id: 'c', arguments: '{}' }] },
        },
        { runId: 'old', message: { role: 'tool', content: '{}', callId: 'c' } },
      ],
    }),
  ).rejects.toThrow('CORRUPT');
});

test('a four-file plan signals tool shortage, accounts for a final response and bounds optional requests', () => {
  const have = {
    tools: 8,
    steps: 10,
    requests: 12,
    tokens: 262144,
    costMicros: 1000000,
    remainingMs: 120000,
  };
  const need = {
    tools: 9,
    decisions: 10,
    extraRequests: 2,
    optionalRequests: 1,
    tokens: 65536,
    costMicros: 500,
    durationMs: 30000,
  };
  expect(assessBudget(have, need)).toMatchObject({ fits: false, gaps: ['tools'], optional: 0 });
  expect(assessBudget({ ...have, tools: 9 }, need)).toMatchObject({
    fits: true,
    optional: 0,
    need: { requests: 12 },
  });
  expect(assessBudget({ ...have, tools: 9, requests: 13 }, need)).toMatchObject({ fits: true, optional: 1 });
  const charges = [
    { id: 'a', tokens: 50, costMicros: 2, status: 'known' as const },
    { id: 'b', tokens: 100, costMicros: 3, status: 'unknown' as const },
  ];
  expect(breakdown(charges)).toMatchObject({
    known: { tokens: 50 },
    unknown: { tokens: 100 },
    total: { tokens: 150, requests: 2 },
  });
  expect(() => breakdown([...charges, ...charges])).toThrow('CONFLICT');
});

test('loopback SSE rejects the whole long call, meters its correction and reopens without replay', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rt-wire-'));
  const oversized = '敏'.repeat(17000);
  const plan = [edit(oversized), edit('replacement'), answer('checked')];
  const server = await serve((_, res) => sse(res, plan.shift() ?? answer()));
  const submit = vi.fn(async (_key: string, id: string) => settled(id));
  const cfg = {
    id: 'worker',
    identity: owner,
    config: {
      definition: { ...definition, tools: ['edit'] },
      limits,
      price,
      requireToolUse: true,
      requiredTools: ['edit'],
    },
    gateway: gateway(chat({ model: 'fixture', base: server.base, local: true }), {
      binding: 'local',
      allow: () => true,
    }),
    bindings: [
      {
        spec: { ...tool, name: 'edit', parameters },
        workspace: 'w',
        identity: 'candidate',
        mode: 'exclusive' as const,
        port: { ...port, submit },
      },
    ],
  };
  let rt = createRuntime({ directory });
  try {
    const client = (await rt.createAgent(cfg)).openSession('long');
    const id = client.submit('edit');
    const result = await client.inspect(id);
    const facts = readRunFacts(client, id);
    const diagnostic = {
      reason: result.reason,
      step: result.step,
      requests: server.seen.length,
      attempts: facts.attempts.map((a) => a.state),
      calls: facts.calls.map((c) => c.state),
      submissions: submit.mock.calls.length,
    };
    expect(result, JSON.stringify(diagnostic)).toMatchObject({ state: 'completed', answer: 'checked' });
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'same', { after: 'replacement' });
    expect(server.seen[1]?.messages.at(-1)?.content).toContain('16384');
    expect(JSON.stringify(server.seen)).not.toContain(oversized);
    expect(facts.usage.known).toMatchObject({ requests: 3, tokens: 36 });
    expect(facts.calls).toMatchObject([
      { state: 'not-submitted', rejected: 'LIMIT', rule: 'maxLength' },
      { state: 'settled', status: 'ok' },
    ]);
    await rt.close();
    expect(readFileSync(join(directory, 'runtime.sqlite')).includes('敏'.repeat(100))).toBe(false);
    rt = createRuntime({ directory });
    const reopened = (await rt.createAgent(cfg)).openSession('long');
    expect(await reopened.inspect(id)).toMatchObject({ state: 'completed', answer: 'checked' });
    expect(readRunFacts(reopened, id)).toEqual(facts);
    expect(server.seen).toHaveLength(3);
    expect(submit).toHaveBeenCalledTimes(1);
  } finally {
    await rt.close();
    server.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

import { callFacts } from '@omnioperator/rt-contracts/facts-v1';
import { defaults } from '@omnioperator/rt-budget';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sqlite } from '@omnioperator/rt-persistence';
import { clearSession, enqueue, fresh, get, move } from '@omnioperator/rt-session';
import { test, expect, vi } from 'vitest';
import { RuntimeFault, type Frame, type ModelRequest } from '@omnioperator/rt-contracts';
import { mock, answer, calls, port, settled, session, definition, price, limits } from './fixtures.ts';
import { clock, fixture } from './runner.ts';

const editParameters = {
  edit: JSON.stringify({
    type: 'object',
    properties: { after: { type: 'string', maxLength: 2048 } },
    required: ['after'],
    additionalProperties: false,
  }),
};

test('a long product turn is delivered intact without widening RT03', async () => {
  const text = 'implement an accessible settings page. '.repeat(550);
  const seen: ModelRequest[] = [];
  const f = fixture(
    mock((request) => {
      seen.push(request);
      return answer('已完成');
    }),
    port,
    { window: 65536, output: 512, costMicros: 10_000_000 },
  );
  try {
    const id = f.runner.submit(text);
    await f.runner.idle();
    expect(f.run(id).view).toMatchObject({ state: 'completed', answer: '已完成' });
    expect(seen[0]?.messages.some((message) => message.role === 'user' && message.content === text)).toBe(
      true,
    );
    expect(f.book.read().history.find((item) => item.runId === id)?.message.content).toBe(text);
    expect(f.book.read().inputs.find((item) => item.runId === id)?.text.length).toBeLessThanOrEqual(16384);
  } finally {
    await f.close();
  }
});

test('long input idempotency compares the retained suffix, not only the RT03 prefix', async () => {
  const f = fixture(
    mock(() => answer('done')),
    port,
    { window: 65536, output: 512, costMicros: 10_000_000 },
  );
  const first = 'a'.repeat(16384) + 'first suffix';
  const different = 'a'.repeat(16384) + 'different suffix';
  try {
    const id = f.runner.submit(first, 'long-key');
    expect(f.runner.submit(first, 'long-key')).toBe(id);
    expect(() => f.runner.submit(different, 'long-key')).toThrow('CONFLICT');
    await f.runner.idle();
    expect(f.runner.submit(first, 'long-key')).toBe(id);
    expect(() => f.runner.submit(different, 'long-key')).toThrow('CONFLICT');
  } finally {
    await f.close();
  }
});
function replacement(after: string) {
  const frames = calls('edit');
  frames[0] = { kind: 'call', id: 'edit', name: 'edit', index: 0, arguments: JSON.stringify({ after }) };
  return frames;
}

test('a new turn can omit an older exchange to fit its token reservation', async () => {
  const seen: ModelRequest[] = [];
  const f = fixture(
    mock((req) => {
      seen.push(req);
      if (seen.length === 1) return answer('a'.repeat(320));
      return seen.length === 2 ? calls('read') : answer('done');
    }),
    port,
    { tokens: 1700 },
  );
  try {
    const prior = f.runner.submit('previous '.repeat(74));
    await f.runner.idle();
    expect(f.run(prior).view.state).toBe('completed');
    const id = f.runner.submit('current instruction');
    await f.runner.idle();
    expect(f.run(id).view).toMatchObject({ state: 'completed', answer: 'done' });
    expect(seen).toHaveLength(3);
    expect(seen[1]?.messages[0]?.content).toContain('incomplete');
    expect(seen[2]?.messages.slice(1).map((m) => m.role)).toEqual(['user', 'assistant', 'tool']);
    expect(seen[2]?.messages[1]?.content).toBe('current instruction');
    expect(f.book.read().history[0]?.message.content).toBe('previous '.repeat(74));
  } finally {
    await f.close();
  }
});

test('a metered long edit leaves space for the final reply without resending the tool', async () => {
  const seen: ModelRequest[] = [];
  const long = 'a'.repeat(1500);
  const frames = replacement(long);
  frames[2] = { kind: 'usage', usage: { input: 300, output: 390, cached: 0, reasoning: 0 } };
  let submitted = 0;
  const f = fixture(
    mock((req) => {
      seen.push(req);
      return seen.length === 1 ? frames : answer('done');
    }),
    {
      ...port,
      async submit(_, id, args) {
        submitted++;
        expect(args).toEqual({ after: long });
        return settled(id);
      },
    },
    { tokens: 2200 },
    true,
    ['edit'],
    ['edit'],
    editParameters,
  );
  try {
    const id = f.runner.submit('edit');
    await f.runner.idle();
    expect(f.run(id).view).toMatchObject({ state: 'completed', answer: 'done' });
    expect(submitted).toBe(1);
    expect(seen[1]?.messages.at(-2)?.calls?.[0]?.arguments).toContain('argumentsDigest');
    expect(seen[1]?.messages.at(-1)?.content).toContain('"status":"ok"');
    expect(f.run(id).intents[0]?.call.arguments).toContain(long);
    expect(f.run(id).charges.map((c) => c.tokens)).toEqual([690, 12]);
  } finally {
    await f.close();
  }
});

test('an unfunded mandatory request still stops before provider or tool admission', async () => {
  let sent = 0;
  const f = fixture(
    mock(() => {
      sent++;
      return answer();
    }),
    port,
    { tokens: 550 },
  );
  try {
    const id = f.runner.submit('preserve this instruction');
    await f.runner.idle();
    expect(f.run(id).view).toMatchObject({ state: 'failed', reason: 'BUDGET' });
    expect(f.run(id).charges).toEqual([]);
    expect(sent).toBe(0);
  } finally {
    await f.close();
  }
});

test('a Worker continues the same durable run after a segment step window is exhausted', async () => {
  let callsMade = 0;
  const f = fixture(
    mock(() => (callsMade++ === 0 ? calls('read') : answer('continued'))),
    port,
    { steps: 1 },
    false,
    ['read'],
    undefined,
    {},
    true,
  );
  try {
    const id = f.runner.submit('keep working');
    await f.runner.idle();
    expect(f.run(id).view).toMatchObject({ state: 'completed', answer: 'continued', step: 2 });
    expect(f.run(id).limits.steps).toBe(1);
    expect(f.run(id).charges).toHaveLength(2);
    expect(callsMade).toBe(2);
  } finally {
    await f.close();
  }
});

test('an oversized required edit is corrected before admission and only the valid edit is submitted', async () => {
  const attempts: ModelRequest[] = [];
  const submitted: unknown[] = [];
  const plan = [calls('read'), replacement('x'.repeat(2049)), replacement('short'), calls('test'), answer()];
  const f = fixture(
    mock((request) => {
      attempts.push(request);
      return plan.shift() ?? answer();
    }),
    {
      ...port,
      async submit(_, id, args) {
        submitted.push(args);
        return settled(id);
      },
    },
    {},
    true,
    ['read', 'edit', 'test'],
    ['edit', 'test'],
    editParameters,
  );
  try {
    const id = f.runner.submit('build an HTML page');
    await f.runner.idle();
    const run = f.run(id);
    expect(run.view.state).toBe('completed');
    expect(run.intents.map((i) => i.call.name)).toEqual(['read', 'edit', 'test']);
    expect(submitted).toEqual([{}, { after: 'short' }, {}]);
    expect(run.charges.map((c) => c.status)).toEqual(Array(5).fill('known'));
    expect(attempts[2]?.messages.at(-1)?.content).toContain('maxLength');
    expect(JSON.stringify(attempts[2]?.messages)).not.toContain('x'.repeat(2049));
  } finally {
    await f.close();
  }
});

test.each(['field', 'large', 'legacy', 'unmetered', 'batch', 'denied', 'duplicate', 'repeated'] as const)(
  'managed optional tool corrections require a single metered proposal before submission (%s)',
  async (scenario) => {
    const argumentsText = JSON.stringify({ cwd: 'private-value'.repeat(scenario === 'large' ? 1400 : 1) });
    const bad = calls('bash');
    const first = { kind: 'call' as const, id: 'probe', name: 'bash', index: 0, arguments: argumentsText };
    bad[0] = first;
    if (scenario === 'large') {
      bad[0] = { ...first, arguments: argumentsText.slice(0, 10000) };
      bad.splice(1, 0, { kind: 'call', index: 0, arguments: argumentsText.slice(10000) });
    }
    if (scenario === 'unmetered') bad.splice(-2, 1);
    if (scenario === 'batch')
      bad.splice(1, 0, { kind: 'call', id: 'second', name: 'test', index: 1, arguments: '{}' });
    if (scenario === 'denied') bad[0] = { ...first, name: 'other' };
    if (scenario === 'duplicate') bad[0] = { ...first, arguments: '{"cwd":".","cwd":"."}' };
    const good = calls('bash');
    good[0] = { ...first, arguments: '{"cwd":"."}' };
    const plan = [bad, good, calls('edit'), calls('test'), answer('verified')];
    const seen: ModelRequest[] = [];
    const submitted: unknown[] = [];
    const f = fixture(
      mock((request) => {
        seen.push(request);
        return scenario === 'repeated' ? bad : (plan.shift() ?? answer());
      }),
      {
        ...port,
        async submit(_, id, args) {
          submitted.push(args);
          return settled(id);
        },
      },
      {},
      'final',
      ['bash', 'edit', 'test'],
      ['edit', 'test'],
      {
        bash: JSON.stringify({
          type: 'object',
          properties: { cwd: { type: 'string', maxLength: 8 } },
          required: ['cwd'],
          additionalProperties: false,
        }),
      },
      scenario !== 'legacy',
    );
    try {
      const id = f.runner.submit('inspect, edit and check');
      await f.runner.idle();
      const run = f.run(id);
      if (scenario === 'field' || scenario === 'large') {
        expect(run.view).toMatchObject({ state: 'completed', answer: 'verified' });
        expect(run.intents.map((t) => t.call.name)).toEqual(['bash', 'edit', 'test']);
        expect(submitted).toEqual([{ cwd: '.' }, {}, {}]);
        expect(run.charges.map((c) => c.status)).toEqual(Array(5).fill('known'));
        expect(callFacts(run)?.[0]).toMatchObject({
          name: 'bash',
          rejected: scenario === 'large' ? 'LIMIT' : 'INVALID',
          rule: 'maxLength',
        });
        expect(seen[1]?.messages.at(-1)?.content).toContain(scenario === 'large' ? '16384' : 'maxLength 8');
        expect(JSON.stringify(seen)).not.toContain('private-value');
      } else {
        expect(run.view.state).toBe('failed');
        expect(run.intents).toEqual([]);
        expect(submitted).toEqual([]);
        expect(seen).toHaveLength(scenario === 'repeated' ? 3 : 1);
        expect(run.view.reason).toBe(
          scenario === 'repeated' ? 'NO_PROGRESS' : scenario === 'denied' ? 'DENIED' : 'INVALID',
        );
      }
    } finally {
      await f.close();
    }
  },
);

test.each(['progress', 'legacy', 'denied', 'read', 'baseline', 'mixed'] as const)(
  'corrections on a rolling Worker follow confirmed primary progress (%s)',
  async (scenario) => {
    const invalid = () => replacement('x'.repeat(2049));
    const frames = replacement('x'.repeat(17000));
    const raw = JSON.stringify({ after: 'x'.repeat(17000) });
    frames.splice(
      0,
      1,
      { kind: 'call', name: 'edit', id: 'large', index: 0, arguments: raw.slice(0, 11000) },
      { kind: 'call', index: 0, arguments: raw.slice(11000) },
    );
    const edits = ['first', 'second', 'third', 'fourth'];
    const progress = scenario === 'progress';
    const plan =
      progress || scenario === 'legacy'
        ? [
            ...edits.flatMap((value, i) => [calls('read'), i === 2 ? frames : invalid(), replacement(value)]),
            calls('test'),
            answer('verified'),
          ]
        : [
            invalid(),
            invalid(),
            scenario === 'mixed'
              ? calls('edit', 'read')
              : calls(scenario === 'read' ? 'read' : scenario === 'baseline' ? 'test' : 'edit'),
            invalid(),
            replacement('never'),
          ];
    const submitted: unknown[] = [];
    const f = fixture(
      mock(() => plan.shift() ?? answer()),
      {
        ...port,
        async submit(_, id, args) {
          submitted.push(args);
          return scenario === 'denied' || (scenario === 'mixed' && id === 'c1')
            ? { state: 'settled', result: { callId: id, status: 'denied', effect: 'none', code: 'DENIED' } }
            : settled(id);
        },
      },
      scenario === 'legacy' ? {} : { steps: 2, tools: 2 },
      true,
      ['read', 'edit', 'test'],
      ['edit', 'test'],
      progress || scenario === 'legacy'
        ? editParameters
        : { edit: JSON.stringify({ type: 'object', properties: {}, additionalProperties: false }) },
      scenario !== 'legacy',
    );
    try {
      const id = f.runner.submit('complete all four changes');
      await f.runner.idle();
      const run = f.run(id);
      if (progress) {
        expect(run.view).toMatchObject({ state: 'completed', answer: 'verified', step: 14 });
        expect(submitted).toEqual([...edits.flatMap((after) => [{}, { after }]), {}]);
        expect(run.repeats).toBe(0);
        expect(callFacts(run)?.flatMap((f) => (f.rejected ? [f.rejected] : []))).toEqual([
          'INVALID',
          'INVALID',
          'LIMIT',
          'INVALID',
        ]);
        expect(run.charges.map((c) => c.status)).toEqual(Array(14).fill('known'));
      } else {
        expect(run.view).toMatchObject({ state: 'failed', reason: 'NO_PROGRESS' });
        expect(run.repeats).toBe(2);
        expect(submitted).toHaveLength(scenario === 'legacy' ? 5 : scenario === 'mixed' ? 2 : 1);
      }
      expect(JSON.stringify(f.book.read())).not.toContain('x'.repeat(100));
    } finally {
      await f.close();
    }
  },
);

test('an unmetered earlier read prevents an edit correction even when the edit usage is known', async () => {
  const read = calls('read').filter((frame) => frame.kind !== 'usage');
  const plan = [read, replacement('x'.repeat(2049)), replacement('short')];
  const f = fixture(
    mock(() => plan.shift() ?? answer()),
    port,
    {},
    true,
    ['read', 'edit'],
    ['edit'],
    editParameters,
  );
  try {
    const id = f.runner.submit('build');
    await f.runner.idle();
    const run = f.run(id);
    expect(run.view.reason).toBe('INVALID');
    expect(run.intents.map((i) => i.call.name)).toEqual(['read']);
    expect(run.charges.map((c) => c.status)).toEqual(['unknown', 'known']);
  } finally {
    await f.close();
  }
});

test.each(['invalid', 'unknown usage', 'ordinary', 'batch', 'unauthorized'] as const)(
  'invalid calls never reach a tool and correction stays bounded: %s',
  async (scenario) => {
    const frames = replacement('x'.repeat(2049));
    if (scenario === 'unknown usage') frames.splice(2, 1);
    if (scenario === 'batch')
      frames.splice(1, 0, { kind: 'call', id: 'two', name: 'edit', index: 1, arguments: '{}' });
    if (scenario === 'unauthorized')
      frames[0] = { kind: 'call', id: 'other', name: 'other', index: 0, arguments: '{}' };
    const f = fixture(
      mock(() => frames),
      port,
      {},
      scenario !== 'ordinary',
      ['edit'],
      ['edit'],
      editParameters,
    );
    try {
      const id = f.runner.submit('build');
      await f.runner.idle();
      const run = f.run(id);
      expect(run.intents).toHaveLength(0);
      expect(run.attempts).toHaveLength(scenario === 'invalid' ? 2 : 1);
      expect(run.view.reason).toBe(
        scenario === 'invalid' ? 'NO_PROGRESS' : scenario === 'unauthorized' ? 'DENIED' : 'INVALID',
      );
      if (scenario === 'unknown usage') expect(run.charges[0]?.status).toBe('unknown');
    } finally {
      await f.close();
    }
  },
);

test.each(['repair', 'stalled', 'unknown', 'legacy'] as const)(
  'a host requiring a final tool checks the last receipt after further exploration (%s)',
  async (mode) => {
    const early = answer('premature');
    if (mode === 'unknown') early.splice(-2, 1);
    const plan = [calls('edit'), calls('test'), calls('read'), early];
    if (mode === 'repair') plan.push(calls('edit'), calls('test'), answer('verified'));
    const seen: ModelRequest[] = [];
    const f = fixture(
      mock((req) => {
        seen.push(req);
        return plan.shift() ?? answer('premature');
      }),
      port,
      { batch: 1, parallel: 1 },
      mode === 'legacy' ? true : 'final',
      ['read', 'edit', 'test'],
      ['edit', 'test'],
      {},
      true,
    );
    try {
      const id = f.runner.submit('fix and verify');
      await f.runner.idle();
      const run = f.run(id);
      expect(run.intents.map((t) => t.call.name)).toEqual([
        'edit',
        'test',
        'read',
        ...(mode === 'repair' ? ['edit', 'test'] : []),
      ]);
      expect(run.charges).toHaveLength(seen.length);
      if (mode === 'legacy') {
        expect(run.view).toMatchObject({ state: 'completed', answer: 'premature' });
        expect(seen).toHaveLength(4);
      } else if (mode === 'repair') {
        expect(seen[4]?.messages.at(-1)?.content).toContain('"test" as the final step');
        expect(run.view).toMatchObject({ state: 'completed', answer: 'verified' });
      } else {
        expect(run.view).toMatchObject({ state: 'failed', reason: 'NO_PROGRESS' });
        expect(run.view.answer).toBeUndefined();
        expect(seen).toHaveLength(mode === 'unknown' ? 4 : 6);
      }
    } finally {
      await f.close();
    }
  },
);

test.each(['corrected', 'repeated', 'unknown usage', 'unmanaged'] as const)(
  'single-step Worker rejects a mixed batch before any tool and replans only from metered evidence (%s)',
  async (scenario) => {
    const batch = () => calls('read', 'read', 'test');
    const first = batch();
    if (scenario === 'unknown usage') first.splice(-2, 1);
    const seen: ModelRequest[] = [];
    const plan = [
      first,
      ...(scenario === 'repeated' ? [batch(), batch()] : []),
      calls('read'),
      calls('edit'),
      calls('test'),
      answer('done'),
    ];
    const submitted = vi.fn(port.submit);
    const f = fixture(
      mock((req) => {
        seen.push(req);
        return plan.shift() ?? answer();
      }),
      { ...port, submit: submitted },
      { batch: 1, parallel: 1 },
      true,
      ['read', 'edit', 'test'],
      ['edit', 'test'],
      {},
      scenario !== 'unmanaged',
    );
    try {
      const id = f.runner.submit('repair');
      await f.runner.idle();
      const run = f.run(id);
      const facts = callFacts(run);
      expect(facts?.slice(0, 3).map((f) => [f.name, f.rejected, f.key])).toEqual([
        ['read', 'BUDGET', undefined],
        ['read', 'BUDGET', undefined],
        ['test', 'BUDGET', undefined],
      ]);
      if (scenario === 'corrected') {
        expect(run.view.state).toBe('completed');
        expect(seen[1]?.messages.at(-1)?.content).toContain('No tools ran');
        expect(run.intents.map((t) => t.call.name)).toEqual(['read', 'edit', 'test']);
        expect(submitted).toHaveBeenCalledTimes(3);
        expect(run.charges.map((c) => c.status)).toEqual(Array(5).fill('known'));
      } else {
        expect(run.view.reason).toBe(scenario === 'repeated' ? 'NO_PROGRESS' : 'BUDGET');
        expect(seen).toHaveLength(scenario === 'repeated' ? 3 : 1);
        expect(run.intents).toEqual([]);
        expect(submitted).not.toHaveBeenCalled();
      }
    } finally {
      await f.close();
    }
  },
);

test('serialized turns, tool feedback in order, duplicate submit, safe pause and steer', async () => {
  const requests: ModelRequest[] = [];
  const f = fixture(
    mock((req) => {
      requests.push(req);
      return requests.length === 1 ? calls('read', 'read') : answer();
    }),
  );
  const r = f.runner;
  try {
    const first = r.submit('first', 'one');
    expect(r.submit('first', 'one')).toBe(first);
    const second = r.submit('second');
    r.control(first, 'pause');
    await r.idle();
    expect(f.run(first).view.state).toBe('paused');
    expect(f.run(second).view.state).toBe('queued');
    r.submit('steered', 'key', first);
    r.control(first, 'resume');
    await r.idle();
    expect(f.run(first).view.answer).toBe('ok');
    expect(f.run(second).view.state).toBe('completed');
    expect(requests[1]?.messages.map((m) => m.role)).toEqual([
      'system',
      'user',
      'user',
      'assistant',
      'tool',
      'tool',
    ]);
    expect(requests[1]?.messages.slice(-2).map((m) => m.callId)).toEqual(['c0', 'c1']);
    expect(requests).toHaveLength(3);
  } finally {
    await f.close();
  }
});
test('cancel interrupt, no send from partial output', async () => {
  const started = Promise.withResolvers<void>();
  let sent = 0;
  const f = fixture(
    mock(async (_, signal) => {
      started.resolve();
      return new Promise<Frame[]>((resolve) =>
        signal.addEventListener('abort', () => resolve(calls('read'))),
      );
    }),
    {
      ...port,
      async submit(_, id) {
        sent++;
        return settled(id);
      },
    },
  );
  try {
    const id = f.runner.submit('do');
    await started.promise;
    f.runner.control(id, 'cancel');
    await f.runner.idle();
    expect(f.run(id).view.state).toBe('cancelled');
    expect(f.run(id).charges[0]?.status).toBe('unknown');
    expect(sent).toBe(0);
  } finally {
    await f.close();
  }
});
test('waiting approval releases loop, cancellation checks the existing operation', async () => {
  let cancelled = false;
  const f = fixture(
    mock(() => calls('read')),
    {
      async submit() {
        return { state: 'waiting', operationId: 'op' };
      },
      async inspect(_, id, cancel) {
        cancelled = cancel;
        return settled(id);
      },
    },
  );
  try {
    const id = f.runner.submit('do');
    await f.runner.idle();
    expect(f.run(id).view.state).toBe('waiting-approval');
    f.runner.control(id, 'cancel');
    await f.runner.idle();
    expect(cancelled).toBe(true);
    expect(f.run(id).view.state).toBe('cancelled');
  } finally {
    await f.close();
  }
});

test('a slow decision and tool receipt share one step and submit exactly once', async () => {
  vi.useFakeTimers();
  const time = vi.spyOn(clock, 'now').mockImplementation(() => Date.now());
  const submitted: string[] = [];
  let turns = 0;
  const f = fixture(
    mock(async () => {
      if (++turns > 1) return answer('done');
      await new Promise((resolve) => setTimeout(resolve, 4 * 60_000));
      return calls('read');
    }),
    {
      ...port,
      async submit(key, id) {
        submitted.push(key);
        await new Promise((resolve) => setTimeout(resolve, 55 * 60_000));
        return settled(id);
      },
    },
    defaults,
  );
  try {
    const id = f.runner.submit('slow');
    await vi.advanceTimersByTimeAsync(59 * 60_000);
    await f.runner.idle();
    expect(f.run(id).view).toMatchObject({ state: 'completed', answer: 'done' });
    expect(submitted).toHaveLength(1);
    expect(turns).toBe(2);
    expect(f.run(id).charges.map((item) => item.status)).toEqual(['known', 'known']);
  } finally {
    time.mockRestore();
    vi.useRealTimers();
    await f.close();
  }
});

test('an expired tool still waiting after cancellation stops polling until the original receipt arrives', async () => {
  vi.useFakeTimers();
  const time = vi.spyOn(clock, 'now').mockImplementation(() => Date.now());
  const attempts: string[] = [];
  const checks: { key: string; cancel: boolean }[] = [];
  let confirmed = false;
  const f = fixture(
    mock(() => calls('read')),
    {
      async submit(key) {
        attempts.push(key);
        return { state: 'waiting', operationId: 'op' };
      },
      async inspect(key, id, cancel) {
        checks.push({ key, cancel });
        return confirmed ? settled(id) : { state: 'waiting', operationId: 'op' };
      },
    },
    { stepMs: 100, requestMs: 100 },
  );
  try {
    const id = f.runner.submit('waiting');
    await f.runner.idle();
    expect(f.run(id).view.state).toBe('waiting-approval');
    await vi.advanceTimersByTimeAsync(125);
    await f.runner.idle();
    expect(f.run(id).view).toMatchObject({ state: 'waiting-review', reason: 'TIMEOUT' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(checks).toEqual([{ key: attempts[0], cancel: true }]);
    expect(f.run(id).pending).toBeDefined();
    expect(f.book.read().audit).toContainEqual(expect.objectContaining({ kind: 'tool', code: 'TIMEOUT' }));
    confirmed = true;
    f.runner.wake();
    await f.runner.idle();
    expect(f.run(id).view).toMatchObject({ state: 'failed', reason: 'TIMEOUT' });
    expect(f.run(id).pending).toBeUndefined();
    expect(attempts).toHaveLength(1);
    expect(checks).toHaveLength(2);
    expect(checks[1]?.key).toBe(attempts[0]);
  } finally {
    time.mockRestore();
    vi.useRealTimers();
    await f.close();
  }
});

test('ambiguous tool failures stay in review and retain a closed diagnostic code', async () => {
  const f = fixture(
    mock(() => calls('read')),
    {
      async submit() {
        throw new RuntimeFault('TIMEOUT');
      },
      async inspect() {
        return { state: 'review' as const };
      },
    },
  );
  try {
    const id = f.runner.submit('read');
    await f.runner.idle();
    expect(f.run(id).view.state).toBe('waiting-review');
    expect(f.run(id).view.reason).toBe('TIMEOUT');
    expect(f.book.read().audit).toContainEqual(expect.objectContaining({ kind: 'tool', code: 'TIMEOUT' }));
  } finally {
    await f.close();
  }
});
test.each(['NO_PROGRESS', 'BUDGET', 'INTERRUPTED', 'RATE_LIMIT', 'TIMEOUT'])(
  'bounded stop %s',
  async (reason) => {
    let tries = 0;
    const f = fixture(
      mock(() => {
        tries++;
        if (reason === 'TIMEOUT') return new Promise<Frame[]>(() => {});
        if (reason === 'RATE_LIMIT') throw new RuntimeFault('RATE_LIMIT');
        return reason === 'INTERRUPTED' ? calls('read').slice(0, -1) : calls('read');
      }),
      port,
      { steps: reason === 'BUDGET' ? 1 : 4, retries: 1, requestMs: reason === 'TIMEOUT' ? 20 : 10000 },
    );
    try {
      const id = f.runner.submit('go');
      await f.runner.idle();
      expect(f.run(id).view).toMatchObject({ state: 'failed', reason });
      expect(tries).toBe(['NO_PROGRESS', 'RATE_LIMIT'].includes(reason) ? 2 : 1);
    } finally {
      await f.close();
    }
  },
);

test('a late tool response cannot settle an abandoned attempt or cause a second admission', async () => {
  const late = Promise.withResolvers<ReturnType<typeof settled>>();
  let attempts = 0,
    confirmed = false;
  const f = fixture(
    mock((req) => (req.messages.at(-1)?.role === 'tool' ? answer() : calls('read'))),
    {
      async submit() {
        attempts++;
        return late.promise;
      },
      async inspect(_, id) {
        return confirmed ? settled(id) : { state: 'review' };
      },
    },
    { requestMs: 80 },
  );
  try {
    const id = f.runner.submit('slow tool');
    await f.runner.idle();
    expect(f.run(id).view.state).toBe('waiting-review');
    late.resolve(settled('c0'));
    await Promise.resolve();
    f.runner.wake();
    await f.runner.idle();
    expect(f.run(id).view.state).toBe('waiting-review');
    confirmed = true;
    f.runner.wake();
    await f.runner.idle();
    expect(f.run(id).view.state).toBe('completed');
    expect(attempts).toBe(1);
  } finally {
    await f.close();
  }
});
test('model changes only whitespace and ids cannot repeat the same batch', async () => {
  let count = 0;
  const f = fixture(
    mock(() => {
      const a = calls('read');
      const first = a[0];
      if (first && count++) {
        first.arguments = '{ }';
        first.id = 'new';
      }
      return a;
    }),
  );
  try {
    const id = f.runner.submit('repeat');
    await f.runner.idle();
    expect(f.run(id).intents).toHaveLength(1);
    expect(f.run(id).view.reason).toBe('NO_PROGRESS');
  } finally {
    await f.close();
  }
});

test('build policy gives one bounded tool reminder after a prose-only response', async () => {
  const requests: ModelRequest[] = [];
  const f = fixture(
    mock((req) => {
      requests.push(req);
      return requests.length === 1
        ? answer('I will inspect this first.')
        : requests.length === 2
          ? calls('read')
          : answer();
    }),
    port,
    {},
    true,
  );
  try {
    const id = f.runner.submit('implement the change');
    await f.runner.idle();
    expect(f.run(id).view.state).toBe('completed');
    expect(f.run(id).intents).toHaveLength(1);
    expect(requests[1]?.messages.at(-1)?.content).toContain('Execution is required');
    expect(requests).toHaveLength(3);
  } finally {
    await f.close();
  }
});

test('build policy reminds once for each missing phase and settles only after edit and test', async () => {
  const requests: ModelRequest[] = [];
  const f = fixture(
    mock((req) => {
      requests.push(req);
      return requests.length === 1
        ? calls('read')
        : requests.length === 2
          ? calls('edit')
          : requests.length === 3
            ? answer('edit is done')
            : requests.length === 4
              ? calls('test')
              : answer('done');
    }),
    port,
    {},
    true,
    ['read', 'edit', 'test'],
    ['edit', 'test'],
  );
  try {
    const id = f.runner.submit('implement and verify');
    await f.runner.idle();
    expect(f.run(id).view.state).toBe('completed');
    expect(f.run(id).intents.map((intent) => intent.call.name)).toEqual(['read', 'edit', 'test']);
    expect(requests[3]?.messages.at(-1)?.content).toContain('missing tool step "test"');
    expect(requests).toHaveLength(5);
  } finally {
    await f.close();
  }
});

test('a baseline test and prose cannot replace a check after the final edit', async () => {
  const steps = [calls('test'), calls('edit')];
  const f = fixture(
    mock(() => steps.shift() ?? answer('done')),
    port,
    {},
    true,
    ['edit', 'test'],
    ['edit', 'test'],
  );
  try {
    const id = f.runner.submit('implement and check');
    await f.runner.idle();
    const run = f.run(id);
    expect(run.view).toMatchObject({ state: 'failed', reason: 'NO_PROGRESS' });
    expect(run.view.answer).toBeUndefined();
    expect(run.attempts).toHaveLength(5);
    expect(run.intents.map((t) => t.call.name)).toEqual(['test', 'edit']);
  } finally {
    await f.close();
  }
});

test('a denied receipt cannot satisfy the worker policy', async () => {
  let step = 0;
  const f = fixture(
    mock(() => (++step === 1 ? calls('read') : answer())),
    {
      ...port,
      async submit(_, callId) {
        return { state: 'settled', result: { callId, status: 'denied', effect: 'none', code: 'DENIED' } };
      },
    },
    {},
    true,
  );
  try {
    const id = f.runner.submit('inspect');
    await f.runner.idle();
    expect(f.run(id).view).toMatchObject({ state: 'failed', reason: 'NO_PROGRESS' });
    expect(step).toBe(3);
  } finally {
    await f.close();
  }
});

test('lost acknowledgement inspects exactly once by key and continues without another submit', async () => {
  const keys: string[] = [];
  const plan = [calls('read'), answer()];
  const f = fixture(
    mock(() => plan.shift() ?? answer()),
    {
      async submit(key) {
        keys.push(key);
        throw new RuntimeFault('UNAVAILABLE');
      },
      async inspect(key, id, cancel) {
        expect(cancel).toBe(false);
        keys.push(key);
        return settled(id);
      },
    },
  );
  try {
    const id = f.runner.submit('read');
    await f.runner.idle();
    expect(f.run(id).view.state).toBe('completed');
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  } finally {
    await f.close();
  }
});
test.each(['DENIED', 'CONFLICT', 'internal text'])('safe diagnosis for %s', async (code) => {
  const f = fixture(
    mock(() => calls('read')),
    {
      async submit() {
        throw new Error(code);
      },
      async inspect() {
        throw Error('unexpected lookup');
      },
    },
  );
  try {
    const id = f.runner.submit('read');
    await f.runner.idle();
    expect(f.run(id).view.reason).toBe(code === 'internal text' ? 'UNKNOWN' : code);
    expect(JSON.stringify(f.book.read())).not.toContain('internal text');
  } finally {
    await f.close();
  }
});

test('clearing a settled nonempty call preserves measured argument bytes and removes the body', async () => {
  const plan = [replacement('private body'), answer()];
  const f = fixture(
    mock(() => plan.shift() ?? answer()),
    port,
    {},
    true,
    ['edit'],
    ['edit'],
    editParameters,
  );
  try {
    const id = f.runner.submit('edit');
    await f.runner.idle();
    const before = callFacts(f.run(id));
    expect(before?.[0]?.argumentBytes).toBeGreaterThan(2);
    clearSession(f.book);
    expect(callFacts(f.run(id))).toEqual(before);
    expect(JSON.stringify(f.book.read())).not.toContain('private body');
  } finally {
    await f.close();
  }
});
test.each([8192, 131072])(
  'long Chinese turns respect the actual %i window before dispatch',
  async (window) => {
    const requests: ModelRequest[] = [];
    const f = fixture(
      mock((req) => {
        requests.push(req);
        return answer();
      }),
      port,
      { window, tokens: 200000, costMicros: 30_000_000 },
    );
    const text = '中'.repeat(16383) + '🌏' + '文'.repeat(16384);
    try {
      const id = f.runner.submit(text);
      await f.runner.idle();
      if (window === 8192) {
        expect(f.run(id).view).toMatchObject({ state: 'failed', reason: 'CONTEXT' });
        expect(requests).toHaveLength(0);
      } else {
        expect(f.run(id).view.state).toBe('completed');
        expect(requests[0]?.messages.at(-1)?.content).toBe(text);
      }
    } finally {
      await f.close();
    }
  },
);
test('long steer keeps order and is removed on clear or cancellation', async () => {
  const f = fixture(
    mock(() => answer()),
    port,
    { window: 65536, costMicros: 10_000_000 },
  );
  const text = 's'.repeat(16384) + 'private steer';
  try {
    const id = f.runner.submit('begin');
    f.runner.submit(text, 'steer-long', id);
    f.runner.submit('last', 'steer-short', id);
    const cancelled = f.runner.submit(text + ' cancelled suffix');
    f.runner.control(cancelled, 'cancel');
    await f.runner.idle();
    const data = f.book.read();
    expect(data.history.filter((i) => i.message.role === 'user').map((i) => i.message.content)).toEqual([
      'begin',
      text,
      'last',
    ]);
    expect(JSON.stringify(data.runs)).not.toContain('private steer');
    expect(JSON.stringify(data)).not.toContain('cancelled suffix');
    clearSession(f.book);
    expect(JSON.stringify(f.book.read())).not.toContain('longInputsV1');
  } finally {
    await f.close();
  }
});
test.each([new Error('429'), new Error('RATE_LIMIT'), { code: 'RATE_LIMIT' }, new Error('fetch failed')])(
  'an unconfirmed model failure never resumes spending %#',
  async (error) => {
    let count = 0;
    const f = fixture(
      mock(() => {
        count++;
        throw error;
      }),
    );
    try {
      const id = f.runner.submit('go');
      await f.runner.idle();
      expect(count).toBe(1);
      expect(f.run(id).charges).toMatchObject([{ status: 'unknown' }]);
      expect(f.run(id).view.reason).toBe(
        error instanceof Error && error.message === 'fetch failed' ? 'UNAVAILABLE' : 'INTERRUPTED',
      );
    } finally {
      await f.close();
    }
  },
);

test('one lost parallel acknowledgement only inspects the missing key before the next batch', async () => {
  const sends: string[] = [],
    checks: string[] = [];
  const plan = [calls('read', 'read', 'read'), answer()];
  const f = fixture(
    mock(() => plan.shift() ?? answer()),
    {
      async submit(key, id) {
        sends.push(key);
        if (id === 'c1') throw Error('fetch failed');
        if (id === 'c2') expect(checks).toEqual([sends[1]]);
        return settled(id);
      },
      async inspect(key, id) {
        checks.push(key);
        return settled(id);
      },
    },
    { parallel: 2 },
  );
  try {
    const id = f.runner.submit('read three');
    await f.runner.idle();
    expect(f.run(id).view.state).toBe('completed');
    expect(sends).toHaveLength(3);
    expect(new Set(sends).size).toBe(3);
    expect(checks).toEqual([sends[1]]);
    expect(
      f.book
        .read()
        .history.filter((e) => e.message.role === 'tool')
        .map((e) => e.message.callId),
    ).toEqual(['c0', 'c1', 'c2']);
  } finally {
    await f.close();
  }
});

test('a transport loss during a waiting lookup can settle without an external wake or a second submit', async () => {
  vi.useFakeTimers();
  const submitted: string[] = [],
    checked: string[] = [];
  const plan = [calls('read'), answer()];
  const f = fixture(
    mock(() => plan.shift() ?? answer()),
    {
      async submit(key) {
        submitted.push(key);
        return { state: 'waiting', operationId: 'op' };
      },
      async inspect(key, id) {
        checked.push(key);
        if (checked.length === 1) throw new RuntimeFault('INTERRUPTED');
        return settled(id);
      },
    },
  );
  try {
    const id = f.runner.submit('wait');
    await f.runner.idle();
    expect(f.run(id).view.state).toBe('waiting-approval');
    await vi.advanceTimersByTimeAsync(125);
    await f.runner.idle();
    expect(f.run(id).view.state).toBe('completed');
    expect(submitted).toHaveLength(1);
    expect(checked).toEqual([submitted[0], submitted[0]]);
  } finally {
    vi.useRealTimers();
    await f.close();
  }
});

test.each(['lost', 'denied'] as const)(
  'an unresolved %s parallel read cannot release an unsent sibling',
  async (kind) => {
    const sends: string[] = [],
      checks: string[] = [];
    const f = fixture(
      mock(() => calls('read', 'read', 'read')),
      {
        async submit(key, id) {
          sends.push(key);
          if (id === 'c0' && kind === 'denied') throw new RuntimeFault('DENIED');
          if (id === 'c1') throw new RuntimeFault('UNAVAILABLE');
          return settled(id);
        },
        async inspect(key) {
          checks.push(key);
          throw new RuntimeFault('TIMEOUT');
        },
      },
      { parallel: 2 },
    );
    try {
      const id = f.runner.submit('parallel');
      await f.runner.idle();
      expect(f.run(id).view).toMatchObject({
        state: 'waiting-review',
        reason: kind === 'lost' ? 'TIMEOUT' : 'DENIED',
      });
      expect(sends).toHaveLength(2);
      expect(checks).toEqual(kind === 'lost' ? [sends[1]] : []);
      expect(f.run(id).intents.at(-1)?.state).toBe('planned');
    } finally {
      await f.close();
    }
  },
);

test.each(['denied', 'failed'] as const)(
  'a large %s edit with no effect leaves room to read, correct and check',
  async (status) => {
    const original = '中'.repeat(4000);
    const plan = [replacement(original), calls('read'), replacement('ok'), calls('test'), answer('fixed')];
    const seen: ModelRequest[] = [];
    const changes: unknown[] = [];
    const f = fixture(
      mock((req) => {
        seen.push(req);
        return plan.shift() ?? answer();
      }),
      {
        ...port,
        async submit(_, id, args) {
          if (id === 'edit') {
            changes.push(args['after']);
            if (changes.length === 1)
              return { state: 'settled', result: { callId: id, status, effect: 'none', code: 'CONFLICT' } };
          }
          return settled(id);
        },
      },
      {},
      true,
      ['read', 'edit', 'test'],
      ['edit', 'test'],
      { edit: editParameters.edit.replace('2048', '14000') },
    );
    try {
      const id = f.runner.submit('update and check');
      await f.runner.idle();
      expect(f.run(id).view).toMatchObject({ state: 'completed', answer: 'fixed' });
      expect(changes).toEqual([original, 'ok']);
      expect(seen[1]?.messages.at(-2)?.calls?.[0]?.arguments).toContain('argumentsDigest');
      expect(JSON.parse(seen[1]?.messages.at(-1)?.content ?? '{}')).toMatchObject({
        status,
        code: 'CONFLICT',
        effect: 'none',
      });
      expect(f.run(id).intents[0]?.call.arguments).toContain(original);
      expect(f.run(id).intents.map((i) => i.call.name)).toEqual(['edit', 'read', 'edit', 'test']);
    } finally {
      await f.close();
    }
  },
);

test.each(['edit', 'test'] as const)(
  'an older successful step cannot mask a later failed required %s',
  async (failed) => {
    const plan = [calls('edit'), calls('test'), calls('read'), calls(failed)];
    let submitted = 0;
    const f = fixture(
      mock(() => plan.shift() ?? answer('done')),
      {
        ...port,
        async submit(_, callId) {
          return ++submitted === 4
            ? { state: 'settled', result: { callId, status: 'failed', effect: 'none', code: 'CONFLICT' } }
            : settled(callId);
        },
      },
      {},
      true,
      ['read', 'edit', 'test'],
      ['edit', 'test'],
    );
    try {
      const id = f.runner.submit('edit and verify');
      await f.runner.idle();
      expect(f.run(id).view).toMatchObject({ state: 'failed', reason: 'NO_PROGRESS' });
      expect(f.run(id).view.answer).toBeUndefined();
      expect(submitted).toBe(4);
    } finally {
      await f.close();
    }
  },
);

test.each(['schema', 'wire', 'corrected'] as const)(
  'a rejected follow-up edit cannot be covered by an earlier passing check (%s)',
  async (scenario) => {
    const invalid = replacement('x'.repeat(2049));
    if (scenario !== 'schema') {
      const json = JSON.stringify({ after: 'x'.repeat(17000) });
      invalid.splice(
        0,
        1,
        { kind: 'call', id: 'long', index: 0, name: 'edit', arguments: json.slice(0, 12000) },
        { kind: 'call', index: 0, arguments: json.slice(12000) },
      );
    }
    const plan = [replacement('first'), calls('test'), invalid, answer('premature')];
    if (scenario === 'corrected') plan.push(replacement('second'), calls('test'), answer('checked'));
    const f = fixture(
      mock(() => plan.shift() ?? answer('premature')),
      port,
      {},
      true,
      ['edit', 'test'],
      ['edit', 'test'],
      editParameters,
    );
    try {
      const id = f.runner.submit('complete both changes and check');
      await f.runner.idle();
      const run = f.run(id);
      if (scenario === 'corrected') {
        expect(run.view).toMatchObject({ state: 'completed', answer: 'checked' });
        expect(run.intents.map((i) => i.call.name)).toEqual(['edit', 'test', 'edit', 'test']);
      } else {
        expect(run.view).toMatchObject({ state: 'failed', reason: 'NO_PROGRESS' });
        expect(run.view.answer).toBeUndefined();
        expect(run.intents).toHaveLength(2);
      }
    } finally {
      await f.close();
    }
  },
);

test.each([
  'complete',
  'incomplete',
  'unmetered',
  'malformed',
  'multiple',
  'over-budget',
  'not-required',
] as const)(
  'oversized tool response %s never creates an intent and only a known single required call can be corrected',
  async (scenario) => {
    const args = JSON.stringify({ after: '大'.repeat(17000) });
    const large: Frame[] = [
      { kind: 'call', id: 'long-edit', name: 'edit', index: 0, arguments: args.slice(0, 10000) },
      { kind: 'call', index: 0, arguments: args.slice(10000, scenario === 'malformed' ? -1 : undefined) },
      ...calls().slice(-3),
    ];
    if (scenario === 'incomplete') large.pop();
    if (scenario === 'unmetered') large.splice(-2, 1);
    if (scenario === 'multiple')
      large.splice(2, 0, { kind: 'call', id: 'other', name: 'edit', index: 1, arguments: '{}' });
    if (scenario === 'over-budget')
      large[3] = { kind: 'usage', usage: { input: 999999, output: 40, cached: 0, reasoning: 0 } };
    const plan = [large, replacement('short'), answer('corrected')];
    const seen: ModelRequest[] = [];
    const submitted: unknown[] = [];
    const f = fixture(
      mock((req) => {
        seen.push(req);
        return plan.shift() ?? answer();
      }),
      {
        ...port,
        async submit(_, id, input) {
          submitted.push(input);
          return settled(id);
        },
      },
      {},
      scenario !== 'not-required',
      ['edit'],
      ['edit'],
      editParameters,
    );
    try {
      const id = f.runner.submit('edit');
      await f.runner.idle();
      const run = f.run(id);
      if (scenario === 'complete') {
        expect(run.view).toMatchObject({ state: 'completed', answer: 'corrected' });
        expect(submitted).toEqual([{ after: 'short' }]);
        expect(run.intents).toHaveLength(1);
        expect(seen[1]?.messages.at(-1)?.content).toMatch(/16384/);
        expect(run.charges.map((c) => c.status)).toEqual(['known', 'known', 'known']);
        expect(callFacts(run)?.[0]).toMatchObject({
          name: 'edit',
          argumentBytes: Buffer.byteLength(args),
          rejected: 'LIMIT',
          rule: 'maxLength',
          length: Array.from(args).length,
          limit: 16384,
        });
      } else {
        expect(run.view.state).toBe('failed');
        expect(submitted).toEqual([]);
        expect(run.intents).toHaveLength(0);
        expect(seen).toHaveLength(1);
        if (scenario === 'unmetered' || scenario === 'incomplete')
          expect(run.charges[0]?.status).toBe('unknown');
      }
      expect(JSON.stringify(f.book.read())).not.toContain('大'.repeat(100));
    } finally {
      await f.close();
    }
  },
);

test.each([false, true])(
  'zero-tool Main and a final answer after the last tool remain possible (renew=%s)',
  async (rolling) => {
    for (const tools of [0, 1]) {
      let count = 0;
      const f = fixture(
        mock(() => (count++ < tools ? calls('read') : answer())),
        port,
        { tools },
        false,
        tools ? ['read'] : [],
        undefined,
        {},
        rolling,
      );
      try {
        const id = f.runner.submit('finish');
        await f.runner.idle();
        expect(f.run(id).view).toMatchObject({ state: 'completed', step: tools + 1 });
        expect(f.run(id).intents).toHaveLength(tools);
      } finally {
        await f.close();
      }
    }
  },
);
test('a tool boundary consumes one paid decision, and keeps all required receipts', async () => {
  const frames = [calls('read'), calls('test'), answer()];
  const f = fixture(
    mock(() => frames.shift() ?? answer('extra')),
    port,
    { steps: 1, tools: 1 },
    true,
    ['read', 'test'],
    ['read', 'test'],
    {},
    true,
  );
  try {
    const id = f.runner.submit('check');
    await f.runner.idle();
    const run = f.run(id);
    expect(run.view).toMatchObject({ state: 'completed', answer: 'ok', step: 3 });
    expect(run.intents.map((t) => t.call.name)).toEqual(['read', 'test']);
    expect(run.charges).toHaveLength(3);
  } finally {
    await f.close();
  }
});
test.each(['UNKNOWN', 'NO_PROGRESS', 'BUDGET'] as const)(
  'a rolling window never replays on %s',
  async (reason) => {
    let count = 0;
    const f = fixture(
      mock(() => {
        count++;
        return calls('read').filter((frame) => reason !== 'UNKNOWN' || frame.kind !== 'usage');
      }),
      port,
      { steps: 1, tools: 1, ...(reason === 'BUDGET' ? { costMicros: 1 } : {}) },
      false,
      ['read'],
      undefined,
      {},
      true,
    );
    try {
      const id = f.runner.submit('read');
      await f.runner.idle();
      expect(f.run(id).view).toMatchObject({ state: 'failed', reason });
      expect(f.run(id).intents).toHaveLength(1);
      expect(count).toBe(reason === 'NO_PROGRESS' ? 2 : 1);
    } finally {
      await f.close();
    }
  },
);
test('SQLite resumes the cumulative step beyond RT10 without widening the stored limits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rt-rolling-'));
  try {
    const data = fresh(session, 'bind');
    enqueue(
      data,
      { key: 'turn', runId: 'worker', kind: 'turn', text: 'done?', state: 'queued' },
      { definition, price, limits: { ...limits, steps: 512 } },
      1,
    );
    const run = get(data, 'worker');
    move(run, 'running');
    run.view.step = 512;
    run.deadline = Date.now() + 30000;
    const store = sqlite(root);
    store.create(data);
    store.close();
    const f = fixture(mock(), port, {}, false, ['read'], undefined, {}, true, sqlite(root));
    try {
      f.runner.wake();
      await f.runner.idle();
      expect(f.run('worker').view).toMatchObject({ state: 'completed', step: 513 });
    } finally {
      await f.close();
    }
    const after = sqlite(root);
    try {
      expect(after.read(session.id)?.runs[0]).toMatchObject({ view: { step: 513 }, limits: { steps: 512 } });
    } finally {
      after.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

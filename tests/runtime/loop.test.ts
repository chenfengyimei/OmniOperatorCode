import { test, expect } from 'vitest';
import { RuntimeFault, type Frame, type ModelRequest } from '@omnioperator/rt-contracts';
import { mock, answer, calls, port, settled } from './fixtures.ts';
import { fixture } from './runner.ts';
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

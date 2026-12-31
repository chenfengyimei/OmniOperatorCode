import { expect, test } from 'vitest';
import { createRuntime } from '@omnioperator/rt-composition';
import { gateway } from '@omnioperator/rt-gateway';
import { localSession } from '@omnioperator/rt-providers/catalogue-v1';
import { serve, sse } from './http.js';
import { answer, usage, definition, limits, owner, price } from './fixtures.js';
import { fixture } from './runner.js';

const transient = JSON.stringify({ error: { code: 'rate_limit_exceeded' } });
const refused = { status: 'rejected', tokens: 0, costMicros: 0 };

test.each([
  ['quota', JSON.stringify({ error: { type: 'insufficient_quota' } })],
  ['mixed', JSON.stringify({ error: { type: 'rate_limit_error', code: 'insufficient_balance' } })],
  ['unclassified', JSON.stringify({ error: { code: 'private-provider-code', message: 'rate_limit_error' } })],
  ['empty', ''],
  ['truncated', transient.slice(0, -1)],
  ['oversized', transient + ' '.repeat(8192)],
  ['stalled', transient],
])('%s HTTP 429 is settled once and cannot spend a second request', async (scenario, body) => {
  const local = await serve((_, res) => {
    if (local.seen.length > 1) return sse(res, answer('should not run'));
    res.writeHead(429).write(body);
    if (scenario !== 'stalled') res.end();
  });
  const job = fixture(localSession(local.base, 'fixture'));
  try {
    const id = job.runner.submit('test');
    await job.runner.idle();
    expect(local.seen).toHaveLength(1);
    const run = job.run(id);
    expect(run.view).toMatchObject({ state: 'failed', reason: 'RATE_LIMIT' });
    expect(run.charges).toMatchObject([refused]);
    expect(run.attempts).toMatchObject([{ state: 'settled', attempt: 0 }]);
    expect(JSON.stringify(job.book.read())).not.toContain('private-provider-code');
  } finally {
    await job.close();
    local.close();
  }
});

test('only confirmed transient pre-stream throttling can back off before a measured reply', async () => {
  const local = await serve((_, res) => {
    if (local.seen.length === 1) res.writeHead(429).end(transient);
    else if (local.seen.length === 2)
      res.writeHead(429).end(JSON.stringify({ error: { type: 'rate_limit_error' } }));
    else sse(res, answer('ok'));
  });
  const job = fixture(localSession(local.base, 'fixture'));
  try {
    const id = job.runner.submit('test');
    await job.runner.idle();
    expect(local.seen).toHaveLength(3);
    expect(new Set(local.seen.map((r) => JSON.stringify(r))).size).toBe(1);
    expect(job.run(id).view.state).toBe('completed');
    expect(job.run(id).charges).toMatchObject([refused, refused, { status: 'known', usage }]);
  } finally {
    await job.close();
    local.close();
  }
});

test.each([128, 512])(
  'a refused summary cannot fall through to another request with output ceiling %i',
  async (output) => {
    const local = await serve((req, res) => {
      if (req.messages[0]?.content.startsWith('Summarize'))
        res.writeHead(429).end(JSON.stringify({ error: { code: 'insufficient_quota' } }));
      else sse(res, answer('ack'));
    });
    const rt = createRuntime({ memory: true });
    try {
      const agent = await rt.createAgent({
        id: 'summary',
        identity: owner,
        config: {
          definition,
          price,
          limits: { ...limits, window: 1200, output },
          ...(output > 128 && { outputFloor: 128 }),
        },
        bindings: [],
        gateway: gateway(localSession(local.base, 'fixture'), { binding: 'test', allow: () => true }),
        summarize: true,
      });
      const session = agent.openSession();
      await session.inspect(session.submit('a'.repeat(480)));
      const second = await session.inspect(session.submit('b'.repeat(460)));
      expect(local.seen).toHaveLength(2);
      expect(local.seen[1]?.messages[0]?.content).toMatch(/^Summarize/);
      expect(second).toMatchObject({
        state: 'failed',
        reason: 'RATE_LIMIT',
        usage: { tokens: 0, costMicros: 0, unknown: false },
      });
    } finally {
      await rt.close();
      local.close();
    }
  },
);

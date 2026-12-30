import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime, type HostConfig } from '@omnioperator/rt-composition';
import type { ModelRequest, ToolPort } from '@omnioperator/rt-contracts';
import { gateway } from '@omnioperator/rt-gateway';
import { expect, test } from 'vitest';
import {
  answer,
  assignment,
  calls,
  definition,
  limits,
  mock,
  owner,
  port,
  price,
  settled,
  tool,
} from './fixtures.ts';

function host(id: string, provider = mock(), client?: ToolPort): HostConfig {
  return {
    id,
    identity: { ...owner, principalId: id },
    config: { definition: { ...definition, tools: client ? ['read'] : [] }, limits, price },
    gateway: gateway(provider, { binding: 'mock', allow: () => true }),
    bindings: client ? [{ spec: tool, mode: 'read', workspace: id, identity: id, port: client }] : [],
  };
}
test('public clients scoped to one actor, persistence, replay, checkpoint and scrub', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'runtime-'));
  let rt = createRuntime({ directory });
  try {
    const s = (await rt.createAgent(host('one'))).openSession('session');
    const b = (await rt.createAgent(host('two'))).openSession('other');
    expect(Object.keys(s)).not.toContain('store');
    const id = s.submit('private-goal Bearer synthetic_token', 'key');
    expect((await s.inspect(id)).answer).toBe('ok');
    expect(() => b.getRun(id)).toThrow('NOT_FOUND');
    expect(() => (b as unknown as { admin(): void }).admin()).toThrow();
    const mark = s.checkpoint(id);
    await rt.close();
    expect(() => s.getRun(id)).toThrow('CLOSED');
    expect(readFileSync(join(directory, 'runtime.sqlite')).includes('synthetic_token')).toBe(false);
    rt = createRuntime({ directory });
    expect(() => b.getRun(id)).toThrow('CLOSED');
    const other = await rt.createAgent(host('two'));
    expect(() => other.openSession('session')).toThrow('DENIED');
    const reopened = (await rt.createAgent(host('one'))).openSession('session');
    const pending = Promise.withResolvers<number>();
    const stop = reopened.subscribe((x) => {
      if ('event' in x) pending.resolve(x.event.seq);
    }, mark.seq - 1);
    expect(await pending.promise).toBe(mark.seq);
    stop();
    expect(reopened.submit('private-goal Bearer synthetic_token', 'key')).toBe(id);
    expect(reopened.getRun(id).answer).toBe('ok');
    await reopened.inspect(id);
    reopened.clearSession();
    expect(reopened.getRun(id).answer).toBeUndefined();
    expect(readFileSync(join(directory, 'runtime.sqlite')).includes('private-goal')).toBe(false);
  } finally {
    await rt.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('closing one Agent evicts its instance and allows a same-id session to reopen', async () => {
  const rt = createRuntime({ memory: true });
  try {
    const first = await rt.createAgent(host('reopen-agent'));
    const session = first.openSession('first-session');
    await session.inspect(session.submit('first'));
    await first.close();
    expect(first.view().state).toBe('disposed');
    expect(() => session.getRun('missing')).toThrow('CLOSED');

    const second = await rt.createAgent(host('reopen-agent'));
    expect(second).not.toBe(first);
    const reopened = second.openSession('second-session');
    expect((await reopened.inspect(reopened.submit('second'))).answer).toBe('ok');
    await second.close();
  } finally {
    await rt.close();
  }
});
test('two workers: independent approval, completion, reports and cancellation', async () => {
  const rt = createRuntime({ memory: true });
  try {
    let sends = 0;
    const waiting: ToolPort = {
      async submit() {
        sends++;
        return { state: 'waiting', operationId: 'op' };
      },
      async inspect(_, id, cancel) {
        return cancel ? settled(id) : { state: 'waiting', operationId: 'op' };
      },
    };
    const a = rt.createWorker(
      host(
        'a',
        mock(() => calls('read')),
        waiting,
      ),
      'a',
    );
    const b = rt.createWorker(host('b', mock(), port), 'b');
    const deadline = Date.now() + 30000;
    await Promise.all([
      a.assign({ ...assignment, deadline, workspaceBinding: 'a', allowedCapabilities: ['read'] }),
      b.assign({ ...assignment, deadline, workspaceBinding: 'b', assignmentId: 'b' }),
    ]);
    const [ra, rb] = await Promise.all([a.inspect(), b.inspect()]);
    expect(ra.state).toBe('waiting-approval');
    expect(rb).toMatchObject({ state: 'completed', output: 'ok', tokens: 12 });
    expect('openSession' in a).toBe(false);
    await a.cancel();
    expect((await a.inspect()).state).toBe('cancelled');
    expect(b.report()).toEqual(rb);
    expect(sends).toBe(1);
    await Promise.all([a.close(), b.close()]);
  } finally {
    await rt.close();
  }
});
test('worker restarts twice after lost admission without another effect', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'worker-'));
  let sends = 0,
    observed = false;
  const token = {
    ...assignment,
    deadline: Date.now() + 30000,
    workspaceBinding: 'w',
    allowedCapabilities: ['read'],
  };
  const client: ToolPort = {
    async submit() {
      sends++;
      throw Error('lost');
    },
    async inspect(_, id) {
      return observed ? settled(id) : { state: 'review' };
    },
  };
  try {
    for (let i = 0; i < 3; i++) {
      const rt = createRuntime({ directory });
      try {
        const w = rt.createWorker(
          host(
            'w',
            mock((r) => (r.messages.at(-1)?.role === 'tool' ? answer() : calls('read'))),
            client,
          ),
          'w',
        );
        observed = i === 2;
        await w.assign(token);
        expect((await w.inspect()).state).toBe(observed ? 'completed' : 'waiting-review');
      } finally {
        await rt.close();
      }
    }
    expect(sends).toBe(1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test('summary request metered separately, persisted and rebuilt; input projection is not original history', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rt-summary-'));
  const seen: ModelRequest[] = [];
  const cfg = host(
    'one',
    mock((r) => {
      seen.push(r);
      return r.messages[0]?.content.startsWith('Summarize') ? answer('important') : answer('ack');
    }),
  );
  cfg.config.limits = { ...limits, window: 1200, output: 128 };
  cfg.summarize = true;
  try {
    for (let i = 0; i < 2; i++) {
      const rt = createRuntime({ directory });
      try {
        const s = (await rt.createAgent(cfg)).openSession('session');
        if (!i) {
          await s.inspect(s.submit('a'.repeat(480)));
          const second = await s.inspect(s.submit('b'.repeat(460)));
          expect(second.usage.tokens).toBe(24);
          expect(seen.at(-1)?.messages.some((m) => m.content.includes('important'))).toBe(true);
        } else expect((await s.inspect(s.submit('check'))).state).toBe('completed');
      } finally {
        await rt.close();
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a reopened long session extends its last metered summary without replaying the first prompt', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rt-summary-next-'));
  const seen: ModelRequest[] = [];
  let summaries = 0;
  const cfg = host(
    'rolling',
    mock((request) => {
      seen.push(request);
      return request.messages[0]?.content.startsWith('Summarize')
        ? answer('facts ' + ++summaries)
        : answer('ack');
    }),
  );
  cfg.config.limits = { ...limits, window: 1200, output: 128 };
  cfg.summarize = true;
  try {
    for (let i = 0; i < 4; i++) {
      const rt = createRuntime({ directory });
      try {
        const s = (await rt.createAgent(cfg)).openSession('session');
        const text = String.fromCharCode(65 + i).repeat(480);
        const job = await s.inspect(s.submit(text, 'turn-' + i));
        expect(job.state).toBe('completed');
        expect(job.usage.tokens).toBe(i ? 24 : 12);
        expect(summaries).toBe(i);
        const latest = seen.at(-1)?.messages;
        expect(latest?.at(-1)?.content).toBe(text);
        if (i) expect(latest?.[1]?.content).toContain('facts ' + i);
        if (i > 1) {
          const request = seen.at(-2)?.messages;
          expect(request?.[1]?.content).toContain('facts ' + (i - 1));
          expect(request?.[2]?.content).toBe(String.fromCharCode(64 + i).repeat(480));
          expect(JSON.stringify(request)).not.toContain('A'.repeat(480));
        }
      } finally {
        await rt.close();
      }
    }
    expect(seen).toHaveLength(7);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('an optional summary cannot consume the reservation for the current answer', async () => {
  const seen: ModelRequest[] = [];
  const cfg = host(
    'one',
    mock((req) => {
      seen.push(req);
      return answer('ok');
    }),
  );
  cfg.summarize = true;
  cfg.config.limits = { ...limits, window: 1200, output: 128, tokens: 1250 };
  const rt = createRuntime({ memory: true });
  try {
    const s = (await rt.createAgent(cfg)).openSession('session');
    await s.inspect(s.submit('a'.repeat(480)));
    const second = await s.inspect(s.submit('b'.repeat(460)));
    expect(second.state).toBe('completed');
    expect(seen).toHaveLength(2);
    expect(second.usage.tokens).toBe(12);
    expect(seen.at(-1)?.messages.at(-1)?.content).toBe('b'.repeat(460));
  } finally {
    await rt.close();
  }
});

test('expired assignments can only inspect their own prior work, never admit a fresh operation', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rt-expired-'));
  let now = 100,
    sends = 0;
  const clock = { now: () => now, after: () => () => {} };
  const old = { ...assignment, deadline: 200, workspaceBinding: 'worker', allowedCapabilities: ['read'] };
  const client: ToolPort = {
    async submit() {
      sends++;
      throw Error();
    },
    async inspect() {
      return { state: 'review' };
    },
  };
  try {
    for (let i = 0; i < 2; i++) {
      const rt = createRuntime({ directory, clock });
      try {
        const worker = rt.createWorker(
          host(
            'worker',
            mock(() => calls('read')),
            client,
          ),
          'worker',
        );
        await worker.assign(old);
        expect((await worker.inspect()).state).toBe('waiting-review');
        now = 250;
        const fresh = rt.createWorker(host('fresh'), 'fresh');
        await expect(
          fresh.assign({ ...assignment, assignmentId: 'later', deadline: now, workspaceBinding: 'fresh' }),
        ).rejects.toThrow('TIMEOUT');
      } finally {
        await rt.close();
      }
    }
    expect(sends).toBe(1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test('clear removes the body but retains a tombstone for completed keys', async () => {
  const rt = createRuntime({ memory: true });
  try {
    const s = (await rt.createAgent(host('owner'))).openSession();
    await s.inspect(s.submit('run', 'original'));
    s.clearSession();
    expect(() => s.submit('repeat', 'original')).toThrow('CONFLICT');
  } finally {
    await rt.close();
  }
});

test('same-id Agent creation racing close waits for that instance only', async () => {
  const runtime = createRuntime({ memory: true });
  const config = host('racing');
  try {
    const old = await runtime.createAgent(config);
    const opening = runtime.createAgent(config);
    await old.close();
    const next = await opening;
    expect(next).not.toBe(old);
    expect(next.view().state).toBe('active');
    const closing = next.close();
    await old.close();
    const last = await runtime.createAgent(config);
    await closing;
    expect(last).not.toBe(next);
    expect(last.view().state).toBe('active');
    await expect(runtime.createAgent({ ...config, identity: owner })).rejects.toThrow('CONFLICT');
    const shutdown = runtime.close();
    await expect(runtime.createAgent(config)).rejects.toThrow('CLOSED');
    await shutdown;
  } finally {
    await runtime.close();
  }
});

test('a released Worker may start another assignment without forgetting earlier ownership', async () => {
  const rt = createRuntime({ memory: true });
  let sends = 0;
  const config = host(
    'reusable',
    mock(() => answer('done' + ++sends)),
  );
  const token = { ...assignment, deadline: Date.now() + 60000 };
  const open = (key: string) => rt.createWorker({ ...config, id: key }, token.workspaceBinding);
  try {
    const one = open(config.id);
    await one.assign(token);
    expect((await one.inspect()).output).toBe('done1');
    await one.close();
    const foreign = open('foreign');
    await expect(foreign.assign(token)).rejects.toThrow('DENIED');
    await foreign.close();
    const wrong = open(config.id);
    await expect(wrong.assign({ ...token, objective: 'different' })).rejects.toThrow('DENIED');
    await wrong.close();
    const two = open(config.id);
    await two.assign({ ...token, assignmentId: 'another' });
    expect((await two.inspect()).output).toBe('done2');
    await two.close();
    const replay = open(config.id);
    await replay.assign(token);
    expect((await replay.inspect()).output).toBe('done1');
    await replay.close();
    expect(sends).toBe(2);
  } finally {
    await rt.close();
  }
});

test('a crashed Worker recovers an exclusive effect once across two new processes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'worker-crash-'));
  const deadline = String(Date.now() + 60000);
  const run = () =>
    spawnSync(process.execPath, ['tests/runtime/worker-crash.mjs', directory, deadline], {
      encoding: 'utf8',
      // Windows hosted runners may cold-load the complete runtime while the
      // full matrix is under CPU pressure. A timed-out child has status null,
      // which hides whether recovery itself worked.
      timeout: 30000,
      windowsHide: true,
    });
  try {
    const first = run();
    expect(first.status, first.stderr).toBe(73);
    const recovered = [];
    for (let i = 0; i < 2; i++) {
      const next = run();
      expect(next.status, next.stderr).toBe(0);
      const report = JSON.parse(next.stdout);
      expect(report).toMatchObject({ state: 'completed', output: 'verified' });
      recovered.push(report.runId);
    }
    expect(recovered[0]).toMatch(/^[a-f0-9]{64}$/);
    expect(recovered[1]).toBe(recovered[0]);
    const trace = readFileSync(join(directory, 'trace'), 'utf8').trimEnd().split('\n');
    const key = trace[1]?.slice('submit '.length);
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(trace).toEqual(['initial', 'submit ' + key, 'inspect ' + key, 'summary']);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 95000);

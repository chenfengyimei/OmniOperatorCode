import { configureProjectModel } from '@omnioperator/product-sdk/model-v1';
import { expect, test } from 'vitest';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, renameSync, linkSync, unlinkSync } from 'node:fs';
import { connect } from '@omnioperator/product-sdk';
import { startDaemon } from '@omnioperator/product-daemon';
import { exchange, request } from '@omnioperator/product-transport';
import { serve, sse } from '../runtime/http.js';
import { answer } from '../runtime/fixtures.js';
import { lab, localModel } from './fixture.js';

async function collect<T>(it: AsyncIterable<T>) {
  const values: T[] = [];
  for await (const v of it) values.push(v);
  return values;
}
test('shared daemon rejects competing writers, wrong identity and stale trust commands', () =>
  lab(async ({ client, root, p }) => {
    await expect(startDaemon(root)).rejects.toThrow('CONFLICT');
    await expect(exchange(root, request('daemon.status', {}), Buffer.alloc(32))).rejects.toThrow();
    const project = p.id;
    expect(await client.call('daemon.status', {})).toMatchObject({ hosts: 1 });
    await expect(
      client.call('projects.trust', { project, revision: 1, trusted: false, key: 'bad' }),
    ).rejects.toThrow('CONFLICT');
    await p.trust(false);
    const c = await p.conversations.create({ title: 'one' });
    await expect(c.submit({ mode: 'ask', requestKey: 'raw', text: 'hello' })).rejects.toThrow('DENIED');
  }));
test('Main streams through Runtime, replay does not recharge and clear redacts history', () =>
  lab(async ({ client, p, root }) => {
    const m = await localModel(client, p);
    try {
      const c = await p.conversations.create({ title: 'test', requestKey: 'session' });
      const input = { mode: 'ask' as const, text: 'first message', requestKey: 'first' };
      const [r, duplicate] = await Promise.all([c.submit(input), c.submit(input)]);
      expect(r.id).toBe(duplicate.id);
      const events = await collect(r.events());
      expect(events.map((e) => e.kind)).toEqual([
        'run.queued',
        'run.running',
        'run.text',
        'run.completed',
        'model.response',
      ]);
      expect(await r.result()).toMatchObject({ answer: '回答内容', state: 'completed' });
      expect(await client.call('usage.get', { project: p.id })).toMatchObject({
        tokens: 21,
        cost: 21,
        requests: 1,
      });
      await expect(c.submit({ ...input, text: 'conflict' })).rejects.toThrow('CONFLICT');
      expect(m.received).toHaveLength(1);
      const request = JSON.parse(m.received[0] ?? '{}');
      expect(request.tools).toBeUndefined();
      expect(request.messages[0].content).toContain('WORKER CAPABILITY INVENTORY');
      expect(request.messages[0].content).toContain('Worker assignment tools when build is admitted');
      const branch = await p.conversations.create({ title: 'child', parent: c.id });
      expect((await branch.get()).history).toHaveLength(1);
      const other = await p.conversations.create({ title: 'other' });
      const next = await other.submit({ mode: 'plan', text: 'new requirement', requestKey: 'new' });
      await next.result();
      expect(m.received[1]).not.toContain('first message');
      await c.change('clear');
      expect((await c.get()).history).toEqual([]);
      expect((await r.status()).answer).toBeUndefined();
      expect(JSON.stringify(await collect(r.events()))).not.toContain('回答内容');
      expect((await branch.get()).history).toHaveLength(1);
      client.close();
      const second = await connect({ root, start: false });
      expect(await second.call('daemon.status', {})).toMatchObject({ hosts: 1 });
      second.close();
    } finally {
      m.close();
    }
  }));
test('local model interruption holds cost and never redispatches after two restarts', () =>
  lab(async ({ client, root, path, p, stop }) => {
    const m = await localModel(client, p, false);
    try {
      const c = await p.conversations.create({ title: 'test' });
      const r = await c.submit({ mode: 'ask', text: 'one', requestKey: 'one' });
      expect((await r.result()).state).toBe('review');
      await stop();
      for (let j = 0; j < 2; j++) {
        const daemon = await startDaemon(root);
        try {
          const a = await client.projects.open({ path });
          expect((await a.run(r.id).status()).state).toBe('review');
          expect(await client.call('usage.get', { project: p.id })).toMatchObject({
            unknown: 16384,
            requests: 1,
          });
        } finally {
          await daemon.close();
        }
      }
      expect(m.received).toHaveLength(1);
    } finally {
      m.close();
    }
  }));
test('bounded reservations reject another request with insufficient headroom', () =>
  lab(async ({ client, p }) => {
    const m = await localModel(client, p, true, 16384);
    try {
      const s = await p.conversations.create({ title: 'A' });
      await (await s.submit({ mode: 'ask', text: 'first', requestKey: 'one' })).result();
      expect(
        await (await s.submit({ mode: 'ask', text: 'second', requestKey: 'two' })).result(),
      ).toMatchObject({ state: 'failed', reason: 'BUDGET' });
      expect(m.received).toHaveLength(1);
    } finally {
      m.close();
    }
  }));
test('approval scope bound to original input, revocation and duplicate denial', () =>
  lab(async ({ client, p }) => {
    const project = p.id;
    await client.call('model.set', {
      project,
      key: 'm',
      revision: 0,
      provider: 'go',
      model: 'deepseek-v4.1-flash',
      endpoint: 'https://opencode.ai/inference/go/openai/v1',
      tokens: 20000,
      cost: 100000,
      rate: 1,
    });
    const session = await p.conversations.create({ title: 'test' });
    const r = await session.submit({ mode: 'ask', text: 'synthetic', requestKey: 'ask' });
    expect((await r.result()).state).toBe('approval');
    const [a] = await p.approvals();
    expect(a?.scope.prompt).toBe('synthetic');
    await expect(p.decide(r.id, 2, 'reject')).rejects.toThrow('CONFLICT');
    expect(await p.decide(r.id, 1, 'reject', 'd')).toMatchObject({ state: 'cancelled' });
    await expect(p.decide(r.id, 1, 'approve', 'other')).rejects.toThrow('CONFLICT');
    expect((await client.call('usage.get', { project })).requests).toBe(0);
  }));
test('project scope, physical replacement and workspace digest protect reads', () =>
  lab(async ({ client, p, path }) => {
    const project = p.id;
    const child = await p.conversations.create({ title: 'A' });
    const nested = join(path, 'sub');
    mkdirSync(nested);
    await expect(client.projects.open({ path: nested })).rejects.toThrow('CONFLICT');
    const other = join(path, '..', 'sibling');
    mkdirSync(other);
    const b = await client.projects.open({ path: other });
    await expect(b.conversations.open(child.id)).rejects.toThrow('DENIED');
    writeFileSync(join(path, 'file.md'), 'hello');
    writeFileSync(join(path, '.env'), 'do not send');
    expect(await client.call('workspace.scan', { project })).toMatchObject({ files: 1, skipped: 1 });
    const [file] = (await client.call('workspace.list', { project, after: 0 })) as {
      digest: string;
      file: string;
    }[];
    if (!file) throw Error('item');
    expect(
      await client.call('workspace.read', { project, file: 'file.md', digest: file.digest }),
    ).toMatchObject({ text: 'hello' });
    writeFileSync(join(path, 'file.md'), 'changed');
    await expect(
      client.call('workspace.read', { project, file: file.file, digest: file.digest }),
    ).rejects.toThrow('CONFLICT');
    renameSync(path, path + '-old');
    mkdirSync(path);
    await expect(p.status()).rejects.toThrow('CONFLICT');
  }));
test('unavailable execution never creates a host process fallback', () =>
  lab(async ({ p }) => {
    const session = await p.conversations.create({ title: 'test' });
    const r = await session.submit({ mode: 'build', text: 'compile', requestKey: 'build' });
    expect(await r.result()).toMatchObject({ state: 'failed', reason: 'UNAVAILABLE' });
  }));
test('queued controls are independent of another client and cannot reuse approval after revocation', () =>
  lab(async ({ client, p, root }) => {
    const project = p.id;
    const model = {
      project,
      key: 'local-go',
      revision: 0,
      provider: 'go' as const,
      model: 'deepseek-v4.1-flash',
      endpoint: 'https://opencode.ai/inference/go/openai/v1',
      tokens: 50000,
      cost: 100000,
      rate: 1,
    };
    await client.call('model.set', model);
    const c = await p.conversations.create({ title: 'queue' });
    const a = await c.submit({ mode: 'ask', requestKey: 'a', text: 'first' });
    expect((await a.result()).state).toBe('approval');
    const b = await c.submit({ mode: 'ask', requestKey: 'b', text: 'second' });
    expect((await b.control('pause', 1)).state).toBe('paused');
    await expect(client.call('model.set', { ...model, revision: 1, key: 'other' })).rejects.toThrow(
      'CONFLICT',
    );
    await expect(
      configureProjectModel(
        p,
        {
          provider: model.provider,
          model: model.model,
          endpoint: model.endpoint,
          revision: 1,
          key: 'pending-configuration',
          cost: 0,
        },
        root,
      ),
    ).rejects.toThrow('CONFLICT');
    const other = await connect({ root, start: false });
    try {
      const next = await other.projects.open({ path: p.info.path });
      await expect(next.run(b.id).control('resume', 1)).rejects.toThrow('CONFLICT');
      await a.control('cancel', (await a.status()).revision);
      expect((await next.run(b.id).control('resume', 2)).state).toBe('queued');
      expect((await b.result()).state).toBe('approval');
      await next.trust(false);
      expect((await b.status()).state).toBe('cancelled');
      expect(await p.approvals()).toEqual([]);
      await expect(next.decide(b.id, 1, 'approve')).rejects.toThrow();
      expect((await client.call('usage.get', { project })).requests).toBe(0);
    } finally {
      other.close();
    }
  }));

test('independent conversations run concurrently while FIFO, cancellation and uncertain usage are isolated', () =>
  lab(async ({ client, p }) => {
    const observed = Promise.withResolvers<void>();
    const model = await serve((req, res) => {
      if (JSON.stringify(req.messages).includes('hold.this.request')) {
        observed.resolve();
        return;
      }
      sse(res, answer('independent'));
    });
    try {
      const project = p.id;
      await client.call('model.set', {
        project,
        provider: 'local',
        endpoint: model.base,
        model: 'local',
        rate: 1000000,
        cost: 100000,
        tokens: 50000,
        key: 'setup',
        revision: 0,
      });
      const slow = await p.conversations.create({ title: 'slow' });
      const other = await p.conversations.create({ title: 'other' });
      const first = await slow.submit({ mode: 'ask', text: 'hold.this.request', requestKey: 'first' });
      await observed.promise;
      const following = await slow.submit({ mode: 'ask', text: 'follow up', requestKey: 'follow' });
      const fast = await other.submit({ mode: 'plan', text: 'independent', requestKey: 'parallel' });
      expect(await fast.result(AbortSignal.timeout(3500))).toMatchObject({
        state: 'completed',
        answer: 'independent',
      });
      expect((await following.status()).state).toBe('queued');
      expect(model.seen).toHaveLength(2);
      expect(JSON.stringify(model.seen[1])).not.toContain('hold.this.request');
      expect((await client.call('usage.get', { project })).reserved).toBe(16384);
      expect((await first.control('cancel', (await first.status()).revision)).state).toBe('cancelled');
      expect((await following.result(AbortSignal.timeout(3500))).state).toBe('completed');
      expect(await client.call('usage.get', { project })).toMatchObject({
        requests: 3,
        unknown: 16384,
        reserved: 0,
      });
      expect(model.seen).toHaveLength(3);
    } finally {
      model.close();
    }
  }));
test('workspace observations are fenced by physical identity even when replacement bytes match', () =>
  lab(async ({ path, p, client }) => {
    const project = p.id;
    const source = join(path, 'one.md');
    writeFileSync(source, 'same');
    const scan = () => client.call('workspace.scan', { project });
    await scan();
    const [item] = (await client.call('workspace.list', { project, after: 0 })) as {
      digest: string;
      file: string;
    }[];
    if (!item) throw Error('missing');
    const read = () => client.call('workspace.read', { project, digest: item.digest, file: item.file });
    renameSync(source, join(path, 'moved.md'));
    writeFileSync(source, 'same');
    await expect(read()).rejects.toThrow('CONFLICT');
    await scan();
    expect(await read()).toMatchObject({ text: 'same' });
    const alias = join(path, 'link.md');
    linkSync(source, alias);
    await expect(read()).rejects.toThrow('DENIED');
    await expect(scan()).rejects.toThrow('DENIED');
    unlinkSync(alias);
    await scan();
    expect(await read()).toMatchObject({ text: 'same' });
  }));

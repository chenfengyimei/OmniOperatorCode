import { randomUUID } from 'node:crypto';
import { startDaemon } from '@omnioperator/product-daemon';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import {
  boardPages,
  envelope,
  threadPage,
  turnPoint,
  type WorkbenchRequest,
} from '@omnioperator/wb-contracts';
import { expect, test } from 'vitest';
import { lab } from '../product/fixture.js';
import { answer } from '../runtime/fixtures.js';
import { serve, sse } from '../runtime/http.js';

type Body = WorkbenchRequest['params']['body'];
const window = { after: 0, watermark: 0 };
const list = { action: 'overview', ...window, scope: 'interruptions' } as const;

test('WB 1.10 adds read-only interruption pages and rejects invented partial results', () => {
  const base = {
    version: '1.10.0',
    build: 'a'.repeat(64),
    instance: randomUUID(),
    connection: randomUUID(),
    request: randomUUID(),
    activity: false,
    body: list,
  };
  expect(envelope(base)).toEqual(base);
  expect(() => envelope({ ...base, version: '1.9.0' })).toThrow('INVALID');
  const view = {
    project: randomUUID(),
    trust: 1,
    generation: 1,
    cursor: 5,
    session: randomUUID(),
    run: randomUUID(),
    mode: 'ask',
    state: 'review',
    revision: 3,
    ordinal: 0,
    partial: 'text',
    model: 'fixture',
    usage: 'unknown',
  };
  expect(turnPoint(view)).toEqual(view);
  for (const unsafe of [
    { state: 'completed' },
    { mode: 'build' },
    { ordinal: -1 },
    { key: 'hidden' },
    { partial: 'x'.repeat(32769) },
  ])
    expect(() => turnPoint({ ...view, ...unsafe })).toThrow('INVALID');
});

test('WB08: interrupted and unmetered replies have distinct checkpoints, survive restart, and never count as approvals', () =>
  lab(async ({ client, root, p, stop }) => {
    const provider = await serve((req, res) => {
      const prompt = JSON.stringify(req.messages);
      if (prompt?.includes('probe.quota')) {
        res
          .writeHead(429)
          .end(JSON.stringify({ error: { type: 'insufficient_quota', message: 'untrusted-provider-body' } }));
      } else if (prompt?.includes('probe.partial')) {
        sse(res, [{ kind: 'text', text: '断点之前的文字。' }]);
      } else if (prompt?.includes('probe.no.meter')) {
        sse(
          res,
          answer('完整的回复。').filter((f) => f.kind !== 'usage'),
        );
      } else sse(res, answer('正常回复。'));
    });
    try {
      const project = p.id,
        trust = p.info.revision;
      await client.call('model.set', {
        project,
        provider: 'local',
        endpoint: provider.base,
        model: 'local',
        rate: 1000000,
        cost: 1000000,
        tokens: 1000000,
        key: 'setup',
        revision: 0,
      });
      const a = await p.conversations.create({ title: 'same title' });
      const b = await p.conversations.create({ title: 'same title' });
      const call = (body: Body, generation = 0) => workbench({ project, trust, generation, body }, root);
      const open = async () => {
        const { generation } = (await call({ action: 'open' })) as { generation: number };
        return (body: Body) => call(body, generation);
      };
      const read = await open();
      const send = async (text: string, mode: 'ask' | 'plan' = 'ask', c = a) =>
        (await c.submit({ mode, text, requestKey: randomUUID() })).result(AbortSignal.timeout(5000));
      const quota = await send('probe.quota');
      expect(quota).toMatchObject({ state: 'failed', reason: 'MODEL_QUOTA' });
      expect(JSON.stringify(quota)).not.toContain('untrusted-provider-body');
      const interrupted = await send('probe.partial', 'plan');
      expect(interrupted).toMatchObject({ state: 'review', reason: 'MODEL_INTERRUPTED' });
      const unmetered = await send('probe.no.meter', 'ask', b);
      expect(unmetered).toMatchObject({ state: 'completed', answer: '完整的回复。' });
      const good = await send('follow up');
      expect(good.state).toBe('completed');
      expect(JSON.stringify(provider.seen.at(-1))).not.toContain('断点之前的文字');
      const point = { action: 'turnPoint', session: a.id, run: interrupted.id } as const;
      await expect(read({ ...point, session: b.id })).rejects.toThrow('DENIED');
      const verify = async (query: typeof read) => {
        const attention = boardPages.overview(
          await query({ action: 'overview', ...window, scope: 'attention' }),
        );
        expect(attention).toMatchObject({ pending: 0, running: 0, total: 0, items: [] });
        const records = boardPages.overview(await query(list));
        expect(records.items.map((row) => row.run)).toEqual([unmetered.id, interrupted.id, quota.id]);
        expect(JSON.stringify(records)).not.toContain('断点之前');
        expect(turnPoint(await query(point))).toMatchObject({
          ordinal: 1,
          mode: 'plan',
          partial: '断点之前的文字。',
          usage: 'unknown',
          model: 'local',
          state: 'review',
        });
        expect(turnPoint(await query({ ...point, run: quota.id }))).toMatchObject({
          ordinal: 0,
          partial: '',
          usage: 'settled',
        });
        expect(turnPoint(await query({ ...point, session: b.id, run: unmetered.id }))).toMatchObject({
          ordinal: 0,
          usage: 'unknown',
          partial: '',
          state: 'completed',
        });
        expect(
          threadPage(await query({ action: 'thread', session: a.id, ...window })).items[1],
        ).toMatchObject({ id: interrupted.id, review: false, input: 'probe.partial', answer: '' });
        expect(await client.call('usage.get', { project })).toMatchObject({
          unknown: 32768,
          reserved: 0,
          requests: 4,
        });
        expect(provider.seen).toHaveLength(4);
      };
      await verify(read);
      await stop();
      const daemon = await startDaemon(root);
      try {
        await expect(read(point)).rejects.toThrow('CONFLICT');
        const reopened = await open();
        await verify(reopened);
        await p.trust(false);
        await expect(reopened(point)).rejects.toThrow('DENIED');
      } finally {
        await daemon.close();
      }
    } finally {
      provider.close();
    }
  }));

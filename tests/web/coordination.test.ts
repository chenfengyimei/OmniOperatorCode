import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { lab, localModel } from '../product/fixture.js';
import { webEditor } from './editor.js';

test(
  'N190 WF27 stale mandates cannot dispatch or accept a stop proof supplied by a page',
  () =>
    lab(async ({ client, p, path, root }) => {
      const editor = await webEditor(root, path);
      const model = await localModel(client, p);
      try {
        const session = await p.conversations.create({ title: 'Shared interface' });
        const send = editor.send;
        const schedule = { action: 'ar.intervene', session: session.id, kinds: ['takeover'] };
        for (const extra of [
          { stopped: true },
          { assignment: randomUUID() },
          { run: randomUUID() },
          { generation: 2 },
          { revoked: true },
          { role: 'developer' },
          { effectsSettled: true },
        ]) {
          await expect(send({ ...schedule, key: randomUUID(), ...extra })).rejects.toThrow('INVALID');
        }
        expect(await send({ action: 'ar.pending', session: session.id })).toMatchObject({ value: null });
        for (const id of ['a', 'b']) {
          await send({ action: 'ar.subject', kind: 'workstream', key: randomUUID(), id });
        }
        const dup = randomUUID();
        await expect(send({ action: 'ar.subject', kind: 'workstream', key: dup, id: 'a' })).rejects.toThrow(
          'CONFLICT',
        );
        expect(await send({ action: 'lookup', intent: dup })).toMatchObject({
          intent: { state: 'declined', reason: 'CONFLICT' },
        });
        const rel = await send({
          action: 'ar.propose',
          key: randomUUID(),
          source: 'a',
          target: 'b',
          types: ['review'],
          direction: 'forward',
          topics: [],
          contracts: [],
          obligations: [],
          until: 4000000000000,
        });
        const { id } = rel['value'] as { id: string };
        const step = (action: string, revision: number) => send({ action, revision, id, key: randomUUID() });
        await step('ar.activate', 1);
        const original = { ...schedule, key: randomUUID(), subject: 'b', relation: id, revision: 3 };
        await send(original);
        await step('ar.suspend', 3);
        await step('ar.resume', 4);
        await expect(step('ar.close', 3)).rejects.toThrow('CONFLICT');
        expect(await send({ action: 'ar.relationship', id })).toMatchObject({
          value: { revision: 5, state: 'active' },
        });
        const run = await session.submit({
          mode: 'build',
          text: 'Must not reach the model',
          requestKey: randomUUID(),
        });
        expect(await run.result(AbortSignal.timeout(6000))).toMatchObject({
          state: 'failed',
          reason: 'CONFLICT',
        });
        expect(await send(original)).toMatchObject({ duplicate: true });
        await expect(send({ ...original, revision: 5 })).rejects.toThrow('CONFLICT');
        expect(await send({ action: 'lookup', intent: original.key })).toMatchObject({
          intent: { state: 'accepted', action: 'ar.intervene' },
        });
        expect(await send({ action: 'ar.pending', session: session.id })).toMatchObject({ value: null });
        expect(await p.approvals()).toEqual([]);
        expect(await client.call('workers.list', { project: p.id })).toEqual([]);
        expect(model.received).toEqual([]);
      } finally {
        model.close();
        await editor.close();
      }
    }),
  20000,
);

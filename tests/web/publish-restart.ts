// E15. The editor loses the host's successful reply before doing a lookup.
// Each recovery starts its own daemon, project host, gateway and read-only page.
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { startDaemon } from '@omnioperator/product-daemon';
import { type Client, connect } from '@omnioperator/product-sdk';
import type { Collaboration } from '@omnioperator/product-sdk/collaboration-v1';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { expect } from 'vitest';
import type { lab } from '../product/fixture.js';
import { browserEditor } from './forms.js';

type Context = Parameters<Parameters<typeof lab>[0]>[0];
type Editor = Awaited<ReturnType<typeof browserEditor>>;

export async function recoverPublication(ctx: Context, agreement: Record<string, unknown>, until: number) {
  const { root, path, p } = ctx;
  const project = p.id;
  const trust = p.info.revision;
  const act = (editor: Editor, action: Collaboration['action'], data: Collaboration['data'] = {}) =>
    editor.submit({ action, data, key: randomUUID(), trust });
  const publisher = await browserEditor(root, path, 'interrupt');
  let original: string;
  let change: { id: string; fingerprint: string; candidate: { digest: string } };
  try {
    for (const id of ['a', 'b']) await act(publisher, 'subject', { id });
    change = (await act(publisher, 'change', { agreement, until })) as typeof change;
    const key = await act(publisher, 'publish', { id: change.id, fingerprint: change.fingerprint });
    if (typeof key !== 'string' || !key) throw Error('Missing original publication');
    original = key;
  } finally {
    await publisher.close();
  }
  const source = publisher.observation();
  expect(source.writes).toEqual(['ar.subject', 'ar.subject', 'ar.change', 'ar.publish']);
  expect(source.lookups).toBe(0);
  async function sample(client: Client) {
    const { generation } = (await workbench(
      { project, trust, generation: 0, body: { action: 'open' } },
      root,
    )) as { generation: number };
    const { cursor, more, events } = await client.call('events.list', { project, after: 0 });
    expect(more).toBe(false);
    const publications = events.filter((e) => e.kind === 'collaboration.publish').length;
    expect(publications).toBe(1);
    const usage = await client.call('usage.get', { project });
    expect([usage.requests, usage.reserved, usage.unknown]).toEqual([0, 0, 0]);
    return { generation, cursor, publications, modelRequests: usage.requests };
  }
  const before = await sample(ctx.client);
  ctx.client.close();
  await ctx.stop();
  const readings = [];
  let previous: unknown;
  for (const round of [1, 2]) {
    const daemon = await startDaemon(root);
    try {
      const client = await connect({ root, start: false });
      try {
        const restored = await client.projects.open({ path });
        expect(restored.id === project && restored.info.trusted && restored.info.revision === trust).toBe(
          true,
        );
        const editor = await browserEditor(root, path, 'recover');
        try {
          const intent = (await editor.recover(original)) as {
            key: string;
            action: string;
            trust: number;
            state: string;
            hash: string;
          };
          expect(intent.key === original).toBe(true);
          expect(intent).toMatchObject({ action: 'ar.publish', state: 'accepted', trust });
          expect(/^[a-f0-9]{64}$/.test(intent.hash)).toBe(true);
          const changes = (await act(editor, 'changes')) as {
            id: string;
            candidate: { digest: string };
            state: string;
          }[];
          const contract = (await act(editor, 'contract', {
            id: agreement['id'],
            version: agreement['version'],
          })) as { digest: string; version: string };
          expect(contract.version).toBe(agreement['version']);
          expect(contract.digest === change.candidate.digest).toBe(true);
          expect(changes).toHaveLength(1);
          expect(changes[0]).toMatchObject({
            id: change.id,
            state: 'published',
            candidate: { digest: contract.digest },
          });
          const records = { intent, changes, contract };
          if (round === 1) previous = records;
          else expect(records).toEqual(previous);
        } finally {
          await editor.close();
        }
        const observed = editor.observation();
        expect(observed.writes).toEqual([]);
        expect(observed.lookups).toBe(1);
        const state = await sample(client);
        expect(state.generation).toBe(before.generation + round);
        expect(state.cursor).toBe(before.cursor);
        readings.push({ ...state, ...observed, changes: 1, version: agreement['version'] });
      } finally {
        client.close();
      }
    } finally {
      await daemon.close();
    }
  }
  const result = process.env['OMNI_WEB_FORMS_RESULT'];
  if (result) writeFileSync(result, JSON.stringify({ before, source, readings }), { flag: 'wx' });
}

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { startDaemon } from '@omnioperator/product-daemon';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { digest, openJournal } from '@omnioperator/product-store';
import type {
  MergedHistory,
  SessionDirectory,
  WebCommand,
  WorkbenchRequest,
} from '@omnioperator/wb-contracts';
import { expect, test } from 'vitest';
import { lab } from '../product/fixture.js';

test('WB08 groups are independent of source, archive, recovery and chronological merged history', () =>
  lab(async ({ root, p, stop }) => {
    const trust = p.info.revision;
    const project = p.id;
    const a = await p.conversations.create({ title: 'First' });
    const b = await p.conversations.create({ title: 'Second' });
    const third = await p.conversations.create({ title: 'More' });
    const direct = await p.conversations.create({ title: 'Work' });
    const busy = await p.conversations.create({ title: 'Active' });
    await stop();
    const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
    const workerId = randomUUID(),
      run = randomUUID();
    db.atomic(() => {
      for (const session of [a.id, b.id, third.id, busy.id])
        db.put('session-family', session, { trust, family: 'super' });
      db.put('session-family', direct.id, { trust, family: 'direct' });
      for (let i = 0; i < 305; i++) {
        const id = i === 0 ? run : randomUUID();
        const session = i === 304 ? busy.id : i % 2 ? a.id : b.id;
        const base = { project, session, key: randomUUID(), mode: i === 0 ? 'build' : 'ask' };
        db.put('binding', id, { trust: i === 303 ? trust + 1 : trust, model: 0 });
        db.put('input', id, { ...base, text: 'input ' + i });
        db.put('run', id, {
          ...base,
          id,
          state: i === 304 ? 'paused' : 'completed',
          created: 1000 + i,
          revision: 2,
          answer: 'answer ' + i,
        });
        if (i === 302) db.put('recheck', id, { run, trust });
        if (i === 0) db.event({ session, subject: id, run: id, kind: 'run.completed', revision: 2 });
      }
      const roster = {
        project,
        trust,
        session: b.id,
        run,
        members: [{ workerId, module: 'frontend', files: ['src/view.ts'] }],
      };
      db.put('worker-roster', run, { roster, seal: digest(roster) });
      const payload = {
        project,
        run,
        developer: { assignment: null, report: null },
        reviewer: null,
        calls: [],
      };
      db.put('worker-thread', run, { payload, seal: digest(payload) });
    });
    db.close();
    let daemon = await startDaemon(root);
    try {
      let generation = 0;
      const send = <T = unknown>(body: WorkbenchRequest['params']['body']) =>
        workbench({ project, trust, generation, body }, root) as Promise<T>;
      const connect = async () => {
        generation = 0;
        generation = (await send<{ generation: number }>({ action: 'open' })).generation;
      };
      await connect();
      const read = () => send<SessionDirectory>({ action: 'sessionDirectory', after: 0, watermark: 0 });
      const first = await read();
      const w = first.workers[0];
      if (!w) throw Error('No Worker');
      expect(first.workers).toHaveLength(1);
      expect(w).toMatchObject({ workerId, run, session: b.id, group: b.id, linked: null, recycled: false });
      type Update = Extract<WebCommand, { action: 'organizeSessions' }>['update'];
      const edit = (revision: number, update: Update) =>
        send({ action: 'organizeSessions', key: randomUUID(), revision, update });
      await edit(0, { kind: 'group', worker: w.id, group: a.id, before: null });
      await expect(edit(0, { kind: 'recycle', worker: w.id, recycled: true })).rejects.toThrow('CONFLICT');
      await expect(edit(1, { kind: 'group', worker: w.id, group: direct.id, before: null })).rejects.toThrow(
        'DENIED',
      );
      await edit(1, { kind: 'collapse', session: a.id, collapsed: true });
      await edit(2, { kind: 'lifetime', worker: w.id, lifetime: 'short' });
      await edit(3, { kind: 'recycle', worker: w.id, recycled: true });
      await daemon.close();
      daemon = await startDaemon(root);
      await connect();
      expect((await read()).workers[0]).toMatchObject({
        workerId,
        run,
        session: b.id,
        group: a.id,
        recycled: true,
        lifetime: 'short',
      });
      await edit(4, { kind: 'recycle', worker: w.id, recycled: false });
      const change = (session: string, state: 'archive' | 'resume' | 'clear', revision: number) =>
        send({ action: 'change', session, state, revision, key: randomUUID() });
      await change(a.id, 'archive', 1);
      expect((await read()).workers[0]?.group).toBeNull();
      await change(a.id, 'resume', 2);
      const merge = {
        action: 'mergeSessions',
        key: randomUUID(),
        title: 'Combined',
        session: a.id,
        revision: 3,
        other: b.id,
        otherRevision: 1,
      } as const;
      for (const [id, code] of [
        [a.id, 'INVALID'],
        [busy.id, 'CONFLICT'],
        [direct.id, 'DENIED'],
      ] as const)
        await expect(send({ ...merge, key: randomUUID(), other: id })).rejects.toThrow(code);
      const joined = await send<{ id: string }>(merge);
      expect(await send(merge)).toMatchObject({ id: joined.id, duplicate: true });
      expect((await read()).workers[0]).toMatchObject({ group: joined.id, session: b.id, run });
      const history = (session: string, after = 0, watermark = 0) =>
        send<MergedHistory>({ action: 'mergedHistory', session, after, watermark });
      let page = await history(joined.id);
      expect(page.total).toBe(604);
      expect(page.items[0]).toMatchObject({ run, role: 'assistant', text: 'answer 0' });
      const items = [...page.items];
      while (page.next !== null) {
        page = await history(joined.id, page.next, page.cursor);
        items.push(...page.items);
      }
      expect(items).toHaveLength(604);
      expect(items.at(-1)?.text).toBe('input 0');
      expect(new Set(items.map((r) => r.run + r.role)).size).toBe(604);
      expect(items.map((r) => r.at)).toEqual(items.map((r) => r.at).sort((x, y) => y - x));
      expect(await send({ action: 'thread', session: joined.id, after: 0, watermark: 0 })).toMatchObject({
        family: 'super',
        items: [],
      });
      const nested = await send<{ id: string }>({
        ...merge,
        session: joined.id,
        other: third.id,
        revision: 1,
        key: randomUUID(),
      });
      expect((await history(nested.id)).total).toBe(604);
      await change(a.id, 'clear', 4);
      const redacted = await history(nested.id);
      expect(redacted.items.length).toBeGreaterThan(0);
      expect(redacted.items.every((item) => item.session === b.id)).toBe(true);
      await expect(history(nested.id, 16, page.cursor)).rejects.toThrow('CONFLICT');
    } finally {
      await daemon.close();
    }
  }));

import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { threadPage49, type ThreadPage } from '@omnioperator/wb-contracts';
import { startWeb } from '@omnioperator/web-gateway';
import { browserAssets, signedPage } from './signed-page.js';
import { expect, test } from 'vitest';
import { lab } from '../product/fixture.js';
import { serve } from '../runtime/http.js';
import { local, open, syntheticEngine } from './settings-fixture.js';

test(
  'an uncapped project accepts 1,024 pending runs, preserves their order and allows idempotent replay at capacity',
  () =>
    lab(async ({ client, p, root, stop }) => {
      const ready = Promise.withResolvers<void>();
      const model = await serve(() => ready.resolve());
      try {
        const call = await open(root, p.id, p.info.revision);
        await call({ ...local(), port: Number(new URL(model.base).port) });
        expect(await call({ action: 'modelScope' })).toMatchObject({ model: { tokens: 0, cost: 0 } });
        const c = await p.conversations.create({ title: 'long queue' });
        const send = (index: number) =>
          c.submit({ mode: 'ask', text: 'message ' + index, requestKey: 'queued-' + index });
        const ids = [(await send(0)).id];
        await ready.promise;
        for (let i = 1; i < 1024; i++) ids.push((await send(i)).id);
        await expect(send(1024)).rejects.toThrow('BUDGET');
        expect((await send(64)).id).toBe(ids[64]);
        const rows = await client.call('runs.list', { project: p.id, session: c.id });
        expect(rows.map((r) => r.id)).toEqual(ids);
        expect(rows[0]?.state).toBe('running');
        expect(rows.slice(1).every((r) => r.state === 'queued')).toBe(true);
        const last = rows.at(-1);
        if (!last) throw Error('missing tail');
        await p.run(last.id).control('cancel', last.revision);
        expect(await (await send(1024)).status()).toMatchObject({ state: 'queued' });
        expect(model.seen).toHaveLength(1);
      } finally {
        await stop();
        model.close();
      }
    }),
  60_000,
);

test(
  'signed Work queues keep all rows, retrieve long Unicode input and reject stale moves across WB versions',
  () =>
    lab(async ({ root, path, p }) => {
      const call = await open(root, p.id, p.info.revision);
      const status = () => call<{ state: string; stamp: string }>({ action: 'buildDefaults' });
      if ((await status()).state === 'unsupported') return;
      const guest = path + '-guest';
      const assets = path + '-web';
      mkdirSync(guest, { mode: 0o700 });
      mkdirSync(assets);
      browserAssets(assets);
      syntheticEngine(root, guest);
      await call(local());
      writeFileSync(join(path, 'main.js'), 'export default 42;');
      await call({ action: 'scan', key: randomUUID() });
      await call({ action: 'prepareBuild', stamp: (await status()).stamp, key: randomUUID() });
      const { id: session } = await p.conversations.create({ title: 'Direct work' });
      const submit = (text: string) =>
        call<{ id: string }>({
          action: 'submit',
          key: randomUUID(),
          mode: 'work',
          family: 'direct',
          session,
          revision: 1,
          binding: { revision: 1 },
          saveToProject: 0,
          text,
        });
      const active = await submit('修改 main.js，导出 43');
      expect(await p.run(active.id).result(AbortSignal.timeout(5000))).toMatchObject({ state: 'approval' });
      const host = await startWeb({ root, assets });
      try {
        const reg = await host.register(path);
        const page = await signedPage(host, path, () => '', 'direct', reg, '1.49.0');
        const old = await signedPage(host, path, () => '', 'direct', reg, '1.48.0');
        const head = { action: 'thread', session, after: 0, watermark: 0 } as const;
        const input = (index: number) => '🌳'.repeat(600) + '任务' + index;
        const ids: string[] = [];
        for (let i = 0; i < 1023; i++) {
          const item = await submit(input(i));
          ids.push(item.id);
          if (i === 63) {
            const previous = await old.call(head);
            expect(previous.ok).toBe(true);
            expect(threadPage49(previous.result).queue).toHaveLength(64);
          }
          if (i === 64) expect(await old.call(head)).toMatchObject({ ok: false, error: 'VERSION' });
        }
        await expect(submit('too many')).rejects.toThrow('BUDGET');
        const current = threadPage49((await page.call(head)).result);
        const rows = current.queue ?? [];
        expect(rows.map((row) => row.id)).toEqual(ids);
        expect(rows.every((row) => row.truncated && row.text.isWellFormed())).toBe(true);
        const first = rows[0],
          last = rows.at(-1);
        if (!first || !last) throw Error('no queue');
        const detail = await call<ThreadPage>({
          ...head,
          after: current.total - 2,
          watermark: current.cursor,
        });
        expect(detail.items[0]).toMatchObject({ id: first.id, input: input(0) });
        expect(detail.items[0]?.input.startsWith(first.text)).toBe(true);
        const move = {
          action: 'moveMessage',
          key: randomUUID(),
          session,
          run: last.id,
          revision: last.revision,
          over: first.id,
          order: rows.map(({ id, revision }) => ({ id, revision })),
        } as const;
        expect(await page.call(move)).toMatchObject({ ok: true, result: { id: last.id, revision: 2 } });
        expect(await page.call(move)).toMatchObject({ ok: true, result: { duplicate: true } });
        expect(await page.call({ ...move, key: randomUUID() })).toMatchObject({
          ok: false,
          error: 'CONFLICT',
        });
        const moved = threadPage49((await page.call(head)).result);
        expect(moved.queue?.map((r) => r.id)).toEqual([last.id, ...ids.slice(0, -1)]);
        expect(
          await page.call({
            action: 'routeMessage',
            key: randomUUID(),
            session,
            run: last.id,
            revision: 2,
            target: active.id,
            mode: 'remove',
          }),
        ).toMatchObject({ ok: true });
        expect((await call<ThreadPage>(head)).queue?.map((r) => r.id)).toEqual(ids.slice(0, -1));
      } finally {
        await host.close();
      }
    }),
  60_000,
);

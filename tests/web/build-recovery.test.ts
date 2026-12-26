import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ProductRun } from '@omnioperator/pd-contracts';
import { startDaemon } from '@omnioperator/product-daemon';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { openJournal } from '@omnioperator/product-store';
import type { ThreadPage, WorkbenchRequest } from '@omnioperator/wb-contracts';
import { expect, test } from 'vitest';
import { lab } from '../product/fixture.js';

function reviewRun(project: string): ProductRun {
  return {
    id: randomUUID(),
    project,
    session: randomUUID(),
    state: 'review',
    mode: 'build',
    revision: 2,
    key: randomUUID(),
    created: Date.now(),
    reason: 'BRIDGE_LOST',
  };
}

async function open(root: string, project: string, trust: number) {
  const { generation } = (await workbench(
    { project, trust, generation: 0, body: { action: 'open' } },
    root,
  )) as { generation: number };
  return <T = { busy: boolean; engine: string }>(body: WorkbenchRequest['params']['body']) =>
    workbench({ project, trust, generation, body }, root) as Promise<T>;
}

test.each(['BRIDGE_LOST', 'REQUEST_LIMIT'])(
  'a settled bridge loss without host evidence preserves %s',
  (reason) =>
    lab(async ({ root, p, stop }) => {
      const conversation = await p.conversations.create({ title: 'Lost receipt' });
      await stop();
      const run = { ...reviewRun(p.id), session: conversation.id, reason };
      const db = openJournal(join(root, 'projects', p.id, 'product.sqlite'), p.id);
      db.atomic(() => {
        db.put('run', run.id, run);
        db.put('binding', run.id, { trust: p.info.revision, model: 0 });
        db.put('input', run.id, {
          project: p.id,
          key: run.key,
          session: run.session,
          mode: 'build',
          text: '修改首页',
        });
        db.put('bridge-intent', run.id, { binding: 'binding' });
        db.put('bridge-lost', run.id, { binding: 'binding' });
        db.put('charge', run.id, { state: 'settled' });
      });
      db.close();

      const daemon = await startDaemon(root);
      try {
        const call = await open(root, p.id, p.info.revision);
        const options = await call({ action: 'buildOptions' });
        expect(options.busy).toBe(false);
        expect(options.engine).toBeDefined();
        const thread = await call<ThreadPage>({
          action: 'thread',
          session: run.session,
          after: 0,
          watermark: 0,
        });
        expect(thread.items[0]).toMatchObject({ state: 'failed', reason, review: false });
        expect(thread.items[0]?.answer).toContain('没有收到可验证的修改或测试结果');
        expect(await call({ action: 'workerThread', session: run.session, run: run.id })).toMatchObject({
          state: 'failed',
          operations: [],
          files: [],
        });
        expect(
          await call({ action: 'overview', session: run.session, run: run.id, after: 0, watermark: 0 }),
        ).toMatchObject({
          items: [{ state: 'failed', attention: null, block: null }],
        });
        expect(await p.run(run.id).status()).toMatchObject({ state: 'review', reason });
        expect(await p.checkpoint()).toHaveProperty('unresolved', []);
        expect(await p.inspect()).toHaveProperty('checkpoint', null);
      } finally {
        await daemon.close();
      }
    }),
);

test('host evidence keeps the same review fenced through the public workbench', () =>
  lab(async ({ root, p, stop }) => {
    const conversation = await p.conversations.create({ title: 'Lost receipt' });
    await stop();
    const run = { ...reviewRun(p.id), session: conversation.id };
    const db = openJournal(join(root, 'projects', p.id, 'product.sqlite'), p.id);
    db.atomic(() => {
      db.put('run', run.id, run);
      db.put('binding', run.id, { trust: p.info.revision, model: 0 });
      db.put('input', run.id, {
        project: p.id,
        key: run.key,
        session: run.session,
        mode: 'build',
        text: '修改首页',
      });
      db.put('bridge-intent', run.id, { binding: 'binding' });
      db.put('bridge-lost', run.id, { binding: 'binding' });
      db.put('charge', run.id, { state: 'settled' });
      db.put('execution-evidence', run.id, { proofs: [] });
    });
    db.close();

    const daemon = await startDaemon(root);
    try {
      const call = await open(root, p.id, p.info.revision);
      const options = await call({ action: 'buildOptions' });
      expect(options.busy).toBe(true);
      const thread = await call<ThreadPage>({
        action: 'thread',
        session: run.session,
        after: 0,
        watermark: 0,
      });
      expect(thread.items[0]).toMatchObject({
        state: 'review',
        reason: 'BRIDGE_LOST',
        review: false,
        answer: '',
      });
      expect(
        await call({ action: 'overview', session: run.session, run: run.id, after: 0, watermark: 0 }),
      ).toMatchObject({
        items: [{ state: 'review', attention: 'inspect', block: 'unknown' }],
      });
      expect(await p.checkpoint()).toHaveProperty('unresolved', [run.id]);
      expect(await p.inspect()).toHaveProperty('checkpoint.unresolved', [run.id]);
    } finally {
      await daemon.close();
    }
  }));

test('a failed model call with only a usage hold is a notification, never an approval or a released charge', () =>
  lab(async ({ root, p, stop }) => {
    const session = (await p.conversations.create({ title: 'Provider stopped' })).id;
    await stop();
    const path = join(root, 'projects', p.id, 'product.sqlite');
    const db = openJournal(path, p.id);
    const rejected = randomUUID(),
      limited = randomUUID(),
      executed = randomUUID(),
      mismatch = randomUUID(),
      unknown = randomUUID();
    const ids = [rejected, limited, executed, mismatch, unknown];
    try {
      db.atomic(() => {
        for (const id of ids) {
          db.put('run', id, {
            ...reviewRun(p.id),
            id,
            session,
            state: id === unknown ? 'review' : 'failed',
            reason: id === limited ? 'MODEL_LIMIT' : 'MODEL_REJECTED',
          });
          db.put('binding', id, { trust: p.info.revision, model: 0 });
          db.put('bridge-intent', id, { binding: 'original' });
          db.put('bridge-lost', id, { binding: id === mismatch ? 'other' : 'original' });
          db.put('charge', id, { id, state: 'unknown', requests: 1, tokens: 103, cost: 2 });
        }
        db.put('execution-ref', executed, { id: executed });
      });
    } finally {
      db.close();
    }
    const daemon = await startDaemon(root);
    try {
      const call = await open(root, p.id, p.info.revision);
      for (const run of ids) {
        const query = { action: 'overview', session, run, after: 0, watermark: 0 } as const;
        if (run === rejected || run === limited) {
          expect(await call({ ...query, scope: 'attention' })).toMatchObject({ pending: 0, items: [] });
          expect(await call({ ...query, scope: 'interruptions' })).toMatchObject({
            items: [{ run, state: 'failed', attention: null, block: null }],
          });
        } else {
          expect(await call({ ...query, scope: 'attention' })).toMatchObject({
            pending: 1,
            items: [{ run, attention: 'inspect', block: 'unknown' }],
          });
        }
      }
    } finally {
      await daemon.close();
    }
    const reopened = openJournal(path, p.id);
    try {
      for (const id of ids)
        expect(reopened.get('charge', id)).toMatchObject({ state: 'unknown', tokens: 103, cost: 2 });
    } finally {
      reopened.close();
    }
  }));

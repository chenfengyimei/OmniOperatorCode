import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { startDaemon } from '@omnioperator/product-daemon';
import { openJournal } from '@omnioperator/product-store';
import { request } from '@omnioperator/product-transport';
import { expect, test } from 'vitest';
import { lab } from './fixture.js';

test('inspection keeps receipt channels private and excludes retired grants without changing their seals', () =>
  lab(async ({ root, path, p, client, stop }) => {
    const session = (await p.conversations.create({ title: 'evidence' })).id;
    await stop();
    const file = join(root, 'projects', p.id, 'product.sqlite');
    const db = openJournal(file, p.id);
    const old = db.id();
    const current = db.id();
    const operation = { id: current, key: db.id(), operation: db.id() };
    try {
      db.atomic(() => {
        for (const id of [old, current]) {
          db.put('run', id, {
            project: p.id,
            session,
            key: db.id(),
            mode: 'build',
            state: 'review',
            created: db.now(),
            revision: 3,
            id,
          });
          db.put('binding', id, { trust: p.info.revision - Number(id === old), model: 1 });
        }
        db.put('operation', 'retired', { id: old, key: 'retired', operation: db.id() });
        db.put('operation', operation.key, { ...operation, channel: 'candidate' });
      });
      expect(db.checkpoint().unresolved).toEqual([old, current]);
    } finally {
      db.close();
    }
    const host = await startDaemon(root);
    try {
      const project = await client.projects.open({ path });
      const view = (await project.inspect()) as { operations: unknown[] };
      expect(view.operations).toEqual([operation]);
      expect(view).toMatchObject({ unresolved: [current], checkpoint: null });
      expect(JSON.stringify(view)).not.toContain(old);
      await project.trust(false);
      expect(await project.inspect()).toMatchObject({ operations: [], unresolved: [], checkpoint: null });
      await expect(project.checkpoint()).rejects.toThrow('DENIED');
    } finally {
      await host.close();
    }
    const reopened = openJournal(file, p.id);
    try {
      expect(reopened.get('operation', operation.key)).toEqual({ ...operation, channel: 'candidate' });
      expect(reopened.list('operation')).toHaveLength(2);
    } finally {
      reopened.close();
    }
  }));

test(
  'lost host after request acceptance preserves the original run and reservation across two restarts',
  () =>
    lab(async ({ p, path, root, stop, client }) => {
      const accepted = Promise.withResolvers<void>();
      let requests = 0;
      const server = createServer((req) => {
        requests++;
        req.resume();
        accepted.resolve();
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw Error('address');
        const project = p.id;
        await client.call('model.set', {
          project,
          revision: 0,
          key: 'set',
          provider: 'local',
          model: 'local',
          endpoint: 'http://127.0.0.1:' + address.port + '/v1',
          tokens: 50000,
          rate: 1000000,
          cost: 100000,
        });
        const c = await p.conversations.create({ title: 'crash' });
        await stop();
        // Own a dedicated child, without exposing process handles on the public client.
        const child = fork(resolve('services/daemon/dist/child.js'), [root, JSON.stringify(p.info)], {
          cwd: root,
          silent: true,
          execArgv: [],
          env: process.platform === 'win32' ? { SystemRoot: process.env['SystemRoot'] } : {},
        });
        const exit = once(child, 'exit');
        const input = { mode: 'ask' as const, text: 'synthetic', requestKey: 'same' };
        let id: string;
        try {
          const reply = once(child, 'message', { signal: AbortSignal.timeout(8000) });
          child.send(
            request('runs.submit', {
              project,
              session: c.id,
              mode: input.mode,
              text: input.text,
              key: input.requestKey,
            }),
          );
          const [submitted] = await reply;
          id = submitted.result.id;
          await Promise.race([
            accepted.promise,
            exit.then(() => {
              throw Error('early exit');
            }),
            new Promise((_, reject) => {
              const timer = setTimeout(() => reject(Error('not dispatched')), 8000);
              timer.unref();
              void accepted.promise.then(() => clearTimeout(timer));
            }),
          ]);
        } finally {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          await exit;
        }
        for (let i = 0; i < 2; i++) {
          const host = await startDaemon(root);
          try {
            const q = await client.projects.open({ path });
            const session = await q.conversations.open(c.id);
            const run = await session.submit(input);
            expect(run.id).toBe(id);
            expect((await run.status()).state).toBe('review');
            expect(await q.inspect()).toMatchObject({ unresolved: [id] });
            expect(await client.call('usage.get', { project })).toMatchObject({
              requests: 1,
              reserved: 0,
              unknown: 16384,
            });
            await expect(session.change('clear')).rejects.toThrow('REVIEW');
          } finally {
            await host.close();
          }
        }
        expect(requests).toBe(1);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    }),
  25000,
);

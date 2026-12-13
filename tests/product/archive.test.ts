import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { test, expect } from 'vitest';
import { startDaemon } from '@omnioperator/product-daemon';
import { connect } from '@omnioperator/product-sdk';
import { lab, localModel } from './fixture.js';

test(
  'encrypted recovery imports only archived history and settled usage into a fresh untrusted profile',
  () =>
    lab(async ({ path, root, p, client }) => {
      const m = await localModel(client, p);
      try {
        const c = await p.conversations.create({ title: 'private-title' });
        await (await c.submit({ mode: 'ask', requestKey: 'message', text: 'private-message' })).result();
        const secret = randomBytes(32).toString('hex');
        const archive = join(root, 'history.bin'),
          profile = join(root, 'new-profile');
        const run = (args: string[], pass = secret) =>
          new Promise<number>((done) => {
            const child = execFile(
              process.execPath,
              [resolve('scripts/product-archive.mjs'), ...args],
              {
                env: { ...process.env, OMNICODE_HOME: root },
                timeout: 12000,
              },
              (error) => done(error ? 1 : 0),
            );
            child.stdin?.end(pass);
          });
        const save = ['backup', path, archive],
          restore = ['restore', path, archive, profile];
        expect(await run(save)).toBe(0);
        expect(readFileSync(archive).includes('private-message')).toBe(false);
        expect(await run(save)).toBe(1);
        expect(await run(restore, 'wrong-' + secret)).toBe(1);
        expect(existsSync(profile)).toBe(false);
        const good = readFileSync(archive);
        writeFileSync(archive, good.subarray(0, good.length - 2));
        expect(await run(restore)).toBe(1);
        writeFileSync(archive, good);
        expect(await run(restore)).toBe(0);
        expect(await run(restore)).toBe(1);
        const daemon = await startDaemon(profile);
        try {
          const restored = await connect({ root: profile, start: false });
          const q = await restored.projects.open({ path });
          expect(q.info.trusted).toBe(false);
          expect(q.id).not.toBe(p.id);
          const [row] = await q.conversations.list();
          expect(row?.state).toBe('archived');
          const after = await q.conversations.open(row?.id ?? '');
          expect((await after.get()).history).toEqual((await c.get()).history);
          expect(await restored.call('usage.get', { project: q.id })).toMatchObject({
            requests: 1,
            cost: 21,
            tokens: 21,
          });
          expect(await restored.call('model.get', { project: q.id })).toBeNull();
          expect(await q.approvals()).toEqual([]);
          expect(await restored.call('runs.list', { project: q.id })).toEqual([]);
          expect(m.received).toHaveLength(1);
          restored.close();
        } finally {
          await daemon.close();
        }
      } finally {
        m.close();
      }
    }),
  20000,
);

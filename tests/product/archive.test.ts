import { execFile } from 'node:child_process';
import { randomBytes, createCipheriv, scryptSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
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
        const hook = join(root, 'cut.mjs');
        writeFileSync(
          hook,
          [
            "import fs from 'node:fs'",
            "import {syncBuiltinESMExports} from 'node:module'",
            'const rename=fs.renameSync, write=fs.writeFileSync, cut=process.env.CUT',
            "fs.renameSync=(from,to)=>{if(to===process.argv.at(-1)&&cut==='before')process.exit(86);rename(from,to);if(to===process.argv.at(-1)&&cut==='after')process.exit(87)}",
            "fs.writeFileSync=(file,data,opts)=>{if(cut==='space'&&String(file).includes('.omni-backup-')){write(file,data.subarray(0,3),opts);throw Object.assign(Error('full'),{code:'ENOSPC'})}return write(file,data,opts)}",
            'syncBuiltinESMExports()',
          ].join('\n'),
          { flag: 'wx' },
        );
        const run = (args: string[], pass = secret, cut = '') =>
          new Promise<number>((done) => {
            const child = execFile(
              process.execPath,
              [
                ...(cut ? ['--import', pathToFileURL(hook).href] : []),
                resolve('scripts/product-archive.mjs'),
                ...args,
              ],
              {
                env: { ...process.env, OMNICODE_HOME: root, CUT: cut },
                timeout: 12000,
              },
              (error) => done(error ? Number(error.code) : 0),
            );
            child.stdin?.end(pass);
          });
        const save = ['backup', path, archive],
          restore = ['restore', path, archive, profile];
        expect(await run(save, secret, 'space')).toBe(1);
        expect(existsSync(archive)).toBe(false);
        expect(await run(save)).toBe(0);
        expect(readFileSync(archive).includes('private-message')).toBe(false);
        expect(await run(save)).toBe(1);
        expect(await run(restore, 'wrong-' + secret)).toBe(1);
        expect(existsSync(profile)).toBe(false);
        const good = readFileSync(archive);
        expect(good.subarray(0, 19).toString()).toBe('OMNICODE-HISTORY-2\n');
        const legacy = join(root, 'legacy'),
          modern = join(root, 'converted');
        const magic = Buffer.from('OMNICODE-HISTORY-1\n');
        const data = (await client.call('project.export', { project: p.id })) as Record<string, unknown>;
        const salt = randomBytes(16),
          iv = randomBytes(12);
        const cipher = createCipheriv(
          'aes-256-gcm',
          scryptSync(secret, salt, 32, { N: 65536, r: 8, p: 1, maxmem: 96 * 1024 * 1024 }),
          iv,
        );
        cipher.setAAD(magic);
        const body = Buffer.concat([
          cipher.update(JSON.stringify({ version: 1, identity: p.info.identity, ...data })),
          cipher.final(),
        ]);
        const bytes = Buffer.concat([magic, salt, iv, cipher.getAuthTag(), body]);
        writeFileSync(legacy, bytes);
        const migrate = ['migrate', path, legacy, modern];
        expect(await run(migrate, secret, 'space')).toBe(1);
        expect(existsSync(modern)).toBe(false);
        expect(await run(migrate, secret + 'invalid')).toBe(1);
        expect(await run(migrate)).toBe(0);
        expect(await run(migrate)).toBe(1);
        expect(readFileSync(legacy).equals(bytes)).toBe(true);
        expect(readFileSync(modern).includes('private-message')).toBe(false);
        expect(await run(['restore', path, legacy, profile + '-v1'])).toBe(0);
        expect(await run(['migrate', path, modern, profile + '-v3'])).toBe(1);
        writeFileSync(archive, good.subarray(0, good.length - 2));
        expect(await run(restore)).toBe(1);
        writeFileSync(archive, good);
        restore[2] = modern;
        for (let i = 0; i < 2; i++) {
          expect(await run(restore, secret, 'before')).toBe(86);
          expect(existsSync(profile)).toBe(false);
        }
        expect(await run(restore, secret, 'after')).toBe(87);
        expect(existsSync(profile)).toBe(true);
        expect(await run([...restore.slice(0, -1), profile + '-clean'])).toBe(0);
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
  // The archive matrix starts a new process for every cut and restore.
  // Preserve the 12 s limit on each child, separately from the end-to-end deadline.
  process.platform === 'win32' ? 60000 : 20000,
);

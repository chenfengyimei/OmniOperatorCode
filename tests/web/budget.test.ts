import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startDaemon } from '@omnioperator/product-daemon';
import { projectModel } from '@omnioperator/product-sdk/model-v1';
import { openJournal } from '@omnioperator/product-store';
import type { ModelScope } from '@omnioperator/wb-contracts';
import { expect, test } from 'vitest';
import { lab } from '../product/fixture.js';
import { local, open } from './settings-fixture.js';

test('project allowances default to unlimited, remain independent and survive model changes and restart', () =>
  lab(async ({ root, p, client, stop }) => {
    const call = await open(root, p.id, p.info.revision);
    await call(local());
    const free = { tokens: 0, cost: 0, rate: 1000000 };
    const scope = { action: 'modelScope' } as const;
    const check = async (limits: typeof free) => {
      expect((await call<ModelScope>(scope)).model).toMatchObject(limits);
      for (const command of [{ action: 'usage' }, { action: 'snapshot', after: 0, watermark: 0 }] as const)
        expect(await call(command)).toMatchObject({ model: { tokens: limits.tokens, cost: limits.cost } });
      expect(await projectModel(client, p, root)).toMatchObject(limits);
      if (!limits.tokens || !limits.cost)
        await expect(client.call('model.get', { project: p.id })).rejects.toThrow('VERSION');
    };
    await check(free);
    let previous = free;
    for (const next of [
      free,
      { ...free, tokens: 1000000 },
      { ...free, cost: 1000000 },
      { ...free, tokens: 1000000, cost: 1000000 },
      free,
    ]) {
      const change = { action: 'setBudget', key: randomUUID(), revision: 1, previous, ...next } as const;
      await call(change);
      if (previous !== next) await expect(call({ ...change, key: randomUUID() })).rejects.toThrow('CONFLICT');
      await check(next);
      previous = next;
    }
    await call({ ...local(), revision: 1, model: 'second', name: 'Second' });
    await check(free);
    await stop();
    const daemon = await startDaemon(root);
    try {
      const reopened = await open(root, p.id, p.info.revision);
      expect(await reopened(scope)).toMatchObject({ model: { ...free, model: 'second' } });
    } finally {
      await daemon.close();
    }
  }));

test('untouched legacy project budgets upgrade once, keeping usage and deliberate limits across clients', () =>
  lab(async ({ root, path, p, client, stop }) => {
    const old = { tokens: 1000000, cost: 1000000, rate: 1000000 };
    const free = { ...old, tokens: 0, cost: 0 };
    const projects = new Map([['original', p.info]]);
    for (const suffix of ['shared', 'manual', 'pending', 'rate', 'missing']) {
      const folder = path + '-' + suffix;
      mkdirSync(folder);
      const other = await client.projects.open({ path: folder });
      projects.set(suffix, await other.trust(true));
    }
    const call = await open(root, p.id, p.info.revision);
    await call(local());
    writeFileSync(join(path, 'a.js'), 'export const n = 42;');
    await call({ action: 'scan', key: randomUUID() });
    for (const [name, project] of projects) {
      if (name === 'original' || name === 'missing') continue;
      const inProject = await open(root, project.id, project.revision);
      await inProject({ action: 'modelScope' });
      if (name === 'manual')
        await inProject({ action: 'setBudget', key: randomUUID(), revision: 1, previous: free, ...old });
    }
    await stop();
    const database = (id: string) => openJournal(join(root, 'projects', id, 'product.sqlite'), id);
    const charged = { tokens: 1140000, cost: 1140000, requests: 56 };
    let connection: string | undefined;
    for (const [name, project] of projects) {
      const db = database(project.id);
      try {
        db.atomic(() => {
          // Recreate the on-disk default of an earlier workbench. These
          // projects used either modelConfigure or a shared profile projection.
          if (name === 'original') connection = db.need<string>('settings', 'connection');
          const model =
            name === 'missing'
              ? {
                  project: project.id,
                  provider: 'local',
                  model: 'offline',
                  revision: 1,
                  endpoint: 'http://127.0.0.1:11434/v1',
                }
              : db.need<object>('settings', 'model');
          db.put('settings', 'model', { ...model, ...old, ...(name === 'rate' && { rate: 12345 }) });
          db.put('charge', 'previous', { id: 'previous', state: 'settled', ...charged });
          if (name === 'pending')
            db.put('web-intent', 'unresolved', { action: 'setBudget', state: 'checking', trust: 1 });
          if (name === 'missing') {
            db.put('settings', 'profile', true);
            db.put('settings', 'connection', connection);
          }
        });
      } finally {
        db.close();
      }
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const daemon = await startDaemon(root);
      try {
        for (const [name, project] of projects) {
          const inProject = await open(root, project.id, project.revision);
          const scope = { action: 'modelScope' } as const;
          const initial = await inProject<ModelScope>(scope);
          const expected =
            name === 'rate' ? { ...old, rate: 12345 } : ['original', 'shared'].includes(name) ? free : old;
          expect(initial, name).toMatchObject({
            model: { ...expected, revision: attempt + 1 },
            usage: charged,
          });
          expect(await inProject(scope)).toMatchObject({ model: expected, usage: charged });
          if (name === 'original') {
            const preview = await inProject({ action: 'turnPreview', mode: 'build', text: '只读分析 a.js' });
            expect(preview).toMatchObject({ issue: 'none' });
          } else if (name === 'missing' && !attempt) {
            // A subsequent projection must not become proof of default values.
            await inProject({ ...local(), revision: 1, model: 'other', name: 'Other' });
          }
        }
      } finally {
        await daemon.close();
      }
      const db = database(p.id);
      try {
        expect(db.page(0).events.filter((e) => e.kind === 'model.configured')).toHaveLength(2 + attempt);
      } finally {
        db.close();
      }
    }
  }));

test('an explicit PD model allowance equal to the former default survives a shared model switch', () =>
  lab(async ({ root, p, client, stop }) => {
    const old = { tokens: 1000000, cost: 1000000, rate: 1000000 };
    await client.call('model.set', {
      project: p.id,
      revision: 0,
      key: randomUUID(),
      provider: 'local',
      endpoint: 'http://127.0.0.1:11435/v1',
      model: 'local',
      ...old,
    });
    const call = await open(root, p.id, p.info.revision);
    await call({ ...local(), revision: 1 });
    await stop();
    const daemon = await startDaemon(root);
    try {
      const inProject = await open(root, p.id, p.info.revision);
      expect(await inProject({ action: 'modelScope' })).toMatchObject({ model: { ...old, revision: 2 } });
    } finally {
      await daemon.close();
    }
  }));

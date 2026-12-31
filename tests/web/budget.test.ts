import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startDaemon } from '@omnioperator/product-daemon';
import { projectModel } from '@omnioperator/product-sdk/model-v1';
import { openJournal } from '@omnioperator/product-store';
import type { ModelScope } from '@omnioperator/wb-contracts';
import { expect, onTestFinished, test } from 'vitest';
import { lab, loopbackModel } from '../product/fixture.js';
import { serve, sse } from '../runtime/http.js';
import { local, open } from './settings-fixture.js';

test('Super settles larger receipts, reports a real overrun once and continues after removing the cap', () =>
  lab(async ({ root, p }) => {
    const provider = await serve((_request, res) =>
      sse(res, [
        { kind: 'text', text: '讨论已完成' },
        { kind: 'end', finish: 'stop' },
        { kind: 'usage', usage: { input: 24980, output: 20, cached: 0, reasoning: 0 } },
        { kind: 'done' },
      ]),
    );
    onTestFinished(provider.close);
    const call = await open(root, p.id, p.info.revision);
    await call({ ...local(), port: Number(new URL(provider.base).port) });
    const free = { tokens: 0, cost: 0, rate: 1000000 };
    const limited = { ...free, cost: 49999 };
    await call({ action: 'setBudget', key: randomUUID(), revision: 1, previous: free, ...limited });
    const session = await call<{ id: string; revision: number }>({
      action: 'create',
      key: randomUUID(),
      title: 'Super',
    });
    const send = async (text: string) => {
      const { id } = await call<{ id: string }>({
        action: 'submit',
        key: randomUUID(),
        family: 'super',
        mode: 'ask',
        text,
        session: session.id,
        revision: session.revision,
        binding: { revision: 1, contextWindow: 32768 },
      });
      return p.run(id).result(AbortSignal.timeout(5000));
    };
    expect(await send('只讨论订单图表')).toMatchObject({ state: 'completed', answer: '讨论已完成' });
    expect(await send('继续讨论数据来源')).toMatchObject({ state: 'failed', reason: 'BUDGET' });
    expect(await send('继续讨论配色')).toMatchObject({ state: 'failed', reason: 'BUDGET' });
    expect(provider.seen).toHaveLength(2);
    expect(await call({ action: 'modelScope' })).toMatchObject({
      model: limited,
      usage: { requests: 2, tokens: 50000, cost: 50000, reserved: 0, unknown: 0 },
    });
    await call({ action: 'setBudget', key: randomUUID(), revision: 1, previous: limited, ...free });
    expect(await send('继续讨论配色')).toMatchObject({ state: 'completed', answer: '讨论已完成' });
    expect(provider.seen).toHaveLength(3);
    expect(await call({ action: 'modelScope' })).toMatchObject({
      model: free,
      usage: { requests: 3, tokens: 75000, cost: 75000, reserved: 0, unknown: 0 },
    });
  }));

test('Super and Work can inspect with exactly one small window left under either cap', () =>
  lab(async ({ root, path, p }) => {
    const service = await loopbackModel();
    onTestFinished(service.close);
    const call = await open(root, p.id, p.info.revision);
    await call({ ...local(), port: service.port });
    writeFileSync(join(path, 'a.js'), 'export const ok = true;');
    await call({ action: 'scan', key: randomUUID() });
    const free = { tokens: 0, cost: 0, rate: 1000000 };
    let previous = free;
    const set = async (next: typeof free) => {
      await call({ action: 'setBudget', key: randomUUID(), revision: 1, previous, ...next });
      previous = next;
    };
    for (const mode of ['work', 'build'] as const) {
      const session = await call<{ id: string; revision: number }>({
        action: 'create',
        key: randomUUID(),
        title: mode,
      });
      const input = { mode, binding: { revision: 1, contextWindow: 8192 }, text: '只读分析 a.js' };
      const preview = () => call({ ...input, action: 'turnPreview' });
      const submit = async () => {
        const { id } = await call<{ id: string }>({
          ...input,
          action: 'submit',
          session: session.id,
          revision: session.revision,
          key: randomUUID(),
        });
        return p.run(id);
      };
      const cap = mode === 'work' ? 'tokens' : 'cost';
      const spent = service.received.length * 21;
      await set({ ...free, [cap]: spent + 8191 });
      expect(await preview()).toMatchObject({ issue: 'budget', tokens: 8192, cost: 8192 });
      expect(await (await submit()).result(AbortSignal.timeout(5000))).toMatchObject({
        state: 'failed',
        reason: 'BUDGET',
      });
      expect(service.received.length * 21).toBe(spent);
      expect(await p.approvals()).toEqual([]);
      await set({ ...free, [cap]: spent + 8192 });
      expect(await preview()).toMatchObject({ issue: 'none', tokens: 8192, cost: 8192 });
      const run = await submit();
      expect((await run.result(AbortSignal.timeout(5000))).state).toBe('approval');
      const [ticket] = await p.approvals();
      if (!ticket) throw Error('missing inspection approval');
      await p.decide(ticket.run, ticket.revision, 'approve');
      expect(await run.result(AbortSignal.timeout(5000))).toMatchObject({
        state: 'completed',
        answer: expect.stringContaining('回答内容'),
      });
      expect(await call({ action: 'usage' })).toMatchObject({
        usage: { tokens: spent + 21, cost: spent + 21, reserved: 0, unknown: 0 },
      });
    }
    expect(service.received).toHaveLength(2);
  }));

test('large project totals survive restart, enforce either explicit cap and reopen without erasing usage', () =>
  lab(async ({ root, path, p, stop }) => {
    const service = await loopbackModel();
    onTestFinished(service.close);
    const call = await open(root, p.id, p.info.revision);
    await call({ ...local(), port: service.port });
    writeFileSync(join(path, 'a.js'), 'export const n = 42;');
    await call({ action: 'scan', key: randomUUID() });
    await stop();
    const db = openJournal(join(root, 'projects', p.id, 'product.sqlite'), p.id);
    const count = 8192;
    try {
      db.atomic(() => {
        for (let i = 0; i < count; i++) {
          const id = randomUUID();
          db.put('charge', id, { id, tokens: 320000, cost: 400000, requests: 3, state: 'settled' });
        }
        db.put('charge', 'lost', { id: 'lost', tokens: 1234, cost: 1, requests: 1, state: 'unknown' });
      });
      db.checkpoint();
    } finally {
      db.close();
    }
    const daemon = await startDaemon(root);
    try {
      const reopened = await open(root, p.id, p.info.revision);
      const usage = {
        tokens: 320000 * count,
        cost: 400000 * count + 1,
        requests: 3 * count + 1,
        reserved: 0,
        unknown: 1234,
      };
      const free = { tokens: 0, cost: 0, rate: 1000000 };
      const session = await reopened<{ id: string; revision: number }>({
        action: 'create',
        key: randomUUID(),
        title: 'Super',
      });
      const verify = async (expected: typeof free) => {
        expect(await reopened({ action: 'modelScope' })).toMatchObject({ model: expected, usage });
        const { tokens, cost } = expected;
        for (const request of [{ action: 'usage' }, { action: 'snapshot', after: 0, watermark: 0 }] as const)
          expect(await reopened(request)).toMatchObject({ model: { tokens, cost }, usage });
        const limited = !!(expected.tokens || expected.cost);
        const preview = await reopened({ action: 'turnPreview', mode: 'build', text: '只读分析 a.js' });
        expect(preview).toMatchObject({ issue: limited ? 'budget' : 'none' });
        const { id } = await reopened<{ id: string }>({
          action: 'submit',
          key: randomUUID(),
          family: 'super',
          mode: 'ask',
          session: session.id,
          revision: session.revision,
          text: '项目进度如何？',
        });
        const result = await p.run(id).result(AbortSignal.timeout(5000));
        if (limited) expect(result).toMatchObject({ state: 'failed', reason: 'BUDGET' });
        else {
          expect(result).toMatchObject({ state: 'completed', answer: '回答内容' });
          usage.requests++;
          usage.tokens += 21;
          usage.cost += 21;
        }
        expect(service.received).toHaveLength(usage.requests - (3 * count + 1));
        expect(await reopened({ action: 'usage' })).toMatchObject({ usage });
      };
      await verify(free);
      let previous = free;
      for (const next of [{ ...free, tokens: 1000000 }, { ...free, cost: 1000000 }, free]) {
        await reopened({ action: 'setBudget', key: randomUUID(), revision: 1, previous, ...next });
        await verify(next);
        previous = next;
      }
    } finally {
      await daemon.close();
    }
  }));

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

// This deadline covers all six projects and two cold starts. Each IPC operation
// keeps the same client-side deadline as an ordinary workbench request.
test('legacy budgets migrate once, preserving usage and explicit caps', { timeout: 45_000 }, () =>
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
  }),
);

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

import { expect, test } from 'vitest';
import { modelRequest } from '@omnioperator/pd-contracts/model-v1';
import { parseLocal, parseRequest } from '@omnioperator/product-core';
import { startDaemon } from '@omnioperator/product-daemon';
import { configureProjectModel, projectModel } from '@omnioperator/product-sdk/model-v1';
import { exchange } from '@omnioperator/product-transport';
import { lab, localModel } from './fixture.js';

const local = {
  provider: 'local' as const,
  model: 'offline',
  endpoint: 'http://127.0.0.1:11434/v1',
  key: 'setup',
  revision: 0,
};
const request = (project: string, trust: number) => ({
  jsonrpc: '2.0',
  method: 'model.configure.v1',
  id: 'request',
  params: { ...local, project, trust },
});

test('optional allowances are confined to authenticated local model configuration', () => {
  const r = request('project', 1);
  expect(parseLocal(r)).toEqual(r);
  expect(() => parseRequest(r)).toThrow('INVALID');
  expect(() =>
    parseLocal({
      ...r,
      method: 'model.set',
      params: { ...local, project: 'project', tokens: 0, cost: 0, rate: 1 },
    }),
  ).toThrow('INVALID');
  for (const invalid of [
    { trust: -1 },
    { trust: undefined },
    { key: '' },
    { provider: 'other' },
    { secret: 'no' },
    { rate: 0 },
    { tokens: 1.5 },
    { cost: -1 },
    { tokens: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    expect(() => parseLocal({ ...r, params: { ...r.params, ...invalid } })).toThrow('INVALID');
  }
});

test('one model receipt survives restart and protects explicit caps even when equal to old defaults', () =>
  lab(async ({ root, client, p, stop }) => {
    const config = { ...local, cost: 1000000, tokens: 1000000 };
    const saved = await configureProjectModel(p, config, root);
    expect(saved).toMatchObject({ revision: 1, rate: 1000000, cost: 1000000, tokens: 1000000 });
    await stop();
    const daemon = await startDaemon(root);
    try {
      expect(await configureProjectModel(p, config, root)).toEqual(saved);
      await expect(configureProjectModel(p, { ...config, cost: 0 }, root)).rejects.toThrow('CONFLICT');
      await expect(configureProjectModel(p, { ...local, key: 'stale' }, root)).rejects.toThrow('CONFLICT');
      expect(await projectModel(client, p, root)).toEqual(saved);
      const next = await configureProjectModel(p, { ...local, key: 'switch', revision: 1, cost: 0 }, root);
      expect(next).toMatchObject({ tokens: 1000000, cost: 0, rate: 1000000, revision: 2 });
      expect(await configureProjectModel(p, config, root)).toEqual(saved);
      expect(await projectModel(client, p, root)).toMatchObject({ revision: 2, cost: 0 });
    } finally {
      await daemon.close();
    }
  }));

test('stale grants, invalid destinations and out-of-range settings never publish a model', () =>
  lab(async ({ root, client, p, path }) => {
    const old = modelRequest(request(p.id, p.info.revision));
    await expect(configureProjectModel(p, { ...local, tokens: 1000000001 }, root)).rejects.toThrow('INVALID');
    await expect(
      configureProjectModel(p, { ...local, endpoint: 'https://example.invalid' }, root),
    ).rejects.toThrow('DENIED');
    await expect(configureProjectModel(p, { ...local, provider: 'go' }, root)).rejects.toThrow('DENIED');
    await p.trust(false);
    await expect(exchange(root, old)).rejects.toThrow('DENIED');
    await (await client.projects.open({ path })).trust(true);
    await expect(exchange(root, old)).rejects.toThrow('DENIED');
    await expect(configureProjectModel(p, local, root)).rejects.toThrow('DENIED');
    expect(await client.call('model.get', { project: p.id })).toBeNull();
  }));

test('a real loopback turn still settles usage after removing a finite cap', () =>
  lab(async ({ root, client, p }) => {
    const service = await localModel(client, p, true, 1);
    try {
      const model = await client.call('model.get', { project: p.id });
      if (!model) throw Error('missing model');
      const session = await p.conversations.create({ title: 'loopback' });
      const run = async (requestKey: string) =>
        (await session.submit({ mode: 'ask', text: 'test', requestKey })).result();
      expect(await run('blocked')).toMatchObject({ state: 'failed', reason: 'BUDGET' });
      expect(service.received).toHaveLength(0);
      const { project: _, ...binding } = model;
      await configureProjectModel(p, { ...binding, key: 'unlimited', tokens: 0, cost: 0 }, root);
      expect(await run('allowed')).toMatchObject({ answer: '回答内容' });
      expect(service.received).toHaveLength(1);
      expect(await client.call('usage.get', { project: p.id })).toMatchObject({ requests: 1, tokens: 21 });
    } finally {
      service.close();
    }
  }));

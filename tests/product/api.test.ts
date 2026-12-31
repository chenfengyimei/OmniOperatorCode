import { test, expect } from 'vitest';
import { lab, localModel } from './fixture.js';
import { request } from '@omnioperator/product-transport';
test('API is off by default, read only, revocable, scoped and replayable', () =>
  lab(async ({ client, p }) => {
    expect(await client.call('api.status', {})).toEqual({ active: false });
    const project = p.id;
    const { url, token } = (await client.call('api.start', { project, ttl: 30 })) as {
      url: string;
      token: string;
    };
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
    const read = (body: unknown, h: Record<string, string> = headers) =>
      fetch(url + '/rpc', { method: 'POST', headers: h, body: JSON.stringify(body) });
    const good = request('usage.get', { project });
    expect((await read(good)).status).toBe(200);
    expect((await read(good, { ...headers, Origin: 'null' })).status).toBe(403);
    expect((await read(good, {})).status).toBe(403);
    expect((await read(request('usage.get', { project: 'elsewhere' }))).status).toBe(403);
    expect(
      (
        await read({
          jsonrpc: '2.0',
          id: 'test',
          method: 'model.configure.v1',
          params: {
            project,
            trust: p.info.revision,
            revision: 0,
            key: 'deny-http',
            provider: 'local',
            model: 'offline',
            endpoint: 'http://127.0.0.1:11434/v1',
          },
        })
      ).status,
    ).toBe(400);
    expect(await client.call('model.get', { project })).toBeNull();
    expect(
      (await read(request('projects.trust', { project, revision: 2, trusted: false, key: 'no' }))).status,
    ).toBe(403);
    await p.conversations.create({ title: 'events' });
    const feed = await fetch(url + '/events', { headers: { ...headers, 'last-event-id': '1' } });
    const reader = feed.body?.getReader();
    if (!reader) throw Error('reader');
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('id: 2');
    await reader.cancel();
    await client.call('api.stop', {});
    expect(await client.call('api.status', {})).toEqual({ active: false });
    await expect(read(good)).rejects.toThrow();
  }));
test('read tokens expose status without model text, session history or the disclosed prompt', () =>
  lab(async ({ client, p }) => {
    const project = p.id;
    const m = await localModel(client, p);
    try {
      const c = await p.conversations.create({ title: 'private conversation' });
      const input = 'synthetic private question';
      const r = await c.submit({ mode: 'ask', text: input, requestKey: 'secret-request-id' });
      expect((await r.result()).answer).toBe('回答内容');
      await client.call('model.set', {
        project,
        key: 'remote',
        revision: 1,
        provider: 'go',
        model: 'deepseek-v4.1-flash',
        endpoint: 'https://opencode.ai/inference/go/openai/v1',
        tokens: 50000,
        cost: 100000,
        rate: 1,
      });
      const q = await c.submit({ mode: 'ask', text: 'do not share', requestKey: 'next' });
      expect((await q.result()).state).toBe('approval');
      const { url, token } = (await client.call('api.start', { project, ttl: 5 })) as {
        url: string;
        token: string;
      };
      for (const body of [
        request('runs.list', { project }),
        request('conversations.get', { project, session: c.id }),
        request('approvals.list', { project }),
        request('events.list', { project, after: 0 }),
      ]) {
        const res = await fetch(url + '/rpc', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        expect(res.status).toBe(200);
        expect(await res.text()).not.toMatch(
          /private question|回答内容|secret-request-id|private conversation|do not share/,
        );
      }
      await p.trust(false);
      expect(await client.call('api.status', {})).toEqual({ active: false });
      expect((await q.status()).state).toBe('cancelled');
    } finally {
      m.close();
    }
  }));

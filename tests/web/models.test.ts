import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectHost } from '@omnioperator/product-host';
import { projectModel } from '@omnioperator/product-sdk/model-v1';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { digest } from '@omnioperator/product-store';
import {
  type ModelCatalogue,
  type ModelDiscovery,
  modelCatalogue,
  modelConnections,
  modelDiscovery,
  modelScope,
  type WorkbenchRequest,
  workbenchRequest,
} from '@omnioperator/wb-contracts';
import { expect, test, vi } from 'vitest';
import { lab } from '../product/fixture.js';

type Body = WorkbenchRequest['params']['body'];
type Saved = { id: string; revision: number };
const configure = () =>
  ({
    action: 'modelConfigure',
    provider: 'go',
    name: 'OpenCode Go',
    key: randomUUID(),
    credential: 'test-only-' + randomUUID(),
    storage: 'temporary',
    revision: 0,
  }) as const;

async function openHost(host: ReturnType<typeof projectHost>, project: string, trust: number) {
  let generation = 0;
  const call = async <T = unknown>(body: Body) =>
    (await host.handle(
      workbenchRequest({
        method: 'workbench.v1',
        id: randomUUID(),
        jsonrpc: '2.0',
        params: { project, trust, generation, body },
      }),
    )) as T;
  generation = (await call<{ generation: number }>({ action: 'open' })).generation;
  return call;
}

test('WB11 isolates keys and sessions, pins the approval destination and rejects a stale model choice', () =>
  lab(async ({ root, p, client, path }) => {
    const open = async (project: string, trust: number) => {
      const { generation } = (await workbench(
        { project, trust, generation: 0, body: { action: 'open' } },
        root,
      )) as { generation: number };
      return <T = unknown>(body: Body, g = generation) =>
        workbench({ project, trust, generation: g, body }, root) as Promise<T>;
    };
    const call = await open(p.id, p.info.revision);
    const go = configure();
    await expect(call(go, 0)).rejects.toThrow('CONFLICT');
    await expect(call({ ...go, port: 11434, key: randomUUID() })).rejects.toThrow('INVALID');
    await expect(
      call({ ...go, provider: 'local', model: 'local', port: 11434, key: randomUUID() }),
    ).rejects.toThrow('INVALID');
    const saved = await call<Saved>(go);
    expect(saved.revision).toBe(1);
    await expect(call({ ...go, credential: 'different-test-key' })).rejects.toThrow('CONFLICT');
    const receipt = await call({ action: 'lookup', intent: go.key });
    expect(receipt).toMatchObject({
      intent: {
        state: 'accepted',
        reference: saved.id,
        revision: 1,
        hash: digest([p.id, p.info.revision, { action: go.action, key: go.key, revision: 0 }]),
      },
    });
    const view = modelConnections(await call({ action: 'modelConnections' }));
    expect(view).toMatchObject({
      ready: true,
      current: saved.id,
      items: [{ provider: 'go', model: 'deepseek-v4.1-flash', ready: true }],
    });
    expect(() =>
      modelConnections({ ...view, items: [{ ...view.items[0], credential: go.credential }] }),
    ).toThrow('INVALID');
    expect(JSON.stringify([view, receipt, await call({ action: 'recent', after: 0 })])).not.toContain(
      go.credential,
    );
    const next = path + '-other';
    mkdirSync(next);
    const other = await client.projects.open({ path: next });
    const second = await open(other.id, (await other.trust(true)).revision);
    expect(await second({ action: 'modelConnections' })).toMatchObject({
      current: saved.id,
      ready: false,
      items: [{ id: saved.id, provider: 'go', model: 'deepseek-v4.1-flash', ready: false }],
    });
    await expect(second({ ...go, key: randomUUID(), replace: saved.id })).rejects.toThrow('CONFLICT');
    const local = await call<Saved>({
      action: 'modelConfigure',
      name: 'local',
      provider: 'local',
      model: 'offline',
      port: 11434,
      revision: 1,
      key: randomUUID(),
    });
    const session = await p.conversations.create({ title: 'One' });
    const submit = {
      action: 'submit',
      session: session.id,
      revision: 1,
      text: 'Synthetic approval only',
      mode: 'ask',
      key: randomUUID(),
    } as const;
    await expect(call({ ...submit, binding: { connection: saved.id, revision: 1 } })).rejects.toThrow(
      'CONFLICT',
    );
    const run = await call<Saved>({
      ...submit,
      key: randomUUID(),
      binding: { connection: saved.id, revision: 2 },
    });
    expect((await p.run(run.id).result(AbortSignal.timeout(5000))).state).toBe('approval');
    expect(await call({ action: 'inbox', after: 0, watermark: 0 })).toMatchObject({
      items: [{ provider: 'go', model: 'deepseek-v4.1-flash' }],
    });
    const [ticket] = await p.approvals();
    if (!ticket) throw Error('Missing approval');
    const { id, revision, digest: proof } = ticket;
    expect(await call({ action: 'modelScope', approval: { id, revision, digest: proof } })).toMatchObject({
      model: { provider: 'go', origin: 'https://opencode.ai' },
    });
    expect(await call({ action: 'modelScope' })).toMatchObject({
      model: { provider: 'local', origin: 'http://127.0.0.1:11434' },
    });
    expect(await call({ action: 'modelConnections', session: session.id })).toMatchObject({
      current: local.id,
      selected: saved.id,
    });
    const another = await p.conversations.create({ title: 'Two' });
    expect(await call({ action: 'modelConnections', session: another.id })).toMatchObject({
      current: local.id,
      selected: null,
    });
    const set = { action: 'modelDefault', revision: 2, key: randomUUID(), connection: saved.id } as const;
    await expect(call(set)).rejects.toThrow('CONFLICT');
    await p.decide(id, revision, 'reject');
    expect(await call({ ...set, key: randomUUID() })).toMatchObject({ revision: 3, id: saved.id });
    await p.trust(false);
    await expect(call({ action: 'modelConnections' })).rejects.toThrow('DENIED');
    const reopened = await client.projects.open({ path });
    const restored = await open(p.id, (await reopened.trust(true)).revision);
    expect(await restored({ action: 'modelConnections' })).toMatchObject({
      current: saved.id,
      ready: false,
      items: [
        { id: saved.id, provider: 'go', ready: false },
        { id: local.id, provider: 'local', ready: true },
      ],
    });
  }));

test('WB11 uses isolated vault slots, never writes a stale key and expires temporary keys on host restart', () =>
  lab(async ({ root, p, stop }) => {
    const dir = join(root, 'projects', p.id);
    await stop();
    const keys = new Map<string, string>();
    let locked = false;
    const vault = {
      read: (slot: string) => keys.get(slot),
      store(slot: string, secret: string) {
        if (locked) throw Error('UNAVAILABLE');
        keys.set(slot, secret);
      },
      remove(slot: string) {
        keys.delete(slot);
      },
    };
    let host = projectHost(root, dir, p.info, vault);
    const system = { ...configure(), storage: 'system' } as const;
    const temp = { ...configure(), name: 'Temporary', revision: 1 };
    try {
      let call = await openHost(host, p.id, p.info.revision);
      const saved = await call<Saved>(system);
      expect([...keys.values()]).toEqual([system.credential]);
      await expect(call({ ...system, key: randomUUID(), credential: 'stale-test-key' })).rejects.toThrow(
        'CONFLICT',
      );
      locked = true;
      const blocked = { ...system, key: randomUUID(), revision: 1, replace: saved.id };
      await expect(call(blocked)).rejects.toThrow('UNAVAILABLE');
      expect(await call({ action: 'lookup', intent: blocked.key })).toMatchObject({
        intent: { state: 'declined', reason: 'UNAVAILABLE' },
      });
      expect([...keys.values()]).toEqual([system.credential]);
      const temporary = await call<Saved>(temp);
      await host.close();
      host = projectHost(root, dir, p.info, vault);
      call = await openHost(host, p.id, p.info.revision);
      expect(await call({ action: 'modelConnections' })).toMatchObject({
        current: temporary.id,
        ready: false,
        items: [
          { ready: true, id: saved.id },
          { ready: false, id: temporary.id },
        ],
      });
      await expect(
        call({ action: 'modelDefault', connection: temporary.id, key: randomUUID(), revision: 2 }),
      ).rejects.toThrow('CONFLICT');
      locked = false;
      const replacement = { ...configure(), storage: 'system', revision: 2, replace: saved.id } as const;
      await call(replacement);
      expect([...keys.values()]).toEqual([replacement.credential]);
    } finally {
      await host.close();
    }
    const db = readFileSync(join(dir, 'product.sqlite'));
    const shared = readFileSync(join(root, 'model-connections.json'));
    for (const value of [temp.credential, system.credential, ...keys.values()]) {
      expect(db.includes(value)).toBe(false);
      expect(shared.includes(value)).toBe(false);
    }
  }));

test('WB11 shares system connections across projects and host restarts', () =>
  lab(async ({ root, p, path, client, stop }) => {
    const nextPath = path + '-shared';
    mkdirSync(nextPath);
    const other = await client.projects.open({ path: nextPath });
    const otherInfo = await other.trust(true);
    await stop();
    const keys = new Map<string, string>();
    const vault = {
      read: (slot: string) => keys.get(slot),
      store(slot: string, secret: string) {
        keys.set(slot, secret);
      },
      remove(slot: string) {
        keys.delete(slot);
      },
    };
    const firstDirectory = join(root, 'projects', p.id);
    const secondDirectory = join(root, 'projects', other.id);
    mkdirSync(secondDirectory, { recursive: true });
    let first: ReturnType<typeof projectHost> | undefined = projectHost(root, firstDirectory, p.info, vault);
    let second: ReturnType<typeof projectHost> | undefined = projectHost(
      root,
      secondDirectory,
      otherInfo,
      vault,
    );
    try {
      const callFirst = await openHost(first, p.id, p.info.revision);
      const callSecond = await openHost(second, other.id, otherInfo.revision);
      const configured = { ...configure(), storage: 'system' as const };
      const saved = await callFirst<Saved>(configured);
      expect(keys.size).toBe(1);
      expect(await callSecond({ action: 'modelConnections' })).toMatchObject({
        current: saved.id,
        ready: true,
        items: [{ id: saved.id, ready: true, provider: 'go' }],
      });
      await first.close();
      first = undefined;
      await second.close();
      second = projectHost(root, secondDirectory, otherInfo, vault);
      const reopened = await openHost(second, other.id, otherInfo.revision);
      expect(await reopened({ action: 'modelConnections' })).toMatchObject({
        current: saved.id,
        ready: true,
        items: [{ id: saved.id, ready: true, provider: 'go' }],
      });
    } finally {
      await first?.close();
      await second?.close();
    }
  }));

test('WB11 exposes the closed provider catalogue and reads a bounded upstream model list through the host', () =>
  lab(async ({ root, p, stop }) => {
    await stop();
    const credential = 'sk-deepseek-test-' + randomUUID();
    const requests: { url: string; authorization: string }[] = [];
    const host = projectHost(root, join(root, 'projects', p.id), p.info);
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      requests.push({ url: url.href, authorization: new Headers(init.headers).get('authorization') ?? '' });
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'deepseek-chat',
              supported_reasoning_efforts: ['HIGH', 'low', 'low', credential, 'unknown'],
            },
            {
              id: 'deepseek-reasoner',
              supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'max' }],
            },
            { id: 'bad model name' },
            { id: 'deepseek-chat' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    try {
      const call = await openHost(host, p.id, p.info.revision);
      const catalogue = await call<ModelCatalogue>({ action: 'modelCatalogue' });
      const ids = modelCatalogue(catalogue).providers.map((item) => item.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length).toBeGreaterThanOrEqual(100);
      expect(ids).toEqual(
        expect.arrayContaining([
          'go',
          'deepseek',
          'openai',
          'google',
          'anthropic',
          'local',
          'opencode',
          'qwen',
          'qwen-token-plan',
          'qwen-token-plan-cn',
          'qwen-token-plan-individual',
          'qwen-token-plan-individual-cn',
          'alibaba-coding-plan-cn',
          'zai-coding-plan',
          'zhipu-coding-plan',
          'minimax-cn-coding-plan',
          'xiaomi-token-plan-ams',
          'tencent-token-plan-intl',
          'volcengine-coding-plan',
          'github-models',
          'openrouter',
        ]),
      );
      expect(JSON.stringify(catalogue)).not.toContain('https://');
      const saved = await call<Saved>({
        action: 'modelConfigure',
        name: 'DeepSeek official',
        provider: 'deepseek',
        model: 'deepseek-chat',
        storage: 'temporary',
        credential,
        revision: 0,
        key: randomUUID(),
      });
      const discovery = await call<ModelDiscovery>({ action: 'modelDiscover', connection: saved.id });
      expect(modelDiscovery(discovery)).toMatchObject({
        connection: saved.id,
        provider: 'deepseek',
        revision: 1,
        models: ['deepseek-chat', 'deepseek-reasoner'],
      });
      expect(requests).toEqual([
        {
          url: 'https://api.deepseek.com/v1/models',
          authorization: 'Bearer ' + credential,
        },
      ]);
      expect(JSON.stringify(discovery)).not.toContain(credential);
      expect(modelScope(await call({ action: 'modelScope' })).model).toMatchObject({
        provider: 'deepseek',
        origin: 'https://api.deepseek.com',
      });
      expect(
        modelConnections(await call({ action: 'modelConnections' })).items[0]?.reportedEfforts,
      ).toBeUndefined();
      expect(modelConnections(await call({ action: 'modelConnections' })).items[0]?.models).toEqual([
        'deepseek-chat',
      ]);
      const edit = {
        action: 'modelConfigure',
        provider: 'deepseek',
        name: 'DeepSeek official',
        replace: saved.id,
        model: 'custom-model',
        models: discovery.models,
        key: randomUUID(),
        revision: 1,
      } as const;
      await expect(call({ ...edit, key: randomUUID(), storage: 'system' })).rejects.toThrow('INVALID');
      expect(await call(edit)).toMatchObject({ id: saved.id, revision: 2 });
      expect(modelConnections(await call({ action: 'modelConnections' })).items[0]).toMatchObject({
        ready: true,
        models: ['custom-model', 'deepseek-chat', 'deepseek-reasoner'],
        reportedEfforts: [
          { model: 'deepseek-chat', efforts: ['low', 'high'] },
          { model: 'deepseek-reasoner', efforts: ['medium', 'max'] },
        ],
      });
      await call({ action: 'modelDiscover', connection: saved.id });
      expect(requests[1]).toEqual(requests[0]);
      await call({
        action: 'modelConfigure',
        provider: 'deepseek',
        model: 'deepseek-chat',
        name: 'Other',
        key: randomUUID(),
        revision: 2,
        storage: 'temporary',
        credential: 'test-' + randomUUID(),
      });
      const items = modelConnections(await call({ action: 'modelConnections' })).items;
      expect(items[0]?.reportedEfforts).toHaveLength(2);
      expect(items[1]?.reportedEfforts).toBeUndefined();
      await call({
        ...edit,
        key: randomUUID(),
        revision: 3,
        storage: 'temporary',
        credential: 'test-' + randomUUID(),
      });
      expect(
        modelConnections(await call({ action: 'modelConnections' })).items[0]?.reportedEfforts,
      ).toBeUndefined();
      await expect(call({ action: 'modelDiscover', connection: randomUUID() })).rejects.toThrow('DENIED');
    } finally {
      await host.close();
      vi.unstubAllGlobals();
    }
  }));

test('WB09 approval sends only the selected Go credential and records the streamed answer offline', () =>
  lab(async ({ root, p, stop }) => {
    await stop();
    const a = configure();
    const b = { ...configure(), revision: 1, name: 'Go B' };
    const requests: { url: string; account: string; body: string }[] = [];
    // Run the project host here so every provider call terminates in memory.
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      const auth = new Headers(init.headers).get('authorization');
      const account = auth === 'Bearer ' + a.credential ? 'A' : auth === 'Bearer ' + b.credential ? 'B' : '?';
      requests.push({ url: url.href, account, body: String(init.body) });
      const stream = [
        { choices: [{ index: 0, delta: { content: 'Reply from ' + account }, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 20, completion_tokens: 4 } },
      ].map((chunk) => 'data: ' + JSON.stringify(chunk) + '\n\n');
      return new Response(stream.join('') + 'data: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const dir = join(root, 'projects', p.id);
    const host = projectHost(root, dir, p.info);
    try {
      const call = await openHost(host, p.id, p.info.revision);
      const first = await call<Saved>(a);
      const projectDefault = await call<Saved>(b);
      const chat = await call<Saved>({ action: 'create', title: 'Offline Go', key: randomUUID() });
      const session = chat.id;
      for (const account of ['A', 'B']) {
        const before = requests.length;
        const run = await call<Saved>({
          action: 'submit',
          mode: 'ask',
          session,
          revision: chat.revision,
          key: randomUUID(),
          text: 'Use ' + account,
          binding: { revision: projectDefault.revision, ...(account === 'A' && { connection: first.id }) },
        });
        const [ticket] = await vi.waitFor(async () => {
          const inbox = await call<{ items: (Saved & { digest: string })[] }>({
            action: 'inbox',
            after: 0,
            watermark: 0,
          });
          expect(inbox.items).toMatchObject([{ id: run.id, model: 'deepseek-v4.1-flash' }]);
          return inbox.items;
        });
        if (!ticket) throw Error('Missing approval');
        expect(requests).toHaveLength(before);
        await call({
          action: 'decide',
          decision: 'approve',
          revision: ticket.revision,
          approval: ticket.id,
          digest: ticket.digest,
          key: randomUUID(),
        });
        await vi.waitFor(async () => {
          const thread = await call({ action: 'thread', session, watermark: 0, after: 0 });
          expect(thread).toMatchObject({
            items: expect.arrayContaining([
              expect.objectContaining({ id: run.id, state: 'completed', answer: 'Reply from ' + account }),
            ]),
          });
        });
        expect(requests).toHaveLength(before + 1);
        expect(requests[before]).toMatchObject({
          account,
          url: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
        });
      }
      expect(requests[1]?.body).toContain('Reply from A');
      for (const key of [a.credential, b.credential]) expect(JSON.stringify(requests)).not.toContain(key);
    } finally {
      await host.close();
      vi.unstubAllGlobals();
    }
  }));

test('WB model revisions guard generation, secrets and selected IDs without exposing new settings to old PD13 clients', () =>
  lab(async ({ client, root, p }) => {
    const params = { project: p.id, trust: p.info.revision };
    const opened = (await workbench({ ...params, generation: 0, body: { action: 'open' } }, root)) as {
      generation: number;
    };
    const call = (body: Body) => workbench({ ...params, generation: opened.generation, body }, root);
    const a = {
      ...configure(),
      name: 'Qwen',
      provider: 'qwen-token-plan-individual-cn',
      model: 'qwen3.7-plus',
      models: ['qwen3.7-plus', 'my-app'],
    } as const;
    const row = (await call({ ...a, models: [...a.models] })) as Saved;
    await expect(client.call('model.get', { project: p.id })).rejects.toThrow('VERSION');
    expect(await projectModel(client, p, root)).toMatchObject({
      provider: a.provider,
      model: a.model,
      origin: 'https://token-plan.maas.qianwenaiapi.com',
    });
    const view = modelConnections(await call({ action: 'modelConnections' }));
    expect(view.items[0]?.models).toEqual(a.models);
    const session = await p.conversations.create({ title: 'Qwen' });
    const message = {
      action: 'submit',
      mode: 'ask',
      text: 'Offline',
      session: session.id,
      revision: 1,
      key: randomUUID(),
    } as const;
    await expect(
      call({ ...message, binding: { connection: row.id, model: 'other', revision: 1 } }),
    ).rejects.toThrow('CONFLICT');
    await expect(
      call({ ...message, key: randomUUID(), binding: { model: 'my-app', revision: 1 } }),
    ).rejects.toThrow('INVALID');
    const run = (await call({
      ...message,
      key: randomUUID(),
      binding: { connection: row.id, model: 'my-app', revision: 1 },
    })) as Saved;
    expect((await p.run(run.id).result(AbortSignal.timeout(5000))).state).toBe('approval');
    const [approval] = await p.approvals();
    if (!approval) throw Error('approval');
    const { id, revision, digest } = approval;
    expect(await call({ action: 'modelScope', approval: { id, revision, digest } })).toMatchObject({
      model: { provider: a.provider, model: 'my-app' },
    });
    expect(await call({ action: 'modelConnections', session: session.id })).toMatchObject({
      selectedModel: 'my-app',
    });
    await p.decide(id, revision, 'reject');
  }));
test('discovery is read-only and stale, duplicated and unsupported requests cannot affect saved settings', () =>
  lab(async ({ root, p, stop }) => {
    await stop();
    const host = projectHost(root, join(root, 'projects', p.id), p.info);
    const delayed = Promise.withResolvers<Response>();
    const fake = vi.fn(() => delayed.promise);
    vi.stubGlobal('fetch', fake);
    try {
      const call = await openHost(host, p.id, p.info.revision);
      const first = await call<Saved>({ ...configure(), provider: 'openai', name: 'A' });
      const discover = { action: 'modelDiscover', connection: first.id } as const;
      const stale = call(discover);
      await vi.waitFor(() => expect(fake).toHaveBeenCalledTimes(1));
      await expect(call(discover)).rejects.toThrow('CONFLICT');
      const second = await call<Saved>({
        ...configure(),
        provider: 'tencent-coding-plan',
        name: 'B',
        revision: 1,
      });
      await expect(call({ ...discover, connection: second.id })).rejects.toThrow('INVALID');
      delayed.resolve(Response.json({ data: [{ id: 'stale' }] }));
      await expect(stale).rejects.toThrow('CONFLICT');
      const current = modelConnections(await call({ action: 'modelConnections' }));
      expect(current.current).toBe(second.id);
      expect(JSON.stringify(current)).not.toContain('stale');
      expect(fake).toHaveBeenCalledTimes(1);
    } finally {
      await host.close();
      vi.unstubAllGlobals();
    }
  }));

test('WB 1.30 restores the Super context limit, slider position and effort after restart', () =>
  lab(async ({ root, p, stop }) => {
    await stop();
    const dir = join(root, 'projects', p.id);
    const requests: string[] = [];
    const hostForTest = () => projectHost(root, dir, p.info);
    let host = hostForTest();
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      expect(url.href).toBe('https://api.deepseek.com/v1/chat/completions');
      requests.push(String(init.body));
      return new Response(
        [
          { choices: [{ index: 0, delta: { content: '合成答复' }, finish_reason: 'stop' }] },
          { choices: [], usage: { prompt_tokens: 42, completion_tokens: 4 } },
        ]
          .map((row) => 'data: ' + JSON.stringify(row) + '\n\n')
          .join('') + 'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    });
    try {
      const call = await openHost(host, p.id, p.info.revision);
      const config = {
        ...configure(),
        provider: 'deepseek' as const,
        name: 'Synthetic',
        model: 'deepseek-flash',
      };
      const account = await call<Saved>(config);
      const chat = await call<Saved>({ action: 'create', title: 'Tuning', key: randomUUID() });
      const session = chat.id;
      const choice = { revision: account.revision, connection: account.id, model: config.model };
      const submit = {
        action: 'submit',
        mode: 'ask',
        family: 'super',
        session,
        revision: chat.revision,
        text: '这次只讨论一个问题',
      } as const;
      const read = { action: 'modelConnections', session } as const;
      expect(modelConnections(await call(read)).capabilities).toContainEqual({
        model: config.model,
        provider: 'deepseek',
        window: 1000000,
        efforts: ['low', 'high', 'max'],
      });
      await expect(
        call({ ...submit, key: randomUUID(), binding: { ...choice, contextWindow: 1000001 } }),
      ).rejects.toThrow('INVALID');
      expect(modelConnections(await call(read)).selectedTuning).toBeUndefined();
      for (const override of [false, true]) {
        const tuning = override ? { reasoning: 'high' as const, contextWindow: 55501, contextPreset: 2 } : {};
        const run = await call<Saved>({ ...submit, key: randomUUID(), binding: { ...choice, ...tuning } });
        const ticket = await vi.waitFor(async () => {
          const rows = await call<{ items: (Saved & { digest: string })[] }>({
            action: 'inbox',
            after: 0,
            watermark: 0,
          });
          expect(rows.items[0]?.id).toBe(run.id);
          return rows.items[0];
        });
        if (override) {
          expect(await call({ action: 'thread', session, after: 0, watermark: 0 })).toMatchObject({
            items: expect.arrayContaining([expect.objectContaining({ id: run.id, state: 'approval' })]),
            contextUsage: { window: 1000000, input: 42 },
          });
          expect(requests).toHaveLength(1);
        }
        if (!ticket) throw Error('missing disclosure');
        await call({
          action: 'decide',
          decision: 'approve',
          approval: ticket.id,
          revision: ticket.revision,
          digest: ticket.digest,
          key: randomUUID(),
        });
        await vi.waitFor(async () =>
          expect(await call({ action: 'thread', session, after: 0, watermark: 0 })).toMatchObject({
            items: expect.arrayContaining([
              expect.objectContaining({ id: run.id, state: 'completed', answer: '合成答复' }),
            ]),
            contextUsage: {
              run: run.id,
              window: override ? 55501 : 1000000,
              input: 42,
              kept: override ? 1 : 0,
              omitted: 0,
            },
          }),
        );
      }
      expect(requests).toHaveLength(2);
      expect(JSON.parse(requests[0] ?? '')).not.toHaveProperty('reasoning_effort');
      expect(JSON.parse(requests[0] ?? '')).not.toHaveProperty('thinking');
      expect(JSON.parse(requests[1] ?? '')).toMatchObject({
        reasoning_effort: 'high',
        thinking: { type: 'enabled' },
      });
      expect(requests[1]).toContain('合成答复');
      await host.close();
      host = hostForTest();
      const reopened = await openHost(host, p.id, p.info.revision);
      expect(modelConnections(await reopened(read)).selectedTuning).toEqual({
        provider: 'deepseek',
        model: config.model,
        contextWindow: 55501,
        contextPreset: 2,
        reasoning: 'high',
      });
    } finally {
      await host.close();
      vi.unstubAllGlobals();
    }
  }));

test(
  'one approved read-only request can use its full model window without dropping source or splitting Unicode',
  () =>
    lab(async ({ root, path, p, stop }) => {
      await stop();
      const host = projectHost(root, join(root, 'projects', p.id), p.info);
      const requests: string[] = [];
      vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
        expect(url.href).toBe('https://api.deepseek.com/v1/chat/completions');
        requests.push(String(init.body));
        return new Response(
          [
            { choices: [{ index: 0, delta: { content: '核实完成' }, finish_reason: 'stop' }] },
            { choices: [], usage: { prompt_tokens: 51000, completion_tokens: 4 } },
          ]
            .map((row) => 'data: ' + JSON.stringify(row) + '\n\n')
            .join('') + 'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        );
      });
      try {
        const call = await openHost(host, p.id, p.info.revision);
        const account = await call<Saved>({ ...configure(), provider: 'deepseek', model: 'deepseek-flash' });
        const source =
          '// FIRST\n' +
          '// 每行有引号 " 🌳 和反斜杠 \\\n'.repeat(5400) +
          '// KEEP THE MIDDLE\n' +
          'z'.repeat(150000) +
          '\n// LAST';
        const unicode = '// ' + '🌳'.repeat(34000);
        writeFileSync(join(path, 'tree.js'), unicode);
        writeFileSync(join(path, 'large.js'), source);
        writeFileSync(join(path, 'tiny.js'), 'export const tiny = 123;');
        writeFileSync(join(path, 'unrelated.js'), 'HIDDEN SOURCE');
        await call({ action: 'scan', key: randomUUID() });
        const cases = [
          { mode: 'build', files: 'large.js、tiny.js', window: 1000000, partial: false },
          { mode: 'work', files: 'tree.js', window: 300000, partial: false },
          { mode: 'work', files: 'large.js、tiny.js', window: 180000, partial: true },
        ] as const;
        for (const [i, item] of cases.entries()) {
          const chat = await call<Saved>({ action: 'create', title: 'Read ' + i, key: randomUUID() });
          const text = '只读分析 ' + item.files + '，解释最后一行';
          const scope = {
            mode: item.mode,
            text,
            binding: {
              revision: account.revision,
              connection: account.id,
              model: 'deepseek-flash',
              contextWindow: item.window,
            },
          };
          const preview = await call<{ tokens: number }>({ action: 'turnPreview', ...scope });
          expect(preview).toMatchObject({ issue: 'none', requests: 1, tools: 0 });
          const run = await call<Saved>({
            action: 'submit',
            key: randomUUID(),
            session: chat.id,
            revision: chat.revision,
            ...scope,
          });
          const ticket = await vi.waitFor(
            async () => {
              const { items } = await call<{ items: (Saved & { digest: string })[] }>({
                action: 'inbox',
                after: 0,
                watermark: 0,
              });
              expect(items[0]?.id).toBe(run.id);
              return items[0];
            },
            { timeout: 5000 },
          );
          if (!ticket) throw Error('missing disclosure');
          expect(requests).toHaveLength(i);
          await call({
            action: 'decide',
            approval: run.id,
            key: randomUUID(),
            decision: 'approve',
            revision: ticket.revision,
            digest: ticket.digest,
          });
          const result = await vi.waitFor(
            async () => {
              const { items } = await call<{ items: { state: string; answer: string; reason?: string }[] }>({
                action: 'thread',
                session: chat.id,
                after: 0,
                watermark: 0,
              });
              expect(items[0]).toMatchObject({ state: 'completed' });
              return items[0];
            },
            { timeout: 6000 },
          );
          expect(requests).toHaveLength(i + 1);
          expect(result?.answer.includes('未检查省略的内容')).toBe(item.partial);
          const raw = requests[i] ?? '';
          const wire = JSON.parse(raw);
          expect(wire.tools ?? []).toEqual([]);
          const messages = wire.messages
            .filter((m: { role: string }) => m.role === 'user')
            .map((m: { content: string }) => m.content) as string[];
          const joined = messages.join('\n');
          expect(joined.endsWith(text)).toBe(true);
          expect(joined.includes('HIDDEN SOURCE')).toBe(false);
          expect(messages.every((m) => m.isWellFormed() && Array.from(m).length <= 65536)).toBe(true);
          expect(Buffer.byteLength(raw) + wire.max_tokens).toBeLessThanOrEqual(preview.tokens);
          expect(preview.tokens).toBeLessThanOrEqual(item.window);
          if (item.files === 'tree.js') {
            expect(messages).toHaveLength(1);
            expect(joined.includes(unicode)).toBe(true);
          } else {
            expect(messages.length).toBeGreaterThan(1);
            expect(joined.includes('export const tiny = 123;')).toBe(true);
            expect(joined.includes('// FIRST')).toBe(true);
            expect(joined.includes('// LAST')).toBe(true);
            expect(joined.includes('KEEP THE MIDDLE')).toBe(!item.partial);
            expect(messages.at(-1)).toBe(text);
            const rows = messages
              .slice(0, -1)
              .flatMap((m) => JSON.parse(m.slice(m.indexOf('['))))
              .filter((row) => row.file === 'large.js');
            if (!item.partial) {
              expect(rows.map((row) => row.text).join('') === source).toBe(true);
            } else {
              const head = rows
                .filter((row) => row.section === 'head')
                .map((row) => row.text)
                .join('');
              const tail = rows
                .filter((row) => row.section === 'tail')
                .map((row) => row.text)
                .join('');
              expect(rows.every((row) => row.incomplete === true)).toBe(true);
              expect(head.length > 0 && source.startsWith(head)).toBe(true);
              expect(tail.length > 0 && source.endsWith(tail)).toBe(true);
              expect(rows.find((row) => row.section === 'tail').startLine).toBe(
                source.slice(0, -tail.length).split('\n').length,
              );
            }
          }
        }
      } finally {
        await host.close();
        vi.unstubAllGlobals();
      }
    }),
  30000,
);

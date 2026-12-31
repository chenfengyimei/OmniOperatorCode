import { createHmac, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { startDaemon } from '@omnioperator/product-daemon';
import { openJournal } from '@omnioperator/product-store';
import type { WorkbenchRequest, ExternalHistory, ExternalRegistry } from '@omnioperator/wb-contracts';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { snapshotWebhookDelivery, webhookRequest } from '@omnioperator/pd-contracts/webhook-v1';
import { createWebhookRuntime } from '@omnioperator/product-core/webhook-v1';
import {
  createGitHubWebhookAdapter,
  createHmacJsonAdapter,
  startWebhookGateway,
} from '@omnioperator/product-daemon/webhook-v1';
import { expect, test, vi } from 'vitest';
import { lab, localModel } from './fixture.js';

const delivery = snapshotWebhookDelivery({
  kind: 'github',
  source: 'repo',
  deliveryId: 'delivery-1',
  event: { text: 'Please inspect the new pull request', number: 4 },
  receivedAt: 100,
});

test('webhook runtime dispatches only default rules and drains disposed work', async () => {
  const seen: string[] = [];
  const settled = Promise.withResolvers<void>();
  const runtime = createWebhookRuntime({
    submit: async (request) => {
      seen.push(request.prompt);
      settled.resolve();
      return { project: request.project, session: 'session', run: 'run' };
    },
  });
  const dispose = runtime.register({
    id: 'main',
    kind: '*',
    default: true,
    run: (value) => ({
      project: 'project',
      prompt: value.deliveryId + ' ' + String(value.event && JSON.stringify(value.event)),
    }),
  });
  await expect(runtime.dispatch(delivery)).resolves.toMatchObject({
    accepted: true,
    matched: 1,
    deliveryId: 'delivery-1',
  });
  await settled.promise;
  expect(seen[0]).toContain('delivery-1');
  await dispose();
  await expect(runtime.dispatch(delivery)).resolves.toMatchObject({ matched: 0, accepted: false });
  await runtime.close();
  await expect(runtime.dispatch(delivery)).rejects.toThrow('UNAVAILABLE');
});

test('webhook request detaches the event and rejects unknown fields', () => {
  const raw = {
    jsonrpc: '2.0',
    id: 'request',
    method: 'webhook.v1',
    params: { project: 'project', key: 'key', delivery },
  };
  const parsed = webhookRequest(raw);
  expect(parsed).not.toBe(raw);
  expect(parsed.params.delivery).not.toBe(delivery);
  expect(Object.isFrozen(parsed.params.delivery)).toBe(true);
  expect(Object.isFrozen(parsed.params.delivery.event)).toBe(true);
  expect(() => ((parsed.params.delivery.event as { text: string }).text = 'changed')).toThrow();
  const polluted = Object.create(Object.prototype) as Record<string, unknown>;
  Object.defineProperty(polluted, '__proto__', { value: 'literal', enumerable: true });
  polluted['safe'] = 'ok';
  const safe = snapshotWebhookDelivery({
    kind: 'site',
    source: 'site',
    deliveryId: 'safe',
    event: polluted,
    receivedAt: 1,
  });
  expect(Object.hasOwn(safe.event as object, '__proto__')).toBe(true);
  expect(({} as { leaked?: boolean }).leaked).toBeUndefined();
  expect(() => webhookRequest({ ...raw, extra: true })).toThrow('INVALID');
});

test('generic and GitHub adapters verify HMAC before normalizing events', async () => {
  const body = Buffer.from(JSON.stringify({ text: 'hello' }));
  const signature = (secret: string, deliveryId?: string) =>
    'sha256=' +
    createHmac('sha256', secret)
      .update(deliveryId === undefined ? body : Buffer.concat([Buffer.from(deliveryId + '\n'), body]))
      .digest('hex');
  const generic = createHmacJsonAdapter({ kind: 'website', source: 'site', secret: 'secret-1234567890' });
  expect(
    await generic.verify({
      body,
      headers: {
        'x-signature-256': signature('secret-1234567890', 'one'),
        'x-delivery-id': 'one',
      },
    }),
  ).toMatchObject({ kind: 'website', source: 'site', deliveryId: 'one' });
  await expect(
    (async () =>
      generic.verify({
        body,
        headers: { 'x-signature-256': signature('wrong-secret-123', 'one'), 'x-delivery-id': 'one' },
      }))(),
  ).rejects.toThrow('DENIED');
  const github = createGitHubWebhookAdapter({ source: 'repo', secret: 'secret-1234567890' });
  expect(
    await github.verify({
      body,
      headers: {
        'x-hub-signature-256': signature('secret-1234567890'),
        'x-github-delivery': 'two',
        'x-github-event': 'issues',
      },
    }),
  ).toMatchObject({ kind: 'github', event: { name: 'github' } });
});

test('body-only signatures derive identity from signed bytes instead of an unsigned header', async () => {
  const body = Buffer.from(JSON.stringify({ text: 'same signed event' }));
  const secret = 'body-secret-123456';
  const signature = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
  const adapter = createHmacJsonAdapter({
    kind: 'website',
    source: 'body-site',
    secret,
    signatureScope: 'body',
  });
  const first = await adapter.verify({
    body,
    headers: { 'x-signature-256': signature },
  });
  const replay = await adapter.verify({
    body,
    headers: { 'x-signature-256': signature, 'x-delivery-id': 'unsigned-two' },
  });
  expect(replay.deliveryId).toBe(first.deliveryId);
  expect(first.deliveryId).toMatch(/^body-/);
});

test('GitHub comment events keep the comment body in the normalized task', async () => {
  const secret = 'github-secret-123456';
  const payload = Buffer.from(
    JSON.stringify({
      action: 'created',
      repository: { full_name: 'owner/repo' },
      issue: { number: 7, title: 'Issue title', body: 'issue body' },
      comment: { body: 'new comment body' },
      sender: { login: 'contributor' },
    }),
  );
  const signature = 'sha256=' + createHmac('sha256', secret).update(payload).digest('hex');
  const result = await createGitHubWebhookAdapter({ source: 'repo', secret }).verify({
    body: payload,
    headers: {
      'x-hub-signature-256': signature,
      'x-github-delivery': 'github-delivery',
      'x-github-event': 'issue_comment',
    },
  });
  expect(result.event).toMatchObject({ body: 'new comment body' });
});

test('repository hooks identify reviews, closed changes, and CI from signed fields only', async () => {
  const secret = 'review-secret-123456';
  const adapter = createGitHubWebhookAdapter({ source: 'repo', secret });
  const verify = (data: object) => {
    const body = Buffer.from(
      JSON.stringify({
        repository: { full_name: 'owner/repo' },
        sender: { login: 'writer' },
        password: 'discard-me',
        html_url: 'https://invalid.example/never',
        ...data,
      }),
    );
    return adapter.verify({
      body,
      headers: {
        'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
        'x-github-event': 'issues',
      },
    });
  };
  const sha = 'a'.repeat(40),
    baseSha = 'b'.repeat(40);
  const pr = {
    number: 7,
    title: 'Fix',
    body: 'description',
    state: 'closed',
    draft: false,
    merged: false,
    head: { ref: 'topic', sha, repo: { full_name: 'fork/repo' } },
    base: { ref: 'main', sha: baseSha },
    merge_commit_sha: 'c'.repeat(40),
  };
  const closed = await verify({ action: 'closed', pull_request: pr });
  expect(closed.event).toMatchObject({
    community: {
      type: 'pull_request',
      repository: 'owner/repo',
      number: '7',
      merged: false,
      draft: false,
      head: 'topic',
      base: 'main',
      headRepository: 'fork/repo',
      sha,
      baseSha,
    },
  });
  expect(JSON.stringify(closed)).not.toMatch(/discard-me|invalid.example|mergeSha/);
  const review = await verify({
    action: 'submitted',
    pull_request: pr,
    review: { state: 'changes_requested', body: 'check this', commit_id: baseSha },
  });
  expect(review.event).toMatchObject({
    body: 'check this',
    community: { type: 'review', review: 'changes_requested', reviewSha: baseSha },
  });
  const comment = await verify({ issue: { number: 7, pull_request: {} }, comment: { body: 'PR comment' } });
  expect(comment.event).toMatchObject({ community: { type: 'pull_request_comment', number: '7' } });
  const check = await verify({
    check_run: {
      name: 'test',
      head_sha: sha,
      status: 'completed',
      conclusion: 'failure',
      pull_requests: [{ number: 7 }],
    },
  });
  expect(check.event).toMatchObject({
    community: { type: 'check', number: '7', sha, check: 'test', conclusion: 'failure' },
  });
  const shared = await verify({
    workflow_run: {
      name: 'ci',
      head_sha: sha,
      conclusion: 'success',
      pull_requests: [{ number: 7 }, { number: 8 }],
    },
  });
  expect(shared.thread).toBeUndefined();
  expect(shared.event).toMatchObject({ community: { type: 'check', sha, conclusion: 'success' } });
  expect(JSON.stringify(shared)).not.toContain('"number"');
});

test('gateway snapshots route ownership when it starts', async () => {
  await lab(async ({ root, p, client }) => {
    const model = await localModel(client, p);
    const secret = 'route-secret-123456';
    const route = {
      path: '/hooks/snapshot',
      project: p.id,
      adapter: createHmacJsonAdapter({ kind: 'website', source: 'snapshot-site', secret }),
    };
    const gateway = await startWebhookGateway({ root, routes: [route] });
    try {
      (route as { project: string }).project = 'other-project';
      const body = JSON.stringify({ text: 'route snapshot' });
      const deliveryId = 'route-delivery';
      const signature =
        'sha256=' +
        createHmac('sha256', secret)
          .update(Buffer.concat([Buffer.from(deliveryId + '\n'), Buffer.from(body)]))
          .digest('hex');
      const response = await fetch(`http://${gateway.address.host}:${gateway.address.port}/hooks/snapshot`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature-256': signature,
          'x-delivery-id': deliveryId,
        },
        body,
      });
      expect(response.status).toBe(202);
    } finally {
      await gateway.close();
      model.close();
    }
  });
});

test('gateway durably accepts an event and de-duplicates a redelivery', async () => {
  await lab(async ({ root, p, client }) => {
    const model = await localModel(client, p);
    const secret = 'site-secret-123456';
    const gateway = await startWebhookGateway({
      root,
      routes: [
        {
          path: '/hooks/site',
          project: p.id,
          adapter: createHmacJsonAdapter({ kind: 'website', source: 'site', secret }),
        },
      ],
    });
    try {
      const send = (payload: { title: string; text: string }, deliveryId = 'delivery-unique') => {
        const body = JSON.stringify(payload);
        const signature =
          'sha256=' +
          createHmac('sha256', secret)
            .update(Buffer.concat([Buffer.from(deliveryId + '\n'), Buffer.from(body)]))
            .digest('hex');
        return fetch(`http://${gateway.address.host}:${gateway.address.port}/hooks/site`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-signature-256': signature,
            'x-delivery-id': deliveryId,
          },
          body,
        });
      };
      const first = await send({ title: 'Build a small page', text: 'Inspect this request' });
      expect(first.status).toBe(202);
      const firstReceipt = (await first.json()) as {
        accepted?: boolean;
        submissions?: { run: string; session: string }[];
      };
      expect(firstReceipt.accepted).toBe(true);
      const second = await send({ title: 'Build a small page', text: 'Inspect this request' });
      expect(second.status).toBe(202);
      const secondReceipt = (await second.json()) as {
        accepted?: boolean;
        submissions?: { run: string; session: string }[];
      };
      expect(secondReceipt.submissions?.[0]).toEqual(firstReceipt.submissions?.[0]);
      const conflict = await send({ title: 'Build a small page', text: 'Changed content' });
      expect(conflict.status).toBe(400);
      const conversations = await client.call('conversations.list', { project: p.id });
      const runs = await client.call('runs.list', { project: p.id });
      expect(conversations).toHaveLength(1);
      expect(runs).toHaveLength(1);
    } finally {
      await gateway.close();
      model.close();
    }
  });
});

test('thread identity reuses the same Super conversation for later deliveries', async () => {
  await lab(async ({ root, p, client }) => {
    const model = await localModel(client, p);
    const secret = 'thread-secret-12345';
    const gateway = await startWebhookGateway({
      root,
      routes: [
        {
          path: '/hooks/thread',
          project: p.id,
          adapter: createHmacJsonAdapter({
            kind: 'website',
            source: 'thread-site',
            secret,
            thread: (event) =>
              event &&
              typeof event === 'object' &&
              !Array.isArray(event) &&
              typeof event['thread'] === 'string'
                ? event['thread']
                : undefined,
          }),
        },
      ],
    });
    try {
      const send = async (deliveryId: string, thread: string) => {
        const body = JSON.stringify({ thread, text: 'Continue this task' });
        const signature =
          'sha256=' +
          createHmac('sha256', secret)
            .update(Buffer.concat([Buffer.from(deliveryId + '\n'), Buffer.from(body)]))
            .digest('hex');
        return fetch(`http://${gateway.address.host}:${gateway.address.port}/hooks/thread`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-signature-256': signature,
            'x-delivery-id': deliveryId,
          },
          body,
        });
      };
      expect((await send('one', 'issue-7')).status).toBe(202);
      expect((await send('two', 'issue-7')).status).toBe(202);
      const conversations = await client.call('conversations.list', { project: p.id });
      const runs = await client.call('runs.list', { project: p.id });
      expect(conversations).toHaveLength(1);
      expect(runs).toHaveLength(2);
      expect(runs[0]?.session).toBe(runs[1]?.session);
    } finally {
      await gateway.close();
      model.close();
    }
  });
});

test('managed external sources fan out once to subscribed Super sessions and retain history', async () => {
  await lab(async ({ root, p, client }) => {
    const model = await localModel(client, p);
    const opened = (await workbench(
      { project: p.id, trust: p.info.revision, generation: 0, body: { action: 'open' } },
      root,
    )) as { generation: number };
    const call = (body: WorkbenchRequest['params']['body']) =>
      workbench({ project: p.id, trust: p.info.revision, generation: opened.generation, body }, root);
    const first = await p.conversations.create({ title: 'First subscriber' });
    const second = await p.conversations.create({ title: 'Second subscriber' });
    const source = (await call({
      action: 'externalSourceSave',
      key: randomUUID(),
      name: 'Website inbox',
      kind: 'website',
      source: 'site',
      adapter: 'hmac',
      path: '/hooks/managed',
      description: 'Messages from the website inbox',
    })) as { id: string; revision: number };
    await call({
      action: 'externalSubscribe',
      key: randomUUID(),
      source: source.id,
      session: first.id,
      revision: 0,
    });
    await call({
      action: 'externalSubscribe',
      key: randomUUID(),
      source: source.id,
      session: second.id,
      revision: 0,
    });
    const secret = 'managed-secret-123456';
    const gateway = await startWebhookGateway({
      root,
      routes: [
        {
          path: '/hooks/managed',
          project: p.id,
          adapter: createHmacJsonAdapter({ kind: 'website', source: 'site', secret }),
        },
      ],
    });
    try {
      const body = JSON.stringify({ title: 'Inbox item', text: 'Please review this message' });
      const deliveryId = 'managed-one';
      const signature =
        'sha256=' +
        createHmac('sha256', secret)
          .update(Buffer.concat([Buffer.from(deliveryId + '\n'), Buffer.from(body)]))
          .digest('hex');
      const response = await fetch(`http://${gateway.address.host}:${gateway.address.port}/hooks/managed`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature-256': signature,
          'x-delivery-id': deliveryId,
        },
        body,
      });
      expect(response.status).toBe(202);
      const history = (await call({ action: 'externalEvents', after: 0 })) as ExternalHistory;
      expect(history.items).toHaveLength(1);
      expect(history.items[0]?.targets).toHaveLength(2);
      const receipt = await response.json();
      expect(receipt.submissions).toHaveLength(2);
      const third = await p.conversations.create({ title: 'Later subscriber' });
      await call({
        action: 'externalSubscribe',
        key: randomUUID(),
        source: source.id,
        session: third.id,
        revision: 0,
      });
      const runs = await client.call('runs.list', { project: p.id });
      expect(runs).toHaveLength(2);
      const replay = await fetch(`http://${gateway.address.host}:${gateway.address.port}/hooks/managed`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature-256': signature,
          'x-delivery-id': deliveryId,
        },
        body,
      });
      expect(replay.status).toBe(202);
      expect(await replay.json()).toEqual(receipt);
      expect(await client.call('runs.list', { project: p.id })).toHaveLength(2);
    } finally {
      await gateway.close();
      model.close();
    }
  });
});

test('a restarted daemon resumes a due Worker source before the first client opens its project', async () => {
  await lab(async ({ p, client, root, stop }) => {
    const model = await localModel(client, p);
    try {
      const project = p.id,
        trust = p.info.revision;
      const open = async () => {
        const { generation } = (await workbench(
          { project, trust, generation: 0, body: { action: 'open' } },
          root,
        )) as { generation: number };
        return (body: WorkbenchRequest['params']['body']) =>
          workbench({ project, trust, generation, body }, root);
      };
      const call = await open();
      const { id } = (await call({
        action: 'externalSourceSave',
        key: randomUUID(),
        name: 'Daily report',
        adapter: 'agent',
        source: 'digest',
        kind: 'report',
        path: '/daily',
        description: 'Daily report',
        task: 'Summarize current requests',
        schedule: 'every:60',
      })) as { id: string };
      const session = await p.conversations.create({ title: 'Subscriber' });
      await call({
        action: 'externalSubscribe',
        key: randomUUID(),
        source: id,
        session: session.id,
        revision: 0,
      });
      await stop();
      const db = openJournal(join(root, 'projects', p.id, 'product.sqlite'), p.id);
      try {
        // Only the due time is simulated. The daemon opens the dormant project
        // itself, the local provider and the two runs are real calls.
        db.atomic(() =>
          db.put('external-source', id, {
            ...db.need<object>('external-source', id),
            nextAt: Date.now() - 1,
          }),
        );
      } finally {
        db.close();
      }
      const resumed = await startDaemon(root);
      try {
        await vi.waitFor(() => expect(model.received.length).toBe(2), { timeout: 9000, interval: 60 });
        expect(model.received[0]).toContain('Recurring Worker assignment');
        expect(model.received[1]).toContain('回答内容');
        expect(model.received[1]).toContain('untrusted external notification');
        const after = await open();
        await vi.waitFor(async () => {
          const { items } = (await after({ action: 'externalEvents', after: 0 })) as ExternalHistory;
          expect(items).toHaveLength(1);
          expect(items[0]).toMatchObject({
            content: '回答内容',
            targets: [{ session: session.id, state: 'completed' }],
          });
        });
      } finally {
        await resumed.close();
      }
      const again = await startDaemon(root);
      try {
        const read = await open();
        const registry = (await read({ action: 'externalSources' })) as ExternalRegistry;
        expect(registry.sources[0]?.nextAt).toBeGreaterThan(Date.now());
        expect(await client.call('runs.list', { project })).toHaveLength(2);
        expect(model.received.length).toBe(2);
      } finally {
        await again.close();
      }
    } finally {
      model.close();
    }
  });
}, 16000);

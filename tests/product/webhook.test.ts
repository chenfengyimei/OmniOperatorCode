import { createHmac } from 'node:crypto';
import { snapshotWebhookDelivery, webhookRequest } from '@omnioperator/pd-contracts/webhook-v1';
import { createWebhookRuntime } from '@omnioperator/product-core/webhook-v1';
import {
  createGitHubWebhookAdapter,
  createHmacJsonAdapter,
  startWebhookGateway,
} from '@omnioperator/product-daemon/webhook-v1';
import { expect, test } from 'vitest';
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

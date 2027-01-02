// Real SQLite, project host and loopback HTTP. Only the vault and the
// upstream HTTPS document are fixtures. Never contact a provider in CI.
import assert from 'node:assert/strict';
import { createHash, createHmac, createPrivateKey, randomUUID, sign, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { parseLocal } from '@omnioperator/product-core';
import { identify, projectHost } from '@omnioperator/product-host';
import { digest, openJournal } from '@omnioperator/product-store';
import { deliverEvent } from '../product/composition/dist/external-delivery.js';
import { changeExternal, nextTime } from '../product/composition/dist/external-events.js';
import {
  agentCommand,
  approvedExternal,
  externalCapabilities,
} from '../product/composition/dist/external-tools.js';
import { routeKey } from '../product/composition/dist/external-history.js';
import { externalRuntime } from '../product/composition/dist/external-runtime.js';
import { createConversation } from '../product/composition/dist/history.js';
import { queryRecords } from '../product/composition/dist/main-queries.js';
import { externalHttp } from '../services/daemon/dist/external-http.js';
import { registerPullRequestCases } from './web-pr-support.mjs';
import { externalPrompt } from '../product/composition/dist/external-prompt.js';
import { externalJobCases } from './web-external-jobs.mjs';
import { externalWindowCases, promptCases } from './web-external-window.mjs';
import { projectReply } from '../services/web/dist/projection.js';
import {
  approvalCase,
  approvalRestartCases,
  approvedDelegation,
  assignmentCase,
  delegationCases,
} from './web-delegation-support.mjs';

const secret = 'temporary-only-' + randomUUID();
const source = (adapter = 'hmac', options = {}) => ({
  action: 'externalSourceSave',
  key: randomUUID(),
  adapter,
  name: '留言板',
  source: 'site',
  kind: 'website',
  description: '网站留言',
  path: '/hooks/posts',
  ...options,
});
const inbox = { action: 'externalEvents', after: 0 };
const directory = { action: 'externalSources' };
const change = (s, state) => ({
  action: 'externalSourceChange',
  key: randomUUID(),
  id: s.id,
  revision: s.revision,
  state,
});
const execute = (s) => ({ action: 'externalRun', key: randomUUID(), id: s.id, revision: s.revision });
const subscribe = (s, session) => ({
  action: 'externalSubscribe',
  key: randomUUID(),
  source: s.id,
  session,
  revision: 0,
});

async function fixture(
  fn,
  read = async () => {
    throw Error('unexpected network');
  },
) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'external-test-')));
  const root = join(base, 'state'),
    path = join(base, 'workspace');
  mkdirSync(root);
  mkdirSync(path);
  const initial = { ...identify(path, root), id: randomUUID(), revision: 1, trusted: false };
  const vault = new Map();
  let host, trust, generation;
  const request = async (method, params) =>
    host.handle(
      parseLocal({ method, params: { project: initial.id, ...params }, id: randomUUID(), jsonrpc: '2.0' }),
    );
  const stop = async () => {
    await host?.close();
    host = undefined;
  };
  const web = async (body) => request('workbench.v1', { body, trust, generation });
  async function restart(edit) {
    await host?.close();
    if (edit) {
      const db = openJournal(join(root, 'product.sqlite'), initial.id);
      try {
        db.atomic(() => edit(db));
      } finally {
        db.close();
      }
    }
    host = projectHost(
      root,
      root,
      initial,
      {
        read: (key) => vault.get(key),
        store: (key, value) => vault.set(key, value),
        remove: (key) => vault.delete(key),
      },
      { ...externalHttp, read },
    );
    if (!trust)
      trust = (await request('projects.trust', { trusted: true, revision: 1, key: randomUUID() })).revision;
    generation = 0;
    generation = (await web({ action: 'open' })).generation;
  }
  try {
    await restart();
    await fn({ web, request, restart, stop, vault, trust, root, path, project: initial.id });
  } finally {
    await host?.close();
    rmSync(base, { recursive: true, force: true });
  }
}
const post = async (url, headers, body) =>
  fetch(url, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json', connection: 'close' },
    body,
  });
function send(url, id, text, key = secret) {
  const body = JSON.stringify({ text });
  const mac = createHmac('sha256', key)
    .update(id + '\n' + body)
    .digest('hex');
  return post(url, { 'x-signature-256': 'sha256=' + mac, 'x-delivery-id': id }, body);
}
test('active signed routes survive restart, preserve delivery identity and stop on pause, delete or grant loss', async () => {
  await fixture(async ({ web, request, restart, vault, trust, root }) => {
    const first = await web(source('hmac', { secret }));
    const registry = await web(directory);
    assert(!JSON.stringify(registry).includes(secret));
    const { endpoint } = registry.sources[0];
    assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+\/hooks\/posts$/);
    assert.equal((await send(endpoint, '001', 'hello', 'wrong')).status, 401);
    assert.equal((await send(endpoint, '001', 'hello')).status, 200);
    const edited = await web(source('hmac', { ...first, name: '留言板更新' }));
    assert.equal((await web(directory)).sources[0].secretConfigured, true);
    await assert.rejects(web(change(first, 'pause')), /CONFLICT/);
    await restart();
    assert.equal((await web(directory)).sources[0].endpoint, endpoint);
    assert.equal((await send(endpoint, '001', 'hello')).status, 200);
    assert.equal((await send(endpoint, '001', 'different')).status, 400);
    assert.equal((await web(inbox)).items.length, 1);
    const paused = await web(change(edited, 'pause'));
    await assert.rejects(send(endpoint, '002', 'after pause'));
    const resumed = await web(change(paused, 'resume'));
    assert.equal((await web(directory)).sources[0].endpoint, endpoint);
    const rotated = await web(source('hmac', { ...resumed, secret: secret + '-2' }));
    assert.equal(vault.size, 1);
    assert.equal((await send(endpoint, '002', 'old')).status, 401);
    assert.equal((await send(endpoint, '002', 'new', secret + '-2')).status, 200);
    await web(change(rotated, 'delete'));
    assert.equal(vault.size, 0);
    await assert.rejects(send(endpoint, '003', 'after deletion'));
    assert.equal((await web(inbox)).items.length, 2);
    await assert.rejects(
      request('webhook.v1', {
        key: randomUUID(),
        delivery: {
          kind: 'website',
          source: 'site',
          deliveryId: '004',
          receivedAt: Date.now(),
          event: { text: 'no fallback' },
        },
      }),
      /DENIED/,
    );
    // Deletion leaves a deny-by-default tombstone. Recreating the same
    // provider/source pair clears that tombstone, gets a fresh identity and
    // can receive a new delivery immediately.
    const recreatedSecret = secret + '-3';
    const recreated = await web(source('hmac', { name: '留言板重建', secret: recreatedSecret }));
    assert.notEqual(recreated.id, rotated.id);
    const replacement = (await web(directory)).sources.find((row) => row.id === recreated.id);
    assert.equal(replacement?.endpoint, endpoint);
    assert.equal((await send(endpoint, '003', 'after recreation', secret)).status, 401);
    assert.equal((await send(endpoint, '003', 'after recreation', recreatedSecret)).status, 200);
    assert.equal((await web(inbox)).items.length, 3);
    await web(source('hmac', { secret, source: 'other', path: '/hooks/other' }));
    await request('projects.trust', { revision: trust, trusted: false, key: randomUUID() });
    await assert.rejects(send(endpoint, '005', 'revoked'));
    await assert.rejects(web(inbox), /DENIED/);
    for (const file of ['product.sqlite', 'product.sqlite-wal']) {
      const bytes = readFileSync(join(root, file));
      assert(!bytes.includes(Buffer.from(secret)));
      assert(!bytes.includes(Buffer.from(recreatedSecret)));
    }
  });
});

test('recreating a signed source does not dispatch old deliveries to new subscribers', async () => {
  await fixture(async ({ web, request, restart, trust }) => {
    const create = async (title) => (await request('conversations.create', { key: randomUUID(), title })).id;
    const first = await web(source('hmac', { secret }));
    const session = await create('Subscriber');
    await web(subscribe(first, session));
    const { endpoint } = (await web(directory)).sources[0];
    assert.equal((await send(endpoint, 'old-id', 'original')).status, 200);
    const [old] = (await web(inbox)).items;
    const original = old.targets[0].run;
    assert(original);
    await web(change(first, 'delete'));
    await restart((db) => {
      // A deployed version wrote the same delivery without a source ID or index.
      const { sourceId, ...legacy } = db.need('webhook-source', original);
      assert.equal(sourceId, first.id);
      db.put('webhook-source', original, legacy);
      db.remove('external-index:' + trust, old.id);
    });
    const replacement = await web(source('hmac', { secret, name: '新留言板' }));
    assert.deepEqual((await web(directory)).subscriptions, []);
    const later = await create('New subscriber');
    for (const id of [session, later]) await web(subscribe(replacement, id));
    await restart();
    assert.equal((await send(endpoint, 'old-id', 'original')).status, 200);
    assert.equal((await web(inbox)).items.length, 1);
    assert.equal((await request('runs.list', {})).length, 1);
    assert.equal((await send(endpoint, 'new-id', 'new message')).status, 200);
    const [current, prior] = (await web(inbox)).items;
    assert.equal(current.source, replacement.id);
    assert.equal(prior.id, old.id);
    assert.equal(current.targets.length, 2);
    await restart();
    const thread = await web({ action: 'thread', session, after: 0, watermark: 0 });
    assert.equal(thread.items.find((item) => item.id === original).externalEvent?.id, old.id);
    const second = current.targets.find((target) => target.session === session).run;
    assert.equal(thread.items.find((item) => item.id === second).externalEvent?.id, current.id);
  });
});
test('a legacy receipt keeps its own event when another source uses the same delivery number', async () => {
  await fixture(async ({ web, request, restart, trust }) => {
    const { id: session } = await request('conversations.create', { key: randomUUID(), title: 'History' });
    const deliver = async (text) => {
      const saved = await web(source('custom', { name: text }));
      await web(subscribe(saved, session));
      await request('webhook.v1', {
        key: randomUUID(),
        delivery: { kind: 'website', source: 'site', deliveryId: 'same', event: { text }, receivedAt: 88 },
      });
      return saved;
    };
    const first = await deliver('old');
    const [old] = (await web(inbox)).items;
    const run = old.targets[0].run;
    await web(change(first, 'delete'));
    const next = await deliver('new');
    const [latest] = (await web(inbox)).items;
    assert.notEqual(latest.id, old.id);
    await restart((db) => {
      const receipt = db.need('webhook-source', run);
      delete receipt.sourceId;
      db.put('webhook-source', run, receipt);
      db.remove('external-index:' + trust, old.id);
    });
    const links = async () => {
      const thread = await web({ action: 'thread', session, after: 0, watermark: 0 });
      return thread.items.map((item) => item.externalEvent?.id);
    };
    assert.deepEqual(await links(), [latest.id, old.id]);
    await restart((db) =>
      db.put('webhook-source', run, { ...db.need('webhook-source', run), sourceId: next.id }),
    );
    assert.deepEqual(await links(), [latest.id, undefined]);
  });
});
test('reclaiming an external route validates the exact prior owner and trust generation', (t) => {
  const p = { id: randomUUID(), trusted: true, revision: 3 };
  const db = openJournal(':memory:', p.id);
  t.after(() => db.close());
  const key = routeKey('website', 'site');
  const old = changeExternal(db, p, source('custom'));
  const save = () => changeExternal(db, p, source('custom'));
  assert.throws(save, /CONFLICT/);
  changeExternal(db, p, change(old, 'delete'));
  const removed = db.need('external-source', old.id);
  for (const patch of [{ id: 'other' }, { kind: 'other' }, { source: 'other' }, { trust: 4 }, { trust: 0 }]) {
    db.atomic(() => db.put('external-source', old.id, { ...removed, ...patch }));
    assert.throws(save, /CONFLICT/);
    assert.equal(db.need('external-route', key), old.id);
  }
  db.atomic(() => db.remove('external-source', old.id));
  assert.throws(save, /CONFLICT/);
  db.atomic(() => db.put('external-source', old.id, { ...removed, state: 'active', trust: 1 }));
  const current = save();
  assert.equal(db.need('external-route', key), current.id);
  assert.equal(db.need('external-source', old.id).trust, 1);
});
test('an unreadable secret is projected as unavailable and does not open a listener', async () => {
  await fixture(async ({ web, restart, vault }) => {
    await web(source('hmac', { secret }));
    const slot = vault.keys().next().value;
    assert.equal(typeof slot, 'string');
    vault.delete(slot);
    await restart();
    const row = (await web(directory)).sources[0];
    assert.equal(row.secretConfigured, false);
    assert.equal(row.issue, 'SECRET_UNAVAILABLE');
    assert.equal(row.endpoint, undefined);
  });
});
test('an online Vault revoke closes the listener and a later rotation uses only the new secret', async () => {
  await fixture(async ({ web, vault }) => {
    await web(source('hmac', { secret }));
    const before = (await web(directory)).sources[0];
    assert(before.endpoint);
    const slot = vault.keys().next().value;
    assert.equal(typeof slot, 'string');
    vault.delete(slot);
    const revoked = (await web(directory)).sources[0];
    assert.equal(revoked.endpoint, undefined);
    assert.equal(revoked.issue, 'SECRET_UNAVAILABLE');
    await assert.rejects(send(before.endpoint, 'online-revoked', 'revoked'));
    const rotatedSecret = secret + '-online-rotation';
    vault.set(slot, rotatedSecret);
    const restored = (await web(directory)).sources[0];
    assert(restored.endpoint);
    assert.equal((await send(restored.endpoint, 'online-rotated', 'new message', secret)).status, 401);
    assert.equal((await send(restored.endpoint, 'online-rotated', 'new message', rotatedSecret)).status, 200);
    assert.equal((await web(inbox)).items.length, 1);
  });
});
test('a shared port reports and accepts only readable routes without waiting for a refresh', async () => {
  await fixture(async ({ web, vault }) => {
    const a = await web(source('hmac', { secret }));
    const [slot] = vault.keys();
    const b = await web(source('custom', { secret, source: 'b', path: '/hooks/b' }));
    const lookup = async (s) => (await web(directory)).sources.find((row) => row.id === s.id);
    const first = (await lookup(a)).endpoint;
    const second = (await lookup(b)).endpoint;
    assert.equal(new URL(first).origin, new URL(second).origin);
    vault.delete(slot);
    assert.equal((await send(first, 'one', 'ignored')).status, 503);
    const unavailable = await lookup(a);
    assert.equal(unavailable.secretConfigured, false);
    assert.equal(unavailable.endpoint, undefined);
    assert.equal(unavailable.issue, 'SECRET_UNAVAILABLE');
    assert.equal((await lookup(b)).endpoint, second);
    assert.equal((await send(second, 'one', 'second')).status, 200);
    vault.set(slot, secret + '-restored');
    assert.equal((await send(first, 'one', 'first', secret + '-restored')).status, 200);
    vault.set(slot, secret + '-changed');
    assert.equal((await send(first, 'two', 'changed', secret + '-restored')).status, 401);
    assert.equal((await send(first, 'two', 'changed', secret + '-changed')).status, 200);
    assert.deepEqual(
      (await web(inbox)).items.map((r) => r.content),
      ['changed', 'first', 'second'],
    );
  });
});
test('a credential change during bind or verification cannot admit an obsolete callback', async (t) => {
  const project = { id: randomUUID(), trusted: true, revision: 3 };
  const db = openJournal(':memory:', project.id);
  let current = secret;
  let route,
    closes = 0;
  const vault = {
    read: () => {
      if (current === null) throw Error('UNAVAILABLE');
      return current;
    },
    store: () => {},
  };
  changeExternal(db, project, source('hmac', { secret }), false, vault);
  const gate = Promise.withResolvers();
  const port = {
    async listen(_, resolve) {
      route = resolve;
      await gate.promise;
      return {
        port: 32456,
        close: async () => {
          closes++;
        },
      };
    },
  };
  const runtime = externalRuntime(
    db,
    () => project,
    assert.fail,
    () => {},
    () => {},
    vault,
    port,
  );
  t.after(async () => {
    await runtime.close();
    db.close();
  });
  current = null;
  gate.resolve();
  await runtime.reconcile();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closes, 1);
  assert.equal(db.get('external-runtime', 'port'), undefined);
  current = secret;
  await runtime.reconcile();
  const captured = route('/hooks/posts');
  const delivery = { kind: 'website', source: 'site', deliveryId: 'held', event: 'held', receivedAt: 42 };
  for (const value of [null, '', 'short', ' '.repeat(16), '🚀'.repeat(8), secret + '-replacement']) {
    current = value;
    assert.throws(() => captured.accept(delivery), /DENIED|UNAVAILABLE/);
    if (value !== secret + '-replacement') assert.throws(() => route('/hooks/posts'), /UNAVAILABLE/);
  }
  assert.equal(db.get('external-head', '3'), undefined);
  route('/hooks/posts').accept(delivery);
  assert(db.get('external-head', '3'));
});
test('a closed target is recorded separately and cannot block another session or duplicate a run', async () => {
  await fixture(async ({ web, request }) => {
    const item = await web(source('custom', { secret }));
    const create = (title) => request('conversations.create', { key: randomUUID(), title });
    const first = await create('First'),
      second = await create('Second');
    const sub = await web(subscribe(item, first.id));
    await web(subscribe(item, second.id));
    await request('conversations.change', {
      key: randomUUID(),
      session: first.id,
      revision: first.revision,
      action: 'archive',
    });
    const { endpoint } = (await web(directory)).sources[0];
    const replies = await Promise.all([send(endpoint, 'one', 'hello'), send(endpoint, 'one', 'hello')]);
    assert.deepEqual(
      replies.map((r) => r.status),
      [200, 200],
    );
    const history = await web(inbox);
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0].state, 'partial');
    assert.equal(history.items[0].targets.find((t) => t.session === first.id).reason, 'CONFLICT');
    assert(history.items[0].targets.find((t) => t.session === second.id).run);
    const progress = history.items[0].targets.find((t) => t.session === second.id).state;
    assert(progress);
    const search = async (filter) => (await web({ ...inbox, filter })).items;
    assert.equal((await search({ recipient: first.id, progress })).length, 0);
    assert.equal((await search({ recipient: second.id, progress, state: 'partial' })).length, 1);
    assert.equal((await search({ recipient: first.id, state: 'partial' })).length, 1);
    assert.equal((await request('runs.list', {})).length, 1);
    await web({ ...subscribe(item, first.id), action: 'externalUnsubscribe', revision: sub.revision });
    assert.equal((await web(directory)).subscriptions.length, 1);
  });
});
test('signed GitHub, Feishu and QQ fixtures normalize to the same inbox, challenges do not dispatch', async () => {
  await fixture(async ({ web }) => {
    for (const adapter of ['github', 'feishu', 'qq'])
      await web(source(adapter, { kind: adapter, source: adapter, path: '/hooks/' + adapter, secret }));
    const registry = await web(directory);
    const url = (key) => registry.sources.find((s) => s.adapter === key).endpoint;
    const gh = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'test/example' },
      pull_request: { title: 'Pull request', number: 42, body: 'Changes' },
    });
    const headers = {
      'x-github-event': 'pull_request',
      'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(gh).digest('hex'),
    };
    assert.equal((await post(url('github'), headers, gh)).status, 200);
    assert.equal((await post(url('github'), { ...headers, 'x-github-event': 'issues' }, gh)).status, 200);
    const ts = String(Math.floor(Date.now() / 1000));
    const lark = (row) => {
      const data = JSON.stringify(row),
        nonce = randomUUID();
      const signature = createHash('sha256')
        .update(ts + nonce + secret)
        .update(data)
        .digest('hex');
      return post(
        url('feishu'),
        { 'x-lark-signature': signature, 'x-lark-request-nonce': nonce, 'x-lark-request-timestamp': ts },
        data,
      );
    };
    assert.deepEqual(await (await lark({ type: 'url_verification', challenge: 'proof' })).json(), {
      challenge: 'proof',
    });
    assert.equal(
      (
        await lark({
          header: { event_id: 'message-1', event_type: 'im.message.receive_v1' },
          event: { message: { content: JSON.stringify({ text: '飞书留言' }) } },
        })
      ).status,
      200,
    );
    const key = createPrivateKey({
      format: 'der',
      type: 'pkcs8',
      key: Buffer.concat([
        Buffer.from('302e020100300506032b657004220420', 'hex'),
        Buffer.from(secret.slice(0, 32)),
      ]),
    });
    const fromQQ = (body) =>
      post(
        url('qq'),
        {
          'x-signature-timestamp': ts,
          'x-signature-ed25519': sign(null, Buffer.from(ts + body), key).toString('hex'),
        },
        body,
      );
    const validate = JSON.stringify({ op: 13, d: { event_ts: ts, plain_token: 'challenge' } });
    assert.equal((await post(url('qq'), {}, validate)).status, 401);
    const challenge = await fromQQ(validate);
    assert.deepEqual(await (await fromQQ(JSON.stringify({ op: 1, d: 5 }))).json(), { op: 11, d: 5 });
    assert(
      verify(
        null,
        Buffer.from(ts + 'challenge'),
        key,
        Buffer.from((await challenge.json()).signature, 'hex'),
      ),
    );
    const qq = JSON.stringify({ op: 0, t: 'C2C_MESSAGE_CREATE', d: { id: 'qq-msg', content: 'QQ 留言' } });
    const signature = sign(null, Buffer.from(ts + qq), key).toString('hex');
    const qqHeaders = { 'x-signature-timestamp': ts, 'x-signature-ed25519': signature };
    assert.equal((await post(url('qq'), qqHeaders, qq + ' ')).status, 401);
    assert.deepEqual(await (await post(url('qq'), qqHeaders, qq)).json(), { op: 12, d: 0 });
    const items = (await web(inbox)).items;
    assert.deepEqual(
      items.map((x) => x.content),
      ['QQ 留言', '飞书留言', 'test/example #42 opened\nPull request\nChanges'],
    );
  });
});
test('HTTPS pulls deduplicate documents and discard stale reads across pause and restart', async () => {
  let reads = 0;
  const gate = Promise.withResolvers();
  await fixture(
    async ({ web, restart }) => {
      const s = await web(source('url', { url: 'https://example.com/board' }));
      for (const url of ['http://example.org', 'https://example.org/?token=test', 'https://a:b@example.com'])
        await assert.rejects(web(source('url', { ...s, url })));
      for (let i = 0; i < 2; i++) {
        await web(execute(s));
        await delay(20);
        assert.equal((await web(inbox)).items.length, 1);
        assert.equal((await web(directory)).sources[0].issue, undefined);
      }
      await web(execute(s));
      const paused = await web(change(s, 'pause'));
      gate.resolve('late result');
      await delay(20);
      assert.equal((await web(inbox)).items.length, 1);
      const resumed = await web(change(paused, 'resume'));
      await web(execute(resumed));
      await restart();
      await delay(20);
      assert.equal(reads, 4);
      assert.equal((await web(directory)).sources[0].issue, 'INTERRUPTED');
    },
    async () => {
      reads++;
      if (reads === 3) return gate.promise;
      if (reads === 4) return new Promise(() => {});
      return 'first';
    },
  );
  for (const address of ['127.0.0.1', '169.254.169.254', '192.168.1.1', '10.0.0.1', '172.16.0.2', '[::1]'])
    await assert.rejects(externalHttp.read('https://' + address, AbortSignal.timeout(500)), /DENIED/);
  const now = new Date(2026, 2, 1, 9, 0).getTime();
  assert.equal(nextTime(now, 'every:10'), now + 600000);
  assert.equal(new Date(nextTime(now, '09:00')).getDate(), 2);
});
test('a committed URL delivery is recovered when the completion marker was lost', async () => {
  await fixture(
    async ({ web, stop, restart, project, root }) => {
      const sourceRow = await web(source('url', { url: 'https://example.com/recovery' }));
      await web(execute(sourceRow));
      await stop();
      const db = openJournal(join(root, 'product.sqlite'), project);
      try {
        const saved = db.need('external-source', sourceRow.id);
        const job = db.need('external-job', sourceRow.id);
        const deliveryId = 'url-' + digest([saved.id, saved.revision, job.slot]);
        deliverEvent(
          db,
          { id: project, trusted: true, revision: saved.trust },
          saved,
          {
            kind: saved.kind,
            source: saved.source,
            deliveryId,
            receivedAt: db.now(),
            event: { text: 'already published' },
          },
          () => {
            throw Error('no subscribers');
          },
        );
        db.atomic(() => db.put('external-job', sourceRow.id, { ...job, issue: 'READING' }));
      } finally {
        db.close();
      }
      await restart();
      assert.equal((await web(directory)).sources[0].issue, undefined);
      assert.deepEqual(
        (await web(inbox)).items.map((item) => item.content),
        ['already published'],
      );
    },
    async () => new Promise(() => {}),
  );
});

externalJobCases(test, { source, execute });

test('a restored website is an update, and nested JSON credentials never enter the inbox', async () => {
  const values = ['one', 'two', 'two', 'one', JSON.stringify([{ api_key: secret }])];
  await fixture(
    async ({ web, restart }) => {
      const s = await web(source('url', { url: 'https://example.com/news' }));
      for (let i = 0; i < 5; i++) {
        if (i === 2) await restart();
        await web(execute(s));
        await delay(10);
      }
      const history = await web(inbox);
      assert.deepEqual(
        history.items.map((e) => e.content),
        ['[内容已脱敏]', 'one', 'two', 'one'],
      );
      assert.equal(new Set(history.items.map((e) => e.id)).size, 4);
      assert(!JSON.stringify(history).includes(secret));
    },
    async () => values.shift(),
  );
});

test('a reporter reads only deliveries in its current subscription, even across restart and unrelated traffic', async () => {
  await fixture(async ({ web, request, restart }) => {
    const report = await web(source('agent', { task: '汇总订阅消息' }));
    const { producer } = (await web(directory)).sources[0];
    await assert.rejects(web(subscribe(report, producer)), /CONFLICT/);
    const board = await web(source('custom', { source: 'board' }));
    await web(source('custom', { source: 'other', path: '/hooks/other' }));
    const post = (source, text) =>
      request('webhook.v1', {
        key: randomUUID(),
        delivery: {
          kind: 'website',
          source,
          deliveryId: randomUUID(),
          event: { text },
          receivedAt: Date.now(),
        },
      });
    const subscription = await web(subscribe(board, producer));
    await post('board', 'old subscription');
    await web({
      ...subscribe(board, producer),
      action: 'externalUnsubscribe',
      revision: subscription.revision,
    });
    await web(subscribe(board, producer));
    await post('board', 'current observation');
    for (let i = 0; i < 17; i++) await post('other', 'unrelated');
    await restart();
    await web(execute(report));
    const thread = await web({ action: 'thread', session: producer, after: 0, watermark: 0 });
    const input = thread.items.find((t) => t.input.includes('汇总订阅消息')).input;
    assert.match(input, /current observation/);
    assert.doesNotMatch(input, /unrelated|old subscription/);
    await web(change(report, 'delete'));
    assert.equal((await web(directory)).subscriptions.length, 0);
  });
});
test('Main management validates arguments and revisions, freezes credentials, and replays an action once', () => {
  const base = mkdtempSync(join(tmpdir(), 'external-intent-'));
  const p = { id: randomUUID(), revision: 1, trusted: true };
  const db = openJournal(join(base, 'test.sqlite'), p.id);
  try {
    const command = (raw) => agentCommand(db, p, 'main', raw);
    const raw = {
      operation: 'create',
      provider: 'daily',
      adapter: 'agent',
      name: 'Morning',
      kind: 'digest',
      task: 'Write a report',
      path: '/daily',
    };
    for (const extra of [{ secret }, { credential: secret }, { token: secret }])
      assert.throws(() => command({ ...raw, ...extra }));
    const create = command(raw);
    const act = (b) => changeExternal(db, p, b, true);
    const created = act(create);
    assert.deepEqual(act(create), created);
    assert.equal(db.list('external-source').length, 1);
    const resume = command({ operation: 'resume', source: created.id, revision: 1 });
    assert.throws(() => act(resume), /DENIED/);
    const approved = changeExternal(db, p, change(created, 'resume'));
    assert.throws(() => act(resume), /CONFLICT/);
    const pause = command({ operation: 'pause', source: created.id, revision: approved.revision });
    assert.equal(act(pause).revision, 3);
    assert.equal(act(pause).revision, 3);
  } finally {
    db.close();
    rmSync(base, { recursive: true, force: true });
  }
});

test('the inbox pages by immutable sequence and redacts structured credentials and large text', async () => {
  await fixture(async ({ web, request }) => {
    await web(source('custom'));
    const deliver = (id, event) =>
      request('webhook.v1', {
        key: randomUUID(),
        delivery: { kind: 'website', source: 'site', deliveryId: String(id), event, receivedAt: Date.now() },
      });
    await deliver(1, { data: { token: 'sensitive-credential' } });
    await deliver(2, { text: '界'.repeat(24010) });
    for (let i = 3; i <= 18; i++) await deliver(i, { text: String(i) });
    const page = await web(inbox);
    assert.equal(page.items.length, 16);
    assert(page.next);
    await deliver(19, { text: 'new' });
    const tail = await web({ ...inbox, after: page.next });
    assert.deepEqual(
      tail.items.map((r) => r.deliveryId),
      ['2', '1'],
    );
    assert.equal(tail.next, null);
    assert(tail.items[0].truncated);
    assert.equal(tail.items[0].content.length, 24000);
    assert.equal(tail.items[1].content, '[内容已脱敏]');
  });
});

test('authenticated repository webhooks separate review, merge and remote test results across restarts', async () => {
  await fixture(async ({ web, request, restart }) => {
    const saved = await web(source('github', { kind: 'github', secret }));
    const { endpoint } = (await web(directory)).sources[0];
    const repo = { repository: { full_name: 'org/repo' }, sender: { login: 'alice' } };
    const sha = '7b'.repeat(20),
      baseSha = '8a'.repeat(20),
      mergeSha = '2f'.repeat(20);
    const pull = {
      number: 23,
      state: 'closed',
      title: 'Dashboard',
      body: 'Review the graph',
      merged: false,
      head: { ref: 'charts', sha, repo: { full_name: 'fork/repo' } },
      base: { ref: 'main', sha: baseSha },
      merge_commit_sha: mergeSha,
      html_url: 'https://bad.example/ignored',
    };
    const hook = async (data, event = 'pull_request') => {
      const body = JSON.stringify({ ...repo, ...data });
      const result = await post(
        endpoint,
        {
          'x-github-event': event,
          'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
        },
        body,
      );
      assert.equal(result.status, 200);
    };
    const search = async (filter) => (await web({ ...inbox, filter })).items;
    const closed = { action: 'closed', pull_request: pull };
    await hook(closed);
    assert.equal((await search({ topic: 'merged' })).length, 0);
    assert.equal((await search({ query: mergeSha })).length, 0);
    await hook({
      action: 'submitted',
      pull_request: pull,
      review: { state: 'changes_requested', commit_id: baseSha, body: 'Add tests' },
    });
    await hook({
      action: 'completed',
      check_run: {
        name: 'web-ci',
        head_sha: sha,
        status: 'completed',
        conclusion: 'failure',
        pull_requests: [{ number: 23 }],
      },
    });
    await hook({ state: 'success', sha });
    await hook({
      issue: { number: 5, title: 'Question', body: JSON.stringify({ configuration: { api_key: secret } }) },
    });
    const old = await web(inbox);
    assert.equal(old.items.length, 5);
    assert(!JSON.stringify(old).includes(secret));
    assert(!JSON.stringify(old).includes('bad.example'));
    assert.equal(old.items[0].content, '[内容已脱敏]');
    assert.equal(old.items[1].content, 'org/repo alice');
    assert.equal(
      (await search({ topic: 'review', query: 'changes_requested' }))[0].community.reviewSha,
      baseSha,
    );
    assert.equal((await search({ topic: 'check', query: sha.slice(0, 11).toUpperCase() })).length, 2);
    assert.equal((await search({ topic: 'check', query: 'web-ci' }))[0].community.conclusion, 'failure');
    const projection = (version, value = old) =>
      projectReply(
        { version, body: inbox, project: old.project, trust: old.trust, generation: old.generation },
        value,
      );
    assert.equal(projection('1.49.0').items[0].category, 'community');
    assert(!('community' in projection('1.49.0').items[0]));
    assert.equal(projection('1.50.0').items[0].community.type, 'issue');
    const invalid = structuredClone(old);
    invalid.items[0].community.repository = '../bad';
    assert.throws(() => projection('1.50.0', invalid), /INVALID/);
    const create = async (title) => (await request('conversations.create', { key: randomUUID(), title })).id;
    const first = await create('Product'),
      second = await create('Review');
    for (const session of [first, second]) await web(subscribe(saved, session));
    await restart();
    await hook(closed, 'issues');
    assert.equal((await request('runs.list', {})).length, 0);
    const merged = { action: 'closed', pull_request: { ...pull, merged: true } };
    await hook(merged);
    await restart();
    await hook(merged, 'push');
    const [entry] = await search({ topic: 'merged', query: mergeSha, recipient: first });
    assert.equal(entry.community.baseSha, baseSha);
    assert.equal(entry.community.sha, sha);
    assert.deepEqual(new Set(entry.targets.map((t) => t.session)), new Set([first, second]));
    assert.equal((await search({ topic: 'pull_request', query: 'charts' })).length, 2);
    assert.equal((await search({ topic: 'merged' })).length, 1);
    assert.equal((await request('runs.list', {})).length, 2);
    for (const session of [first, second]) {
      const thread = await web({ action: 'thread', session, after: 0, watermark: 0 });
      assert(thread.items.some((t) => t.input.includes(mergeSha) && t.input.includes('Dashboard')));
    }
  });
});

registerPullRequestCases(test, { fixture, source, subscribe, secret, inbox });

test('the HTTP listener recognizes the exact legacy issue receipt but SDK callers cannot change its content', async () => {
  await fixture(async ({ web, request, restart }) => {
    const saved = await web(source('github', { kind: 'github', secret }));
    const { endpoint } = (await web(directory)).sources[0];
    const body = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'org/repo' },
      issue: { number: 2, title: 'Legacy' },
    });
    const delivery = {
      kind: 'github',
      source: 'site',
      thread: 'org/repo#2',
      deliveryId: 'body-' + createHash('sha256').update(body).digest('hex'),
      receivedAt: Date.now(),
      event: { name: 'issues', action: 'opened', repository: 'org/repo', number: 2, title: 'Legacy' },
    };
    const dispatch = (event) =>
      request('webhook.v1', {
        rule: 'external-' + saved.id + '-' + saved.revision,
        key: randomUUID(),
        delivery: { ...delivery, event },
      });
    await dispatch(delivery.event);
    await restart();
    const session = await request('conversations.create', { key: randomUUID(), title: 'Later' });
    await web(subscribe(saved, session.id));
    const redeliver = () =>
      post(
        endpoint,
        {
          'x-github-event': 'issues',
          'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
        },
        body,
      );
    assert.equal((await redeliver()).status, 200);
    await assert.rejects(
      dispatch({ ...delivery.event, community: { type: 'issue', repository: 'org/repo' } }),
      /CONFLICT/,
    );
    await assert.rejects(dispatch({ ...delivery.event, title: 'Changed' }), /CONFLICT/);
    await web(change(saved, 'delete'));
    const replacement = await web(source('github', { kind: 'github', secret }));
    await web(subscribe(replacement, session.id));
    await assert.rejects(dispatch(delivery.event), /DENIED/);
    assert.equal((await redeliver()).status, 200);
    await restart();
    assert.equal((await redeliver()).status, 200);
    const rows = (await web(inbox)).items;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].community, undefined);
    assert.equal(rows[0].targets.length, 0);
    assert.equal((await request('runs.list', {})).length, 0);
  });
});
test('Gitee password callbacks accept Issue and PR bodies once, discard raw fields and project old clients', async () => {
  await fixture(async ({ web, request, restart }) => {
    await assert.rejects(web(source('gitee', { kind: 'website', secret })), /INVALID/);
    const saved = await web(source('gitee', { kind: 'gitee', secret, source: 'portal' }));
    const registry = await web(directory);
    const { endpoint, category } = registry.sources[0];
    assert.equal(category, 'community');
    const headers = { 'x-gitee-event': 'Pull Request Hook', 'x-gitee-token': secret };
    const repo = {
      repository: { full_name: 'example/portal' },
      sender: { login: 'alice' },
      password: secret,
    };
    const pr = JSON.stringify({
      ...repo,
      action: 'open',
      pull_request: { number: 72, title: 'New page', body: 'review request' },
    });
    for (const token of ['', 'wrong', secret.slice(1) + 'a'])
      assert.equal((await post(endpoint, { ...headers, 'x-gitee-token': token }, pr)).status, 401);
    assert.equal((await post(endpoint, headers, pr)).status, 200);
    const sub = await request('conversations.create', { key: randomUUID(), title: 'Review' });
    await web(subscribe(saved, sub.id));
    await restart();
    assert.equal((await post(endpoint, { ...headers, 'x-gitee-event': 'Issue Hook' }, pr)).status, 200);
    const issue = JSON.stringify({
      ...repo,
      action: 'update',
      issue: { number: 'I19AB', title: 'Crash', body: 'Initial' },
      comment: { body: 'New comment' },
    });
    assert.equal((await post(endpoint, { ...headers, 'x-gitee-event': 'Note Hook' }, issue)).status, 200);
    const page = await web(inbox);
    assert.deepEqual(
      page.items.map((r) => r.content),
      [
        'example/portal #I19AB update alice\nCrash\nNew comment',
        'example/portal #72 open alice\nNew page\nreview request',
      ],
    );
    assert(!JSON.stringify(page).includes(secret));
    assert.equal(page.items[0].targets[0].session, sub.id);
    assert.equal(page.items[1].targets.length, 0);
    assert.equal((await request('runs.list', {})).length, 1);
    const project = (body, value) =>
      projectReply(
        { version: '1.47.0', body, project: value.project, trust: value.trust, generation: value.generation },
        value,
      );
    const legacy = project(directory, registry);
    assert(!('category' in legacy.sources[0]));
    assert.equal(legacy.sources[0].adapter, 'custom');
    assert(!('category' in project(inbox, page).items[0]));
    assert(!('community' in project(inbox, page).items[0]));
    assert.equal(page.items[0].community.type, 'issue_comment');
    assert.equal(page.items[0].community.number, 'I19AB');
    const merge = JSON.stringify({
      ...repo,
      action: 'merge',
      pull_request: { number: 72, state: 'merged', merge_commit_sha: 'a'.repeat(40) },
    });
    assert.equal((await post(endpoint, headers, merge)).status, 200);
    const { items } = await web({ ...inbox, filter: { topic: 'merged' } });
    assert.equal(items.length, 1);
    assert.equal(items[0].community.mergeSha, 'a'.repeat(40));
    assert(!JSON.stringify(items).includes(secret));
    await assert.rejects(web(source('custom', { ...saved, kind: 'gitee', source: 'portal' })), /CONFLICT/);
  });
});

test('search walks past empty intervals and deleted sources without losing historical labels or replaying deliveries', async () => {
  await fixture(async ({ web, request, restart }) => {
    const site = await web(source('custom', { kind: 'wecom', source: 'portal', name: '企业消息' }));
    const send = (id, text) =>
      request('webhook.v1', {
        key: randomUUID(),
        delivery: {
          kind: 'wecom',
          source: 'portal',
          deliveryId: 'evt-' + id,
          event: { text },
          receivedAt: 1000 + id,
        },
      });
    for (let i = 0; i < 301; i++) await send(i, i === 0 ? 'First message · 故障 A' : 'Notification ' + i);
    await web(change(site, 'delete'));
    await restart();
    const filter = {
      state: 'received',
      category: 'chat',
      query: ' FIRST  企业消息  故障  portal ',
      source: site.id,
    };
    let after = 0,
      scans = 0;
    const pages = [];
    do {
      const page = await web({ ...inbox, after, filter });
      assert(!after || !page.next || page.next < after);
      pages.push(...page.items);
      after = page.next;
      scans++;
    } while (after);
    assert.equal(scans, 3);
    assert.deepEqual(
      pages.map((r) => r.deliveryId),
      ['evt-0'],
    );
    assert.equal(pages[0].name, '企业消息');
    assert.equal((await web({ ...inbox, filter: { query: 'EVT-300', since: 1300 } })).items.length, 1);
    assert.equal((await web({ ...inbox, filter: { since: 1301 } })).items.length, 0);
    assert.equal((await web({ ...inbox, filter: { category: 'website' } })).items.length, 0);
    assert.equal((await request('runs.list', {})).length, 0);
  });
});

test('progress snapshot includes only bound delivery targets from visible sources and the approved head', (t) => {
  const db = openJournal(':memory:', 'project');
  t.after(() => db.close());
  db.atomic(() => {
    for (let i = 1; i <= 2000; i++) {
      const run = 'run-' + i;
      const session = i % 2 ? 'peer' : 'self';
      const source = i % 4 ? 'site' : 'private';
      db.put('external-page:3', String(i), {
        item: { source, targets: [{ session, run }], content: 'foo'.repeat(256) },
      });
      db.put('run', run, {
        id: run,
        project: i === 2 ? 'other' : 'project',
        session: i === 6 ? 'peer' : session,
        state: 'completed',
        answer: 'private answer',
      });
      db.put('binding', run, { trust: i === 10 ? 4 : 3 });
    }
  });
  assert.equal(db.deliveryProgress(3, 2000).length, 1997);
  assert.deepEqual(db.deliveryProgress(3, 2000, { session: 'self', sources: [] }), []);
  const visible = db.deliveryProgress(3, 1997, { session: 'self', sources: ['site'] });
  assert.equal(visible.length, 496);
  assert(visible.every(([id, state]) => state === 'completed' && Number(id.slice(4)) % 4 === 2));
  assert(!JSON.stringify(visible).includes('private answer'));
});

test('Agent archive queries are bound to the approved generation and actual Worker recipients', (t) => {
  const project = { id: randomUUID(), trusted: true, revision: 3 };
  const db = openJournal(':memory:', project.id);
  t.after(() => db.close());
  const chat = (name) => db.atomic(() => createConversation(db, 3, name).id);
  const main = chat('Main');
  db.atomic(() => db.put('session-family', main, { trust: 3, family: 'super' }));
  const report = changeExternal(
    db,
    project,
    source('agent', { source: 'digest', task: 'Summarize updates' }),
  );
  const worker = db.need('external-source', report.id).producer;
  const site = changeExternal(db, project, source('custom'));
  const row = db.need('external-source', site.id);
  const add = (text) =>
    deliverEvent(
      db,
      project,
      row,
      {
        kind: row.kind,
        source: row.source,
        deliveryId: randomUUID(),
        receivedAt: Date.now(),
        event: { text },
      },
      ({ session }) => {
        const id = randomUUID();
        db.put('run', id, { id, project: project.id, session, state: 'completed' });
        db.put('binding', id, { trust: 3 });
        return id;
      },
    );
  add('Unsubscribed history');
  const hidden = db.need('external-head', '3');
  const old = db.need('external-page:3', String(hidden));
  delete old.item.category;
  db.atomic(() => db.put('external-page:3', String(hidden), old));
  const a = changeExternal(db, project, subscribe(site, worker));
  changeExternal(db, project, subscribe(site, main));
  add('界'.repeat(1599) + '🚀' + 'detail in the tail');
  changeExternal(db, project, {
    ...subscribe(site, worker),
    action: 'externalUnsubscribe',
    revision: a.revision,
  });
  for (let i = 0; i < 140; i++) add('Private ' + i);
  changeExternal(db, project, subscribe(site, worker));
  let valid = true;
  const approve = (session) =>
    JSON.parse(JSON.stringify(approvedExternal(db, 3, session, session === worker)));
  const access = (session, snapshot = approve(session), local = true) =>
    externalCapabilities(
      db,
      project,
      { project: project.id, session, id: 'review-1' },
      snapshot,
      session === worker,
      local,
      () => valid,
    );
  const lookup = ({ external }, args = {}, name = 'list_external_events') =>
    queryRecords([], name, JSON.stringify(args), [], external);
  const head = approve(main),
    grant = access(main, head),
    limited = access(worker);
  assert(!limited.manageExternal);
  const history = lookup(grant, { query: 'unsubscribed' });
  assert.equal(history.records.length, 0);
  assert(history.next);
  const prior = lookup(grant, { offset: history.next, query: 'UNSUBSCRIBED  留言板 SITE', source: site.id });
  assert.equal(prior.records[0].category, 'website');
  assert.equal(prior.records[0].content, 'Unsubscribed history');
  assert.equal(prior.records[0].targets.length, 0);
  const unclaimed = { category: 'website', state: 'received', since: prior.records[0].receivedAt };
  assert.equal(lookup(grant, { ...unclaimed, offset: history.next }).records[0].sequence, hidden);
  assert.equal(
    lookup(grant, { ...unclaimed, sequence: hidden, since: unclaimed.since + 1 }).records.length,
    0,
  );
  assert.equal(lookup(grant, { ...unclaimed, sequence: hidden, recipient: main }).records.length, 0);
  const directoryQuery = (g, args) => lookup(g, args, 'list_external_sources').records.map((r) => r.id);
  const subscriptions = { category: 'website', state: 'active', adapter: 'custom', subscription: 'mine' };
  assert.deepEqual(
    directoryQuery(grant, { ...subscriptions, recipient: worker, query: '留言 /hooks/posts' }),
    [site.id],
  );
  assert.deepEqual(directoryQuery(limited, { ...subscriptions, recipient: main }), []);
  assert.deepEqual(directoryQuery(limited, { query: main }), []);
  assert.deepEqual(directoryQuery(grant, { category: 'agent', subscription: 'none', query: 'summarize' }), [
    report.id,
  ]);
  assert.deepEqual(directoryQuery(grant, { subscription: 'subscribed' }), [site.id]);
  assert.deepEqual(directoryQuery(grant, { subscription: 'none', recipient: main }), []);
  const page = lookup(limited, { offset: history.next, query: 'detail' });
  const [entry] = page.records;
  assert.equal(entry.targets.length, 1);
  assert.equal(entry.targets[0].session, worker);
  const selected = { sequence: entry.sequence, recipient: worker, progress: 'completed', state: 'delivered' };
  const [recalled] = lookup(grant, selected).records;
  assert.equal(recalled.targets.length, 2);
  assert.equal(lookup(limited, selected).records[0].targets[0].state, 'completed');
  assert.deepEqual(lookup(limited, { ...selected, recipient: main }).records, []);
  const workerRun = entry.targets[0].run;
  const otherRun = recalled.targets.find((t) => t.session === main).run;
  assert(!JSON.stringify(limited.external).includes(otherRun));
  db.atomic(() => db.put('run', workerRun, { ...db.need('run', workerRun), state: 'running' }));
  assert.equal(lookup(access(main, JSON.parse(JSON.stringify(head))), selected).records.length, 1);
  assert.deepEqual(lookup(access(main), selected).records, []);
  assert.equal(lookup(access(main), { ...selected, recipient: main }).records.length, 1);
  assert.equal(lookup(access(worker), { ...selected, progress: 'running' }).records.length, 1);
  const legacy = structuredClone(head);
  delete legacy.archive.progress;
  const unknown = lookup(access(main, legacy), selected);
  assert.deepEqual(unknown.records, []);
  assert.equal(unknown.unknownProgress, 1);
  assert(entry.content.endsWith('🚀'));
  assert.equal(
    lookup(limited, { sequence: entry.sequence, start: entry.nextContent }).records[0].content,
    'detail in the tail',
  );
  assert.equal(lookup(limited, { sequence: hidden }).records.length, 0);
  assert(!JSON.stringify(lookup(limited, { query: 'private' })).includes('Private'));
  assert.equal(
    lookup(grant, { query: '留言  CUSTOM site', source: site.id }, 'list_external_sources').records.length,
    1,
  );
  assert.equal(
    lookup(grant, { query: '留言 missing', source: site.id }, 'list_external_sources').records.length,
    0,
  );
  add('after approval');
  assert.equal(lookup(grant, { query: 'after approval' }).records.length, 0);
  assert.equal(lookup(access(main), { query: 'after approval' }).records.length, 1);
  for (const args of [
    { sequence: db.need('external-head', '3') },
    { start: 1 },
    { sequence: entry.sequence, start: 90000 },
    { offset: 1, sequence: 1 },
    { query: 'x'.repeat(257) },
    { source: null },
    { topic: 'unknown' },
    { session: main },
    { recipient: ' ' },
    { category: 'other' },
    { state: 'active' },
    { progress: 'delivered' },
    { adapter: 'custom' },
    { subscription: 'mine' },
    { since: -1 },
    { since: Number.MAX_SAFE_INTEGER + 1 },
    { since: null },
    { since: '0' },
    { since: 1.5 },
  ])
    assert.throws(() => lookup(grant, args));
  for (const args of [
    { subscription: 'all' },
    { state: 'delivered' },
    { category: null },
    { recipient: [] },
    { adapter: 'unknown' },
    { progress: 'running' },
    { topic: 'issue' },
    { since: 1 },
    { sequence: hidden },
    { start: 0 },
    { future: 'field' },
  ])
    assert.throws(() => directoryQuery(grant, args), /DENIED/);
  const oldApproval = { ...head };
  delete oldApproval.archive;
  assert(!access(main, oldApproval).external.readPage);
  assert.throws(() => lookup(access(worker, head)), /DENIED/);
  assert.throws(() => lookup(access(worker, head), {}, 'list_external_sources'), /DENIED/);
  assert.throws(() => lookup(access(main, head, false)));
  const repo = changeExternal(
    db,
    project,
    source('github', { source: 'repo', kind: 'github', path: '/hooks/repo' }),
  );
  const code = db.need('external-source', repo.id);
  const send = (sha, merged) =>
    deliverEvent(
      db,
      project,
      code,
      {
        kind: 'github',
        source: 'repo',
        deliveryId: randomUUID(),
        receivedAt: Date.now(),
        event: {
          title: 'Update',
          repository: 'org/studio',
          community: { type: 'pull_request', repository: 'org/studio', merged, sha },
        },
      },
      ({ session }) => {
        const id = randomUUID();
        db.put('run', id, { id, project: project.id, session, state: 'completed' });
        db.put('binding', id, { trust: 3 });
        return id;
      },
    );
  send('b'.repeat(40), true);
  changeExternal(db, project, subscribe(repo, worker));
  send('c'.repeat(40), false);
  send('e'.repeat(40), true);
  const filter = { topic: 'merged', source: repo.id };
  assert.equal(lookup(access(main), filter).records.length, 2);
  assert.equal(lookup(grant, filter).records.length, 0);
  const assigned = lookup(access(worker), filter).records;
  assert.equal(assigned.length, 1);
  assert.equal(assigned[0].community.sha, 'e'.repeat(40));
  assert.equal(lookup(access(worker), { topic: 'pull_request', query: 'CCCCCCCC' }).records.length, 1);
  const fallback = approve(main);
  delete fallback.archive;
  assert.equal(lookup(access(main, fallback), { ...filter, query: 'EEEEEEEE  github' }).records.length, 1);
  assert.equal(
    lookup(access(main, fallback), { ...filter, recipient: worker, progress: 'completed' }).records.length,
    1,
  );
  assert.equal(
    lookup(access(main, fallback), { ...filter, recipient: main, progress: 'completed' }).records.length,
    0,
  );
  // A Worker must not be able to infer a failed sibling delivery by filtering
  // for partial fan-out, even when resuming an older snapshot.
  deliverEvent(
    db,
    project,
    row,
    {
      kind: row.kind,
      source: row.source,
      deliveryId: randomUUID(),
      receivedAt: Date.now(),
      event: 'mixed',
    },
    ({ session }) => {
      if (session === main) throw Error('CONFLICT');
      const id = randomUUID();
      db.put('run', id, { id, project: project.id, session, state: 'queued' });
      db.put('binding', id, { trust: 3 });
      return id;
    },
  );
  const partial = { query: 'mixed', state: 'partial' };
  assert.equal(lookup(access(main), { ...partial, progress: 'queued', recipient: worker }).records.length, 1);
  assert.deepEqual(lookup(access(main), { ...partial, progress: 'queued', recipient: main }).records, []);
  const workerSnapshot = approve(worker);
  assert.equal(workerSnapshot.events[0].state, 'delivered');
  for (const archived of [true, false]) {
    const legacyWorker = structuredClone(workerSnapshot);
    legacyWorker.events[0].state = 'partial';
    if (!archived) delete legacyWorker.archive;
    const self = access(worker, legacyWorker);
    assert.deepEqual(lookup(self, partial).records, []);
    assert.equal(lookup(self, { query: 'mixed', state: 'delivered' }).records[0].targets.length, 1);
  }
  changeExternal(db, project, change(site, 'delete'));
  assert.equal(lookup(grant, { sequence: hidden }).records[0].content, 'Unsubscribed history');
  valid = false;
  assert.throws(() => lookup(grant), /DENIED/);
  assert.throws(() => lookup(grant, {}, 'list_external_sources'), /DENIED/);
});

test('Main sees only its own changes after approval, without duplicating a source or subscription', (t) => {
  const p = { id: randomUUID(), trusted: true, revision: 1 };
  const db = openJournal(':memory:', p.id);
  t.after(() => db.close());
  const session = db.atomic(() => createConversation(db, 1, 'Super').id);
  db.atomic(() => db.put('session-family', session, { trust: 1, family: 'super' }));
  const snapshot = approvedExternal(db, 1, session, false);
  const run = { id: randomUUID(), project: p.id, session };
  let changes = 0;
  let valid = true;
  const { external, manageExternal: manage } = externalCapabilities(
    db,
    p,
    run,
    snapshot,
    false,
    true,
    () => valid,
    undefined,
    () => {
      changes++;
    },
  );
  const list = () => queryRecords([], 'list_external_sources', '{}', [], external).records;
  const other = changeExternal(db, p, source('custom'));
  const create = { operation: 'create', name: '活动留言板', adapter: 'hmac' };
  const saved = manage(create);
  assert.deepEqual(manage({ ...create, description: '', kind: 'website' }), saved);
  assert.equal(changes, 1);
  assert.equal(db.list('external-source').length, 2);
  assert.deepEqual(
    list().map((s) => s.id),
    [saved.id],
  );
  assert(!JSON.stringify(list()).includes(other.id));
  assert.throws(() => manage({ operation: 'pause', source: other.id, revision: 1 }), /DENIED/);
  const add = { operation: 'subscribe', source: saved.id };
  const subscribed = manage(add);
  assert.deepEqual(manage({ ...add, session, revision: 0 }), subscribed);
  assert.equal(changes, 2);
  assert.deepEqual(list()[0].subscriptions, [{ session, revision: subscribed.revision }]);
  const paused = manage({ operation: 'pause', source: saved.id, revision: saved.revision });
  assert.equal(list()[0].state, 'paused');
  assert.equal(list()[0].revision, paused.revision);
  assert.equal(list()[0].subscriptions.length, 1);
  manage({ operation: 'unsubscribe', source: saved.id, revision: subscribed.revision });
  assert.deepEqual(list()[0].subscriptions, []);
  const again = manage(add);
  assert(again.revision > subscribed.revision);
  assert.equal(list()[0].subscriptions.length, 1);
  const reporter = manage({ operation: 'create', adapter: 'agent', name: '报告', task: '汇总' });
  manage({ ...add, session: reporter.producer });
  assert.equal(list()[0].subscriptions.length, 2);
  manage({ operation: 'delete', source: reporter.id, revision: reporter.revision });
  assert.equal(list()[0].subscriptions.length, 1);
  manage({ operation: 'delete', source: saved.id, revision: paused.revision });
  assert.deepEqual(list(), []);
  assert.deepEqual(snapshot.sources, []);
  assert.equal(snapshot.archive.head, 0);
  valid = false;
  assert.throws(() => manage(create), /DENIED/);
});

test(
  'the assignment is bound to the approved developer, grant, spending limits and source operation',
  assignmentCase,
);
delegationCases(fixture, test);
test('approval prompt preserves the message suffix for source and later Super queries', () =>
  fixture(approvalCase));
test('approved Super dispatches a separately metered Worker through an intercepted provider', (t) =>
  approvedDelegation(t, fixture));
approvalRestartCases(fixture, test);

promptCases(test, externalPrompt);
externalWindowCases(test, { fixture, source, subscribe, execute, inbox });

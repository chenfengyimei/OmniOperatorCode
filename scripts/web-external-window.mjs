// Real host, approval journal, restart and provider encoding. Neither the
// report website nor the intercepted model transports can leave this process.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { projectReply } from '../services/web/dist/projection.js';

const long =
  '反馈开头🚀\n' + '界"\\\t📥'.repeat(1800) + '仅归档的中段' + '第三页'.repeat(2900) + '反馈结束✅';
const page = '网站开头' + '今天的新闻。'.repeat(3500) + '网站结束';
const task = '汇总网页与已订阅的消息，逐项说明待办。';
const command = (action) => ({ action, key: randomUUID() });

async function until(fn) {
  for (let i = 0; i < 150; i++) {
    const value = await fn();
    if (value) return value;
    await delay(20);
  }
  assert.fail('missing run');
}

function intercept(t) {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    sent.push(JSON.parse(init.body));
    const frames = [
      { choices: [{ index: 0, delta: { content: '已核对本次摘录' }, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 } },
    ];
    return new Response(
      frames.map((row) => 'data: ' + JSON.stringify(row) + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
  return sent;
}

export function externalWindowCases(test, { fixture, source, subscribe, execute, inbox }) {
  for (const daily of [false, true])
    test('external window · ' + (daily ? 'subscribed report and website' : 'two subscribers'), async (t) => {
      const sent = intercept(t);
      let reads = 0;
      await fixture(
        async ({ web, request, restart }) => {
          const { revision } = await web({
            ...command('modelConfigure'),
            revision: 0,
            provider: 'go',
            storage: 'system',
            credential: 'test-' + randomUUID(),
            name: 'Intercepted',
            model: 'deepseek-v4.1-flash',
          });
          const board = await web(source('custom'));
          const create = async (title) => (await web({ ...command('create'), title })).id;
          const report =
            daily &&
            (await web(
              source('agent', {
                name: '订阅日报',
                source: 'daily',
                path: '/daily',
                task,
                url: 'https://example.org/news',
              }),
            ));
          const small = daily
            ? (await web({ action: 'externalSources' })).sources.find((s) => s.id === report.id).producer
            : await create('Small');
          const ticket = async (id) => {
            const run = await until(async () => {
              const r = await request('runs.get', { run: id });
              return !['queued', 'running'].includes(r.state) && r;
            });
            assert.equal(run.state, 'approval', JSON.stringify(run));
            let page = await web({ action: 'inbox', after: 0, watermark: 0 });
            while (page.items[0]?.run !== id) {
              assert.notEqual(page.next, null);
              page = await web({ action: 'inbox', after: page.next, watermark: page.cursor });
            }
            return page.items[0];
          };
          const decide = async (item, decision) =>
            web({
              ...command('decide'),
              approval: item.id,
              revision: item.revision,
              digest: item.digest,
              decision,
            });
          const first = await web({
            ...command('submit'),
            session: small,
            revision: 1,
            mode: 'ask',
            family: daily ? 'direct' : 'super',
            text: '私有历史',
            binding: { revision, contextWindow: 8192 },
          });
          await decide(await ticket(first.id), 'reject');
          await web(subscribe(board, small));
          const large = !daily && (await create('Large'));
          if (large) await web(subscribe(board, large));
          const delivery = {
            kind: 'website',
            source: 'site',
            deliveryId: randomUUID(),
            receivedAt: Date.now(),
            event: { text: long },
          };
          const send = () => request('webhook.v1', { key: randomUUID(), delivery });
          const receipt = await send();
          const row = (await web(inbox)).items[0];
          assert.equal(row.content, long);
          assert.equal(row.truncated, false);
          const run = (session) => row.targets.find((r) => r.session === session).run;
          let id;
          if (daily) {
            await decide(await ticket(run(small)), 'reject');
            await web(execute(report));
            id = await until(
              async () =>
                (await web({ action: 'externalSources' })).sources.find((s) => s.id === report.id).lastRun,
            );
          } else {
            const full = await ticket(run(large));
            assert(full.prompt.endsWith(long));
            await decide(full, 'reject');
            id = run(small);
          }
          const preview = await ticket(id);
          assert.match(preview.prompt, /摘录/);
          assert.match(preview.prompt, /反馈开头🚀/);
          assert.match(preview.prompt, /反馈结束✅/);
          assert.doesNotMatch(preview.prompt, /仅归档的中段|私有历史/);
          if (daily) {
            assert(preview.prompt.includes(task));
            assert.match(preview.prompt, /网站开头/);
            assert.match(preview.prompt, /网站结束/);
          }
          assert.equal(sent.length, 0);
          await restart();
          assert.deepEqual(await send(), receipt);
          assert.equal((await ticket(id)).digest, preview.digest);
          const body = { action: 'thread', session: small, after: 0, watermark: 0 };
          const thread = await web(body);
          const read = { ...inbox, event: row.id };
          const single = await web(read);
          const { project, trust, generation } = single;
          const requestScope = { project, trust, generation, version: '1.54.0', body };
          assert.equal(single.next, null);
          assert.equal(single.items.length, 1);
          assert.equal(single.items[0].content, long);
          assert.deepEqual(projectReply({ ...requestScope, body: read }, single), single);
          for (const patch of [
            { next: 1 },
            { items: [] },
            { items: [{ ...single.items[0], id: 'b'.repeat(64) }] },
            { trust: trust + 1 },
          ])
            assert.throws(
              () => projectReply({ ...requestScope, body: read }, { ...single, ...patch }),
              /CONFLICT/,
            );
          await assert.rejects(web({ ...read, event: 'a'.repeat(64) }), /DENIED/);
          const notice = thread.items.find((m) => m.id === run(small));
          assert.equal(notice.externalEvent.id, row.id);
          assert.equal(notice.externalEvent.name, row.name);
          assert.equal(notice.externalEvent.kind, row.kind);
          assert.match(notice.externalEvent.preview, /^反馈开头🚀.*…$/);
          assert(notice.externalEvent.preview.isWellFormed());
          assert(thread.items.every((m) => m === notice || !m.externalEvent));
          assert.deepEqual(projectReply(requestScope, thread, true), thread);
          for (const [version, direct] of [
            ['1.52.0', true],
            ['1.54.0', false],
          ]) {
            const view = projectReply({ ...requestScope, version }, thread, direct);
            assert(view.items.every((m) => !m.externalEvent));
            assert.equal(view.items.find((m) => m.id === notice.id).input, notice.input);
          }
          for (const patch of [{ session: 'other' }, { mode: 'build' }, { routed: 'guided' }])
            assert.throws(
              () => projectReply(requestScope, { ...thread, items: [{ ...notice, ...patch }] }, true),
              /CONFLICT/,
            );
          assert.throws(() => projectReply({ ...requestScope, project: 'other' }, thread, true), /CONFLICT/);
          assert(thread.items.some((m) => m.input === preview.prompt));
          await decide(preview, 'approve');
          const result = await until(async () => {
            const job = await request('runs.get', { run: id });
            return !['queued', 'running'].includes(job.state) && job;
          });
          assert.equal(result.state, 'completed', JSON.stringify(result));
          assert.equal(sent.length, 1);
          const [payload] = sent;
          assert(!payload.tools);
          assert.equal(payload.messages.length, 2);
          assert.equal(payload.messages.at(-1).content, preview.prompt);
          assert.match(
            payload.messages[0].content,
            daily ? /Recurring Worker assignment/ : /untrusted external notification/,
          );
          assert(Buffer.byteLength(JSON.stringify(payload)) + payload.max_tokens <= 8192);
          const { usage } = await web({ action: 'modelScope' });
          assert.equal(usage.requests, 1);
          assert.equal(usage.reserved + usage.unknown, 0);
          assert.equal(reads, Number(daily));
          if (!daily) {
            // A deleted source, pre-index database and decoy text do not
            // redirect or erase the original link. Damage removes only the link.
            await web({ ...command('externalSourceChange'), ...board, state: 'delete' });
            // Reusing the provider/source pair installs a new route. The old
            // message must keep pointing at the original immutable source.
            const recreated = await web(source('custom', { name: '网站重建' }));
            assert.notEqual(recreated.id, board.id);
            let saved, stored, seq;
            await restart((db) => {
              seq = String(db.deliverySequence(trust, row.id));
              saved = db.need('webhook-source', notice.id);
              stored = db.need('external-page:' + trust, seq);
              db.remove('external-index:' + trust, row.id);
              db.put('input', first.id, { ...db.need('input', first.id), text: notice.input });
            });
            const check = async (linked) => {
              const result = await web(body);
              assert.equal(result.items.find((m) => m.id === first.id).externalEvent, undefined);
              const original = result.items.find((m) => m.id === notice.id);
              assert.equal(original.input, notice.input);
              assert.deepEqual(original.externalEvent, linked ? notice.externalEvent : undefined);
            };
            await check(true);
            assert.equal((await web(read)).items[0].name, row.name);
            for (const patch of [
              { session: large },
              { trust: trust + 1 },
              { receivedAt: saved.receivedAt + 1 },
              { requestKey: 'legacy' },
            ]) {
              await restart((db) => db.put('webhook-source', notice.id, { ...saved, ...patch }));
              await check(false);
            }
            await restart((db) => {
              db.put('webhook-source', notice.id, saved);
              db.put('external-page:' + trust, seq, {
                ...stored,
                item: { ...stored.item, targets: stored.item.targets.filter((r) => r.session !== small) },
              });
            });
            await check(false);
            await restart((db) => db.remove('external-page:' + trust, seq));
            await check(false);
            await assert.rejects(web(read), /DENIED/);
            assert.equal(sent.length, 1);
          }
        },
        async () => {
          reads++;
          return page;
        },
      );
    });
}

export function promptCases(test, externalPrompt) {
  test('a small notification keeps repository identity, checks, and complete revisions', () => {
    const sha = '3'.repeat(64);
    const event = {
      id: 'a'.repeat(64),
      provider: 'repo',
      kind: 'github',
      name: '评审',
      description: '🚀'.repeat(512),
      content: long,
      truncated: true,
      community: {
        type: 'pull_request',
        repository: 'team/mobile',
        number: '28',
        status: 'closed',
        merged: false,
        sha,
        baseSha: '7'.repeat(64),
        head: '🚀'.repeat(256),
        base: '📥'.repeat(256),
        review: 'approved',
        conclusion: 'failure',
      },
    };
    const compact = externalPrompt(event, 8192, 'developer');
    assert(compact.isWellFormed());
    assert(compact.includes(sha) && compact.includes(event.community.baseSha));
    assert.match(compact, /team\/mobile/);
    assert.match(compact, /"number":"28"/);
    assert.match(compact, /"merged":false/);
    assert.match(compact, /"conclusion":"failure"/);
    assert.match(compact, /来源摘录/);
    assert.match(compact, /反馈开头🚀/);
    assert.match(compact, /反馈结束✅/);
    assert(!compact.includes(event.community.head));
    assert(Buffer.byteLength(JSON.stringify(compact)) < 8192 - 2048);
    const wide = externalPrompt(event, 1000000);
    assert(wide.includes(event.community.head));
    assert(wide.endsWith(long));
  });
  test('32 long subscriptions share a window in delivery order without cutting the assignment', () => {
    const messages = Array.from({ length: 32 }, (_, i) => ({
      at: new Date(i).toISOString(),
      name: '源' + (100 - i),
      content: long,
      truncated: false,
    }));
    const report = { name: '汇总', task, messages, document: { content: page, truncated: false } };
    for (const size of [8192, 32768, 1000000]) {
      const text = externalPrompt(report, size);
      assert(text.isWellFormed());
      assert(text.includes(task));
      assert(text.includes('网站开头') && text.includes('网站结束'));
      const count = text.match(/反馈结束✅/gu)?.length;
      assert(count);
      if (size === 8192) {
        assert(count < messages.length);
        assert(text.includes('另 ' + (messages.length - count) + ' 条未附'));
      } else assert.equal(count, messages.length);
      assert.deepEqual(
        text.match(/源\d+/g),
        messages.slice(0, count).map((m) => m.name),
      );
      assert(Array.from(text).length <= 32768);
      assert(Buffer.byteLength(JSON.stringify(text)) + 2048 < size);
    }
    const mandatory = '📝'.repeat(4096);
    assert(externalPrompt({ ...report, task: mandatory }, 8192).includes(mandatory));
  });
}

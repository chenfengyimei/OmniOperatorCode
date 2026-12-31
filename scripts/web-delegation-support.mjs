// Real host, database and model adapter. The local SSE service controls the
// exact point at which an in-flight Worker loses its parent or connection.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { digest, openJournal } from '@omnioperator/product-store';
import { sourceDelegation } from '../product/composition/dist/external-delegation.js';
import { approvedExternal, externalCapabilities } from '../product/composition/dist/external-tools.js';
import { createConversation } from '../product/composition/dist/history.js';
import { chooseWorkers, saveRoster, workerRowId } from '../product/composition/dist/worker-directory.js';

const task = { name: '项目讨论', adapter: 'gitee', instruction: '接收仓库的合并请求。' };
const thread = (session) => ({ action: 'thread', session, after: 0, watermark: 0 });

// The caller supplies its test registrar. Keeping node:test out of this module
// lets browser and integration harnesses reuse the scenarios without causing
// the fixture itself to register a second test suite when it is imported.
export function delegationCases(fixture, register) {
  if (typeof register !== 'function') throw Error('test registrar required');
  for (const scenario of [
    'success',
    'bad-proposal',
    'cancel-main',
    'cancel-worker',
    'revoke',
    'shutdown',
    'parallel',
  ]) {
    register('delegated event source with loopback provider · ' + scenario, { timeout: 12000 }, async (t) => {
      const calls = [],
        replies = [],
        errors = [];
      const wait = Promise.withResolvers();
      const service = createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const payload = JSON.parse(raw);
        calls.push(payload);
        let delta;
        try {
          const worker = payload.messages[0].content.includes('source configuration Worker');
          const latest = payload.messages.at(-1);
          if (worker) {
            assert(!payload.tools);
            assert.equal(payload.messages.length, 2);
            assert(!raw.includes('Main-only marker'));
            if (scenario === 'parallel') {
              if (calls.filter((r) => !r.tools).length === 2) wait.resolve();
              await wait.promise;
            }
            if (['cancel-main', 'cancel-worker', 'revoke', 'shutdown'].includes(scenario)) {
              wait.resolve();
              return;
            }
            delta = {
              content: JSON.stringify(
                scenario === 'bad-proposal'
                  ? { description: 'bad', operation: 'subscribe', secret: 'forbidden' }
                  : { description: '合并请求与讨论' },
              ),
            };
          } else if (latest.role === 'tool') {
            const result = JSON.parse(latest.content);
            replies.push(result);
            delta = { content: result.id ? 'created' : 'not created' };
          } else {
            assert(payload.tools.some((t) => t.function.name === 'delegate_external_source'));
            const i = calls.length;
            const args = scenario === 'parallel' ? { ...task, name: task.name + i } : task;
            delta = {
              tool_calls: [
                {
                  id: 'dispatch',
                  index: 0,
                  type: 'function',
                  function: { name: 'delegate_external_source', arguments: JSON.stringify(args) },
                },
              ],
            };
          }
        } catch (error) {
          errors.push(error);
          wait.resolve();
          delta = { content: 'unexpected' };
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const row of [
          { choices: [{ index: 0, delta, finish_reason: null }] },
          { choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] },
          { choices: [], usage: { prompt_tokens: 70, completion_tokens: 10, total_tokens: 80 } },
        ])
          res.write('data: ' + JSON.stringify(row) + '\n\n');
        res.end('data: [DONE]\n\n');
      });
      t.after(() => {
        service.close();
        service.closeAllConnections();
        wait.resolve();
      });
      service.listen(0, '127.0.0.1');
      await once(service, 'listening');
      await fixture(async ({ web, request, restart, trust }) => {
        await web({
          action: 'modelConfigure',
          provider: 'local',
          name: 'Test',
          model: 'offline',
          port: service.address().port,
          revision: 0,
          key: randomUUID(),
        });
        async function submit() {
          const { id: session, revision } = await web({ action: 'create', title: 'Test', key: randomUUID() });
          return web({
            action: 'submit',
            session,
            revision,
            key: randomUUID(),
            text: 'Main-only marker',
            mode: 'ask',
            family: 'super',
            externalAccess: true,
            binding: { revision: 1 },
          });
        }
        const parent = await submit();
        const parallel = scenario === 'parallel';
        if (parallel) await submit();
        const runs = () => request('runs.list', {});
        if (['cancel-main', 'cancel-worker', 'revoke', 'shutdown'].includes(scenario)) {
          await wait.promise;
          const rows = await runs();
          assert.equal(rows.length, 2);
          assert(rows.every((r) => r.state === 'running'));
          if (scenario === 'revoke') {
            await request('projects.trust', { trusted: false, revision: trust, key: randomUUID() });
            await assert.rejects(web({ action: 'externalSources' }), /DENIED/);
            assert.equal(calls.length, 2);
            return;
          }
          if (scenario === 'shutdown') await restart();
          else {
            const run = rows.find((row) => (row.id === parent.id) === (scenario === 'cancel-main'));
            await web({
              action: 'control',
              command: 'cancel',
              run: run.id,
              revision: run.revision,
              key: randomUUID(),
            });
          }
        }
        let completed;
        for (let i = 0; i < 180; i++) {
          const rows = await runs();
          if (
            rows.every((r) => !['queued', 'running'].includes(r.state)) &&
            !(await web({ action: 'modelScope' })).usage.reserved
          ) {
            completed = rows;
            break;
          }
          await delay(15);
        }
        assert.deepEqual(errors, []);
        assert.equal(completed?.length, parallel ? 4 : 2, JSON.stringify(completed));
        const ok = scenario === 'success' || parallel;
        const aborted = ['cancel-main', 'cancel-worker', 'shutdown'].includes(scenario);
        const expected = parallel ? 6 : ['cancel-main', 'shutdown'].includes(scenario) ? 2 : 3;
        assert.equal(calls.length, expected);
        const history = JSON.stringify(completed);
        assert(!history.includes('forbidden'));
        const child = completed.find((r) => r.id !== parent.id);
        if (ok) {
          assert(completed.every((r) => r.state === 'completed'));
          assert(replies.every((r) => r.id && r.workerSession && r.workerRun && !r.secretConfigured));
          assert.equal(new Set(replies.map((r) => r.workerSession)).size, parallel ? 2 : 1);
          assert.equal(new Set(replies.map((r) => r.id)).size, parallel ? 2 : 1);
          for (const r of replies) {
            const view = await web(thread(r.workerSession));
            assert.equal(view.items[0].id, r.workerRun);
            assert(view.items[0].answer.includes(r.source));
            assert.equal(view.contextUsage.run, r.workerRun);
          }
          const activity = (await web({ action: 'activity', after: 0, watermark: 0 })).items;
          assert(
            activity.some(
              (item) =>
                item.agent === 'worker' &&
                item.state === 'completed' &&
                replies.some((r) => r.workerRun === item.run),
            ),
          );
          assert(activity.some((item) => item.agent === 'main' && item.state === 'delegated'));
        } else {
          if (scenario === 'bad-proposal') assert.equal(child.state, 'failed');
          else assert.equal(child.state, 'cancelled');
          if (['cancel-main', 'shutdown'].includes(scenario))
            assert(
              ['cancelled', 'failed', 'review'].includes(completed.find((row) => row.id === parent.id).state),
            );
          else assert(replies[0].reason && !replies[0].source);
        }
        await restart();
        const saved = await web({ action: 'externalSources' });
        assert.equal(saved.sources.length, ok ? (parallel ? 2 : 1) : 0);
        assert.equal(saved.subscriptions.length, 0);
        assert(saved.sources.every((row) => row.adapter === 'gitee'));
        const { usage } = await web({ action: 'modelScope' });
        assert.equal(usage.requests, expected);
        assert.equal(usage.reserved, 0);
        assert.equal(usage.tokens, 80 * (expected - Number(aborted)));
        assert.equal(usage.unknown > 0, aborted);
        assert.equal(calls.length, expected);
      });
    });
  }
}

// Seed a prior assignment using the real roster and thread bindings.
export function previousDeveloper(db, p, session, parent) {
  const trust = p.revision;
  const earlier = {
    project: p.id,
    session,
    created: db.now(),
    id: randomUUID(),
    key: randomUUID(),
    mode: 'build',
    state: 'completed',
    revision: 3,
  };
  const roster = chooseWorkers(db, trust, earlier, 'module one', [['code.ts']]);
  const { workerId } = roster.members[0];
  const rowId = workerRowId(db, trust, 'developer', workerId);
  db.atomic(() => {
    db.put('session-family', session, { trust, family: 'super' });
    for (const row of parent ? [earlier, parent] : [earlier]) {
      db.put('run', row.id, row);
      db.put('binding', row.id, { trust });
    }
    db.put('input', earlier.id, {
      project: p.id,
      session,
      key: earlier.key,
      text: 'original',
      mode: 'build',
    });
    const payload = {
      project: p.id,
      run: earlier.id,
      developer: {
        assignment: { objective: 'original', criteria: 'test', at: db.now() },
        report: { summary: 'done', at: db.now() },
      },
      reviewer: null,
      calls: [],
    };
    db.put('worker-thread', earlier.id, { payload, seal: digest(payload) });
    saveRoster(db, roster);
  });
  return { workerId, rowId };
}

export async function assignmentCase(t) {
  const p = { id: randomUUID(), trusted: true, revision: 1 };
  const db = openJournal(':memory:', p.id);
  t.after(() => db.close());
  const trust = p.revision;
  const session = db.atomic(() => createConversation(db, trust, 'Main').id);
  const parent = {
    id: randomUUID(),
    session,
    project: p.id,
    key: randomUUID(),
    state: 'running',
    mode: 'ask',
    created: db.now(),
    revision: 2,
  };
  const { workerId, rowId } = previousDeveloper(db, p, session, parent);
  const snapshot = approvedExternal(db, trust, session, false);
  let valid = true,
    attempts = 0;
  let answer = { description: 'repository activity' };
  const settings = { revision: 1, provider: 'local', model: 'offline', rate: 1, cost: 0, tokens: 0 };
  const scope = {
    trust,
    parent,
    settings,
    records: [{ workerId }],
    main: {
      consultationReserve: 5632,
      async consult(_project, _id, _text, inv) {
        attempts++;
        inv.started();
        inv.usage(50);
        return JSON.stringify(answer);
      },
    },
    tuning: { window: 32768 },
    controllers: new Map(),
    credential: () => '',
  };
  const grant = (approved = snapshot) =>
    sourceDelegation(db, {
      ...scope,
      capabilities: externalCapabilities(db, p, parent, approved, false, true, () => valid),
    }).delegateExternal;
  const { delegation: _, ...legacy } = snapshot;
  assert.equal(grant(legacy), undefined);
  const assign = grant();
  const invoke = (args) => assign(args, new AbortController().signal);
  for (const args of [
    { secret: 'forbidden' },
    { workerId: randomUUID() },
    { operation: 'delete' },
    { instruction: 'password=private' },
    { instruction: '{"credentials":{"token":"private"}}' },
    { adapter: 'unknown' },
    { offset: 0 },
  ])
    await assert.rejects(invoke({ ...task, ...args }), /DENIED/);
  settings.tokens = 5000;
  await assert.rejects(invoke(task), /BUDGET/);
  settings.tokens = 0;
  assert.equal(attempts, 0);
  const first = await invoke({ ...task, workerId });
  assert.equal(first.workerId, workerId);
  assert.equal(db.need('worker-source', first.workerSession).identity, workerId);
  assert.equal(db.need('charge', first.workerRun).tokens, 50);
  assert.equal(db.need('binding', first.workerRun).sourceParent, parent.id);
  assert.equal(db.need('run', first.workerRun).state, 'completed');
  db.atomic(() => db.put('worker-preference', rowId, { recycled: true, lifetime: 'short' }));
  await assert.rejects(invoke({ ...task, workerId }), /DENIED/);
  assert.equal(attempts, 1);
  for (const patch of [
    { session },
    { worker: workerId },
    { source: first.id },
    { operation: 'pause' },
    { secret: 'forbidden' },
    { adapter: 'github' },
    { state: 'active' },
    { id: randomUUID() },
  ]) {
    answer = patch;
    await assert.rejects(invoke(task), /INVALID/);
  }
  answer = { description: '{"nested":{"token":"private"}}' };
  await assert.rejects(invoke(task), /DENIED/);
  assert.equal(db.list('external-source').length, 1);
  answer = { url: 'https://example.org/news', schedule: '09:00', description: 'Daily updates' };
  const feed = await invoke({ ...task, adapter: 'url' });
  assert.equal(feed.state, 'paused');
  assert.equal(feed.requiresActivation, true);
  valid = false;
  await assert.rejects(invoke(task), /DENIED/);
  assert.equal(scope.controllers.size, 0);
}

export async function approvalCase({ web }) {
  const credential = 'fixture-' + randomUUID();
  const { revision } = await web({
    action: 'modelConfigure',
    provider: 'go',
    storage: 'temporary',
    credential,
    key: randomUUID(),
    revision: 0,
    name: 'Approval only',
    model: 'deepseek-v4.1-flash',
  });
  const send = async (externalAccess) => {
    const { id: session } = await web({ action: 'create', title: 'Approval', key: randomUUID() });
    const text = '请核对当前的会话和渠道 ' + session.slice(0, 8);
    const parent = await web({
      action: 'submit',
      session,
      revision: 1,
      key: randomUUID(),
      mode: 'ask',
      family: 'super',
      text,
      ...(externalAccess && { externalAccess }),
      binding: { revision },
    });
    let row;
    for (let i = 0; i < 100 && !row; i++) {
      [row] = (await web({ action: 'inbox', after: 0, watermark: 0 })).items;
      if (!row) await delay(10);
    }
    assert(row);
    assert.equal(row.run, parent.id);
    const { id, digest, revision: version } = row;
    const { approval, usage } = await web({
      action: 'modelScope',
      approval: { id, digest, revision: version },
    });
    assert.equal(usage.requests, 0);
    assert(!row.prompt.includes(credential));
    assert.equal(row.prompt.includes('"delegation":"create-v1"'), externalAccess);
    assert.equal(approval.contextUnits, row.prompt.length - text.length);
    assert(row.prompt.endsWith(text));
    if (!externalAccess) assert(row.prompt.includes('Super request states'));
    await web({
      action: 'decide',
      key: randomUUID(),
      approval: id,
      revision: version,
      digest,
      decision: 'reject',
    });
  };
  await send(true);
  await send(false);
}

// Use the non-local provider adapter with a completely intercepted transport.
// This is the disclosure/approval path that the local provider never enters.
export async function approvedDelegation(t, fixture) {
  const issued = [],
    errors = [];
  const credential = 'temporary-' + randomUUID();
  const text = '委托 Worker 创建一个 Gitee 信息源';
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body);
    let delta;
    try {
      assert.equal(new URL(url).hostname, 'opencode.ai');
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + credential);
      assert(!init.body.includes(credential));
      assert(!init.body.includes('Approved delegation tools'));
      if (!issued.length) {
        assert(body.tools.some((tool) => tool.function.name === 'delegate_external_source'));
        delta = {
          tool_calls: [
            {
              id: 'create',
              type: 'function',
              index: 0,
              function: { name: 'delegate_external_source', arguments: JSON.stringify(task) },
            },
          ],
        };
      } else if (issued.length === 1) {
        assert(!body.tools);
        assert(!init.body.includes(text));
        delta = { content: JSON.stringify({ description: '项目的 Gitee 接收渠道' }) };
      } else {
        assert.equal(JSON.parse(body.messages.at(-1).content).secretConfigured, false);
        delta = { content: '已创建 Gitee 信息源，待配置密钥。' };
      }
    } catch (error) {
      errors.push(error);
      delta = { content: 'unexpected' };
    }
    issued.push(body);
    const rows = [
      { choices: [{ index: 0, delta, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] },
      { choices: [], usage: { prompt_tokens: 48, completion_tokens: 16, total_tokens: 64 } },
    ];
    return new Response(
      rows.map((row) => 'data: ' + JSON.stringify(row) + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
  await fixture(async ({ web, request }) => {
    const { revision } = await web({
      action: 'modelConfigure',
      provider: 'go',
      key: randomUUID(),
      revision: 0,
      credential,
      storage: 'temporary',
      name: 'Intercepted',
      model: 'deepseek-v4.1-flash',
    });
    const { id: session } = await web({ action: 'create', key: randomUUID(), title: 'Super' });
    const parent = await web({
      action: 'submit',
      key: randomUUID(),
      session,
      revision: 1,
      family: 'super',
      mode: 'ask',
      binding: { revision },
      externalAccess: true,
      text,
    });
    let ticket;
    for (let i = 0; i < 100 && !ticket; i++) {
      [ticket] = (await web({ action: 'inbox', watermark: 0, after: 0 })).items;
      if (!ticket) await delay(10);
    }
    assert.equal(parent.id, ticket.run);
    assert(ticket.prompt.endsWith(text));
    assert.equal(issued.length, 0);
    await web({
      action: 'decide',
      approval: ticket.id,
      revision: ticket.revision,
      digest: ticket.digest,
      decision: 'approve',
      key: randomUUID(),
    });
    let runs;
    for (let i = 0; i < 100; i++) {
      runs = await request('runs.list', {});
      if (runs.every((r) => !['running', 'queued'].includes(r.state))) break;
      await delay(10);
    }
    assert.deepEqual(errors, []);
    assert.equal(issued.length, 3, JSON.stringify(runs));
    assert.equal(runs.length, 2);
    assert(runs.every((r) => r.state === 'completed'));
    assert.equal((await web({ action: 'externalSources' })).sources[0].adapter, 'gitee');
    assert.equal((await web({ action: 'modelScope' })).usage.tokens, 192);
  });
}

export function approvalRestartCases(fixture, register) {
  for (const scenario of [
    'history',
    'suffix',
    'snapshot',
    'progress',
    'super',
    'worker',
    'old-ticket',
    'boundary',
  ]) {
    register('query approval through a real host restart · ' + scenario, async (t) => {
      const sent = [];
      t.mock.method(globalThis, 'fetch', async (_, init) => {
        sent.push(JSON.parse(init.body));
        const frames = [
          { choices: [{ index: 0, delta: { content: '原始回复' }, finish_reason: 'stop' }] },
          { choices: [], usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 } },
        ];
        return new Response(
          frames.map((row) => 'data: ' + JSON.stringify(row) + '\n\n').join('') + 'data: [DONE]\n\n',
          {
            headers: { 'content-type': 'text/event-stream' },
          },
        );
      });
      await fixture(async ({ web, request, restart, trust }) => {
        const { revision } = await web({
          action: 'modelConfigure',
          provider: 'go',
          storage: 'system',
          credential: 'fixture-' + randomUUID(),
          key: randomUUID(),
          revision: 0,
          name: 'Intercepted',
          model: 'deepseek-v4.1-flash',
        });
        const { id: session } = await web({ action: 'create', key: randomUUID(), title: 'Super' });
        const submit = async (text, externalAccess) => {
          const { id } = await web({
            action: 'submit',
            key: randomUUID(),
            session,
            revision: 1,
            family: 'super',
            mode: 'ask',
            binding: { revision },
            text,
            ...(externalAccess && { externalAccess }),
          });
          for (let i = 0; i < 100; i++) {
            const [ticket] = (await web({ action: 'inbox', watermark: 0, after: 0 })).items;
            if (ticket?.run === id) return ticket;
            await delay(10);
          }
          assert.fail('approval missing');
        };
        const approve = async ({ id, revision, digest }) => {
          await web({
            action: 'decide',
            key: randomUUID(),
            approval: id,
            revision,
            digest,
            decision: 'approve',
          });
          for (let i = 0; i < 100; i++) {
            const run = await request('runs.get', { run: id });
            if (!['queued', 'running'].includes(run.state)) return run;
            await delay(10);
          }
          assert.fail('run still pending');
        };
        const first = await submit('之前的讨论', false);
        assert.equal((await approve(first)).state, 'completed');
        const text = '请检查📥\n当前事件';
        const ticket = await submit(text, true);
        const { id } = ticket;
        assert(ticket.prompt.includes('原始回复'));
        await restart((db) => {
          const data = db.need('disclosure', id);
          if (scenario === 'history') {
            db.put('run', first.id, { ...db.need('run', first.id), answer: '审批以后新增的内容' });
          } else if (scenario === 'suffix') {
            db.put('input', id, { ...db.need('input', id), text: '当前事件' });
          } else if (scenario === 'snapshot') {
            data.external.archive.head++;
          } else if (scenario === 'progress') {
            data.external.archive.progress[first.id] = 'completed';
          } else if (scenario === 'super') {
            data.supers[0].state = 'running';
          } else if (scenario === 'worker') {
            data.records.push({ workerId: randomUUID() });
          } else if (scenario === 'boundary') {
            data.query.omitted++;
          } else {
            // A valid pre-upgrade PD12 digest covered only the prompt.
            delete data.query;
            const old = digest([id, session, data.prompt, db.need('turn-model', id), trust, null]);
            db.put('approval', id, { ...db.need('approval', id), digest: old });
            ticket.digest = old;
          }
          db.put('disclosure', id, data);
        });
        const details = () =>
          web({ action: 'modelScope', approval: { id, revision: ticket.revision, digest: ticket.digest } });
        if (scenario === 'history') {
          assert.equal((await details()).approval.contextUnits, ticket.prompt.length - text.length);
          assert.equal((await approve(ticket)).state, 'completed');
          assert.equal(sent.length, 2);
          assert.equal(JSON.parse(sent[1].messages.at(-1).content).objective, text);
          assert.match(JSON.stringify(sent[1]), /原始回复/);
          assert.doesNotMatch(JSON.stringify(sent[1]), /审批以后新增的内容|Approved delegation tools/);
        } else {
          await assert.rejects(details, /CONFLICT/);
          const result = await approve(ticket);
          assert.equal(result.state, 'failed');
          assert.match(result.reason, /^(CONFLICT|DENIED)$/);
          assert.equal(sent.length, 1);
        }
        const { usage } = await web({ action: 'modelScope' });
        assert.equal(usage.requests, sent.length);
        assert.equal(usage.reserved + usage.unknown, 0);
      });
    });
  }
}

// The real Main gateway and provider adapter with an in-process SSE response.
// No network, credentials, workspace changes or Worker runtime.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { externalEventFilter, externalSearchFields } from '../product/web/dist/index.js';
import { mainQueryToolNames } from '../product/composition/dist/agent-capabilities.js';
import { consult } from '../product/composition/dist/main.js';
import { offeredQueries, queryEvent } from '../product/composition/dist/main-queries.js';
import { nextQueryBatch, queryReceipts, querySize } from '../product/composition/dist/main-query-context.js';
import { queryCatalogues } from '../product/composition/dist/main-query-tools.js';
import { promptParts } from '../product/composition/dist/model-context.js';

test('Main inventory agrees with actual descriptions, events and role filters', () => {
  const tools = offeredQueries(true, false, true, true);
  assert.deepEqual(
    tools.map((t) => t.name),
    mainQueryToolNames,
  );
  assert.equal(new Set(tools.map((t) => queryEvent(t.name))).size, tools.length);
  assert.deepEqual(
    offeredQueries(true, true, true, true).map((t) => t.name),
    ['list_external_sources', 'list_external_events'],
  );
  assert(!offeredQueries(false, false).some((t) => t.name.includes('external')));
  assert(!offeredQueries(true, false, true).some((t) => t.name === 'delegate_external_source'));
  assert(!offeredQueries(false, false, true, true).some((t) => t.name === 'delegate_external_source'));
  assert.throws(() => queryEvent('bash'), /DENIED/);
});

test('event discovery shares the WB filter vocabulary without exposing mutable protocol definitions', () => {
  const fields = externalSearchFields();
  const tools = offeredQueries(true, true).map((tool) => {
    assert(tool.parameters.length <= 4096 && tool.description.length <= 1024);
    return JSON.parse(tool.parameters).properties;
  });
  const [sources, events] = tools;
  for (const key of ['state', 'category', 'recipient', 'progress', 'topic', 'source', 'since'])
    assert.deepEqual(events[key], fields.events[key]);
  assert.deepEqual(sources.state, fields.sourceState);
  assert.deepEqual(sources.subscription.enum, ['mine', 'subscribed', 'none']);
  fields.events.progress.enum.push('invented');
  assert.throws(() => externalEventFilter({ progress: 'invented' }), /INVALID/);
  assert(!externalSearchFields().events.progress.enum.includes('invented'));
});

test('compact profiles preserve every argument constraint and stay within each role grant', () => {
  const constraints = (parameters) =>
    JSON.parse(parameters, (key, value) =>
      key === 'description' && typeof value === 'string' ? undefined : value,
    );
  for (let mask = 0; mask < 16; mask++) {
    const flags = [1, 2, 4, 8].map((n) => !!(mask & n));
    const [external, worker] = flags;
    const [full, compact] = queryCatalogues(...flags);
    assert.deepEqual(full, offeredQueries(...flags));
    assert.deepEqual(
      compact.map((t) => t.name),
      full.filter((t) => !external || t.name.includes('_external_')).map((t) => t.name),
    );
    for (const t of compact) {
      if (worker) assert(t.name.startsWith('list_external_'));
      assert.deepEqual(
        constraints(t.parameters),
        constraints(full.find((row) => row.name === t.name).parameters),
      );
    }
  }
});

const query = (id, name, args) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const owner = { workerId: 'frontend', run: 'work' };
const peer = { workerId: 'backend', run: 'work' };
const records = [owner, peer].map((row) => ({ ...row, checkLog: [], activityLog: [] }));

test('rolling query context keeps mixed batches and evicts only complete read batches', () => {
  const calls = ['get_worker_records', 'list_worker_sessions'].map((name, i) => ({
    id: String(i),
    name,
    arguments: '{}',
  }));
  const latest = { role: 'assistant', calls, content: '' };
  const replies = calls
    .toReversed()
    .map(({ id }) => ({ role: 'tool', callId: id, content: '{"records":[]}' }));
  const write = { ...latest, calls: [calls[0], { ...calls[1], name: 'delegate_external_source' }] };
  const pinned = [{ role: 'user', content: 'original' }, write, ...replies];
  const request = {
    model: 'fixture',
    messages: [...pinned, ...Array.from({ length: 340 }, () => [latest, ...replies]).flat()],
    tools: offeredQueries(true, false, true, true),
    maxTokens: 2048,
  };
  const page = JSON.stringify({ records: ['📈'.repeat(600)], next: 20 });
  const result = nextQueryBatch(request, latest, calls, [page, page], 1000000);
  assert.equal(result.messages.length, 1024);
  assert.deepEqual(result.messages.slice(0, 4), pinned);
  assert.equal(JSON.parse(result.messages.at(-2).content).earlierBatchesOmitted, true);
  assert.equal(result.messages.at(-1).content, page);
  assert.equal(request.messages.length, 1024);
  const small = { ...request, messages: pinned };
  const fit = nextQueryBatch(small, latest, calls, [page, page], 1000000);
  assert.equal(nextQueryBatch(small, latest, calls, [page, page], querySize(fit) - 1), undefined);
  assert.equal(nextQueryBatch(small, latest, calls, [page, 'x'.repeat(65537)], 1000000), undefined);
});

test('evicted read bodies leave a replay marker while management receipts remain available', () => {
  const cache = queryReceipts(12);
  cache.remember('manage', 'receipt', false);
  cache.remember('a', '📈📈', true);
  cache.remember('b', '📈', true);
  assert.equal(cache.get('a'), '📈📈');
  cache.remember('c', '📈', true);
  assert.deepEqual(JSON.parse(cache.get('a')), { omitted: true, omissionReason: 'context_window' });
  assert.equal(cache.get('manage'), 'receipt');
  assert.equal(cache.get('b'), '📈');
  assert.equal(cache.get('c'), '📈');
});

async function ask(snapshot, batches, firstUsage = 96, failure = () => {}, access = {}, window = 32768) {
  const sent = [],
    events = [],
    charged = [],
    replies = [],
    requests = [];
  let available = 16384;
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const calls = batches[sent.length];
    const used = sent.length ? 96 : firstUsage;
    sent.push(JSON.parse(init.body));
    const delta = calls
      ? { tool_calls: calls.map((call, index) => ({ index, ...call })) }
      : { content: '已核对记录' };
    const frames = [
      { choices: [{ index: 0, delta, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: calls ? 'tool_calls' : 'stop' }] },
      { choices: [], usage: { prompt_tokens: used - 32, completion_tokens: 32, total_tokens: used } },
    ];
    return new Response(
      frames.map((frame) => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    );
  };
  const tuning = { window };
  try {
    const reply = await consult(randomUUID(), randomUUID(), '检查各模块是否仍有问题', {
      settings: { provider: 'local', endpoint: 'http://127.0.0.1:1/v1', model: 'fixture', rate: 1 },
      tuning,
      session: randomUUID(),
      workerContext: '',
      discussion: true,
      records: snapshot,
      ...access,
      credential: () => {
        throw Error('local only');
      },
      signal: new AbortController().signal,
      queried: (event) => events.push(event),
      started() {},
      usage(n) {
        charged.push(n);
        available -= n;
      },
      delta: (text) => replies.push(text),
      failure(...args) {
        failure(...args);
        assert.equal(sent.length, 1);
        assert.deepEqual(charged, [firstUsage]);
      },
      reserveQuery: () => available,
      context: {
        tuning,
        history: [],
        remaining: () => available,
        measure(request, _removed, input) {
          if (input !== undefined) return;
          const size = Object.values(promptParts(request)).reduce((a, b) => a + b);
          requests.push({ size, available });
        },
      },
    });
    assert.equal(reply, '已核对记录');
    assert.deepEqual(replies, [reply]);
    assert.equal(charged.length, sent.length);
    assert.equal(requests.length, sent.length);
    assert(requests.every((r) => r.size <= r.available && r.size <= window));
    return { sent, events };
  } finally {
    globalThis.fetch = original;
  }
}

test('8192 window keeps approved event tools, repeated reads, source receipts and one final answer', async () => {
  const external = { session: 'main', sources: [], events: [], older: false };
  const writes = [];
  const access = {
    external,
    manageExternal(args) {
      writes.push(args);
      return { id: 'subscribed', revision: 2 };
    },
    async delegateExternal(args) {
      writes.push(args);
      return { id: 'site', source: 'site', revision: 1, session: 'developer' };
    },
  };
  const { sent, events } = await ask(
    [],
    [
      [query('first', 'list_external_sources', { subscription: 'mine' })],
      [
        query('second', 'delegate_external_source', {
          name: '留言板',
          adapter: 'hmac',
          instruction: '接收用户反馈',
        }),
      ],
      [query('third', 'manage_external_source', { operation: 'subscribe', source: 'site' })],
      [query('fourth', 'list_external_events', { category: 'website', state: 'received' })],
    ],
    96,
    undefined,
    access,
    8192,
  );
  assert.deepEqual(events, [
    'main.external-sources',
    'main.external-delegate',
    'main.external-manage',
    'main.external-events',
  ]);
  assert.equal(sent.length, 5);
  assert.equal(writes.length, 2);
  assert(sent.slice(0, 4).every((r) => r.tools?.length === 4));
  assert(sent[3].messages.some((m) => m.role === 'tool' && JSON.parse(m.content).source === 'site'));
  assert(sent[3].messages.some((m) => m.role === 'tool' && JSON.parse(m.content).id === 'subscribed'));
});

test('8192 lets Main look up a PR then submit its review to the actual Worker', async () => {
  const event = 'b'.repeat(64),
    worker = 'c'.repeat(64),
    session = randomUUID();
  const key = randomUUID();
  const row = {
    id: event,
    source: randomUUID(),
    name: '仓库',
    kind: 'github',
    provider: 'repo',
    category: 'community',
    receivedAt: Date.now(),
    deliveryId: randomUUID(),
    state: 'delivered',
    description: '仓库通知',
    community: {
      type: 'pull_request',
      number: '123',
      repository: 'team/widget',
      sha: 'a'.repeat(40),
      baseSha: 'f'.repeat(40),
    },
    content: '核对订单查询',
    truncated: false,
    targets: [{ run: randomUUID(), session, worker, state: 'completed' }],
  };
  const writes = [];
  const params = { operation: 'task', taskOperation: 'review', event, worker };
  const { sent, events } = await ask(
    [],
    [
      [query('find', 'list_external_events', { topic: 'pull_request' })],
      [query('start', 'manage_external_source', params)],
    ],
    96,
    undefined,
    {
      external: { session: randomUUID(), sources: [], events: [row], older: false },
      manageExternal(args) {
        writes.push(args);
        return { id: key, revision: 1 };
      },
      delegateExternal() {
        assert.fail('No source creation');
      },
    },
    8192,
  );
  assert.deepEqual(events, ['main.external-events', 'main.external-manage']);
  assert.equal(sent[1].tools.length, 4);
  assert.equal(JSON.parse(sent[1].messages.at(-1).content).records[0].targets[0].worker, worker);
  assert.equal(JSON.parse(sent[2].messages.at(-1).content).id, key);
  assert.deepEqual(writes, [params]);
});

test('8192 Worker and ordinary Main queries cannot access unauthorized source management', async () => {
  const manage = query('blocked', 'manage_external_source', {
    operation: 'delete',
    source: 'a',
    revision: 1,
  });
  let writes = 0;
  const grant = {
    manageExternal() {
      writes++;
    },
    delegateExternal: async () => {
      writes++;
    },
  };
  const worker = await ask(
    [],
    [[manage]],
    96,
    undefined,
    {
      ...grant,
      role: 'developer',
      external: { session: 'worker', sources: [], events: [], older: false },
    },
    8192,
  );
  assert.deepEqual(
    worker.sent[0].tools.map((t) => t.function.name),
    ['list_external_sources', 'list_external_events'],
  );
  const main = await ask(
    records,
    [[query('read', 'list_worker_sessions', {})], [manage]],
    96,
    undefined,
    {
      ...grant,
      workerContext: 'c'.repeat(1800),
    },
    8192,
  );
  assert.equal(main.sent[0].tools.length, 7);
  assert(!main.sent[0].tools.some((t) => t.function.name.includes('_external_')));
  assert.deepEqual(main.events, ['main.sessions', 'model.step']);
  for (const result of [main, worker]) {
    assert.match(result.sent.at(-1).messages.at(-1).content, /DENIED/);
    assert(!result.sent.at(-1).tools);
  }
  assert.equal(writes, 0);
});

test('identical empty pages of different Workers still allow further investigation', async () => {
  const { sent, events } = await ask(records, [
    [query('same', 'get_worker_checks', owner), query('second', 'get_worker_checks', peer)],
    [query('same', 'get_worker_activity', peer)],
    [query('again', 'get_worker_checks', { run: 'work', offset: 0, workerId: 'frontend' })],
  ]);
  assert.deepEqual(events, ['main.checks', 'main.checks', 'main.activity', 'main.checks']);
  assert.equal(sent.length, 4);
  assert(sent.slice(0, 3).every((r) => r.tools?.length === 7));
  assert(!sent[3].tools);
  assert.deepEqual(
    sent[3].messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id),
    ['same', 'second', 'same', 'again'],
  );
});

test('Main can answer from an abbreviated query when its remaining project hold is smaller than its window', async () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({
    ...owner,
    run: 'run-' + i,
    module: '数据',
    state: 'running',
    activity: Array.from({ length: 6 }, (_, ordinal) => ({
      ordinal,
      name: 'test',
      returned: true,
      exit: 0,
    })),
  }));
  const { sent } = await ask(
    rows,
    [[query('first', 'get_worker_records', { workerId: owner.workerId })]],
    12000,
  );
  assert.equal(sent.length, 2);
  assert(!sent[1].tools);
  const page = JSON.parse(sent[1].messages.at(-1).content);
  assert.equal(page.omissionReason, 'context_window');
  assert.equal(page.records[0].run, 'run-0');
  assert.equal(page.records.length + page.omitted, 5);
});

test('insufficient remaining hold reports BUDGET without sending or billing another request', async () => {
  const failures = [];
  await assert.rejects(
    ask(records, [[query('low', 'get_worker_checks', owner)]], 16380, (...args) => failures.push(args)),
    { message: 'BUDGET' },
  );
  assert.deepEqual(failures, [['BUDGET', false]]);
});

test('a malformed read cannot disclose a record or make a new tool available', async () => {
  const { sent, events } = await ask(records, [
    [query('bad', 'get_worker_records', { ...owner, path: 'other' })],
  ]);
  assert.equal(sent.length, 2);
  assert(!sent[1].tools);
  assert.deepEqual(events, ['model.step']);
  const result = sent[1].messages.at(-1);
  assert.equal(result.tool_call_id, 'bad');
  assert.match(result.content, /No record returned/);
  assert(!result.content.includes('frontend'));
});

test('external tools are scoped to the approved turn and Worker sessions have no management lane', async () => {
  const external = { session: 'main', sources: [], events: [], older: false };
  const management = query('a', 'manage_external_source', {
    operation: 'pause',
    source: 'site',
    revision: 1,
  });
  const read = query('b', 'list_external_sources', {});
  const calls = [];
  const manageExternal = (args) => {
    calls.push(args);
    return { id: args.source, revision: 2 };
  };
  const ordinary = await ask(records, [[management]]);
  assert(!ordinary.sent[0].tools.some((t) => t.function.name === 'manage_external_source'));
  assert.equal(ordinary.events[0], 'model.step');
  const worker = await ask([], [[read, management]], 96, undefined, {
    external,
    role: 'developer',
    manageExternal,
  });
  assert.deepEqual(
    worker.sent[0].tools.map((t) => t.function.name),
    ['list_external_sources', 'list_external_events'],
  );
  assert.deepEqual(worker.events, ['main.external-sources', 'model.step']);
  const denied = query('c', 'manage_external_source', { operation: 'create', secret: 'must-not-pass' });
  const unsafe = await ask([], [[denied]], 96, undefined, { external, manageExternal });
  assert.equal(unsafe.events[0], 'model.step');
  assert.equal(calls.length, 0);
  const main = await ask([], [[management]], 96, undefined, { external, manageExternal });
  assert.deepEqual(main.events, ['main.external-manage']);
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(main.sent[1].messages.at(-1).content).revision, 2);
});

test('equivalent management calls use one receipt and distinct tool call IDs', async () => {
  const external = { session: 'main', sources: [], events: [], older: false };
  const writes = [];
  const manageExternal = (args) => {
    writes.push(args);
    return { id: 'saved-' + writes.length, revision: 1 };
  };
  const name = 'manage_external_source';
  const { sent } = await ask(
    [],
    [
      [
        query('first', name, { operation: 'create', name: '留言', adapter: 'hmac' }),
        query('again', name, {
          description: '',
          name: '留言',
          kind: 'website',
          adapter: 'hmac',
          operation: 'create',
        }),
      ],
    ],
    96,
    undefined,
    { external, manageExternal },
  );
  assert.equal(writes.length, 1);
  const replies = sent[1].messages.filter((m) => m.role === 'tool');
  assert.deepEqual(
    replies.map((m) => m.tool_call_id),
    ['first', 'again'],
  );
  assert.equal(replies[0].content, replies[1].content);
  assert(!sent[1].tools);
});

test('reading the same event page twice does not repeat an archive scan or bypass validation', async () => {
  let reads = 0;
  const external = {
    session: 'main',
    sources: [],
    events: [],
    older: false,
    readPage() {
      reads++;
      return { records: ['approved'], next: null };
    },
  };
  const name = 'list_external_events';
  const { sent } = await ask(
    [],
    [
      [
        query('a', name, { query: 'topic' }),
        query('b', name, { offset: 0, query: 'topic' }),
        query('invalid', name, { query: 'topic', path: 'private' }),
      ],
    ],
    96,
    undefined,
    { external },
  );
  assert.equal(reads, 1);
  const replies = sent[1].messages.filter((m) => m.role === 'tool');
  assert.equal(replies[0].content, replies[1].content);
  assert.match(replies[2].content, /DENIED/);
});

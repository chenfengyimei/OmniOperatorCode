import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openJournal } from '@omnioperator/product-store';
import { externalQuery } from '../product/composition/dist/external-query.js';
import { archiveReader } from '../product/composition/dist/external-archive.js';
import { externalEventFilter, externalSearchFields } from '../product/web/dist/index.js';
import { mainQueryToolNames } from '../product/composition/dist/agent-capabilities.js';
import { workerCapabilityContext } from '../product/composition/dist/main.js';
import { offeredQueries, queryEvent, queryRecords } from '../product/composition/dist/main-queries.js';
import { nextQueryBatch, queryReceipts, querySize } from '../product/composition/dist/main-query-context.js';
import { queryCatalogues } from '../product/composition/dist/main-query-tools.js';
import { ask, query } from './web-query-fixture.mjs';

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

test('a large Super directory adapts to an explicit remaining budget below the model window', async () => {
  const supers = Array.from({ length: 205 }, (_, i) => ({
    session: randomUUID(),
    run: randomUUID(),
    state: 'completed',
    mode: 'ask',
    at: 400 - i,
  }));
  const found = [];
  const { sent } = await ask(
    [],
    (request, index) => {
      assert(index < 30);
      assert.equal(request.tools?.length, 7);
      if (index) {
        const page = JSON.parse(request.messages.at(-1).content);
        assert(!page.omitted && page.records.length);
        found.push(...page.records);
        if (page.next === null) return;
        assert.equal(page.next, found.length);
      }
      return [query('page-' + index, 'list_super_sessions', { offset: found.length })];
    },
    6400,
    undefined,
    { supers },
  );
  assert.deepEqual(found, supers);
  assert(sent.length > 2);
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

function busyEvent(t) {
  const project = { id: randomUUID(), revision: 4, trusted: true };
  const db = openJournal(':memory:', project.id);
  t.after(() => db.close());
  const session = randomUUID();
  const worker = 'a'.repeat(64);
  const target = { worker, session: randomUUID(), run: randomUUID(), state: 'completed' };
  const item = {
    id: 'f'.repeat(64),
    source: randomUUID(),
    kind: 'github',
    name: '仓库',
    provider: 'repo',
    category: 'community',
    description: '仓库通知',
    state: 'delivered',
    deliveryId: randomUUID(),
    community: {
      type: 'pull_request',
      repository: 'team/widget',
      number: '123',
      sha: 'a'.repeat(40),
      baseSha: 'b'.repeat(40),
    },
    receivedAt: Date.now(),
    content: '中🚀'.repeat(1100),
    truncated: false,
    targets: [
      target,
      ...Array.from({ length: 23 }, () => ({ session: randomUUID(), run: randomUUID(), state: 'completed' })),
    ],
  };
  const actions = Array.from({ length: 256 }, (_, i) => ({
    session: target.session,
    worker,
    operation: 'review',
    requestedAt: i,
    state: 'completed',
    id: randomUUID(),
  }));
  const snapshot = {
    session,
    sources: [],
    events: [],
    older: true,
    archive: { project: project.id, trust: 4, workerOnly: false, head: 2, tasks: { [item.id]: actions } },
  };
  const run = { id: randomUUID(), project: project.id, session };
  db.atomic(() => {
    db.put('external-page:4', '2', { item, previous: 1 });
    db.put('external-page:4', '1', { item: { ...item, id: 'e'.repeat(64), content: '上一条' }, previous: 0 });
  });
  const external = { ...snapshot, readPage: archiveReader(db, project, run, snapshot, false, () => {}) };
  return { db, item, target, actions, external, project };
}

test('8192 keeps a busy PR addressable through every detail, recipient and content page before a single write', async (t) => {
  const { item, target, actions, external } = busyEvent(t);
  const name = 'list_external_events';
  const pending = [{ topic: 'pull_request' }];
  const history = [],
    recipients = [],
    writes = [],
    seen = [];
  let content = '';
  let next;
  const task = { operation: 'task', event: item.id, taskOperation: 'test', worker: target.worker };
  const { sent } = await ask(
    [],
    (request, index) => {
      assert(index < 130, 'cursor did not advance');
      if (index) {
        const page = JSON.parse(request.messages.at(-1).content);
        if (page.id === 'receipt') return;
        const [row] = page.records;
        assert.equal(request.tools?.length, 4);
        assert(row && !page.omitted && !page.error);
        if (index === 1) {
          assert.equal(row.id, item.id);
          assert.equal(row.actionCount, actions.length);
          assert.equal(row.targetCount, item.targets.length);
          assert.equal(row.targets[0].worker, target.worker);
          assert.equal(page.next, 1);
          next = page.next;
          pending.push(...row.more);
        }
        if (row.id === item.id) {
          if (row.content !== undefined) {
            assert(row.content.isWellFormed());
            content += row.content;
            if (index === 1) recipients.push(...row.targets);
            if (row.nextContent !== null) pending.push({ sequence: row.sequence, start: row.nextContent });
          } else {
            if (row.actions) {
              assert(row.newestFirst);
              history.push(...row.actions);
            }
            if (row.targets) recipients.push(...row.targets);
            if (row.more) pending.push(...row.more);
          }
        } else {
          assert.equal(row.content, '上一条');
          seen.push(row.id);
        }
      }
      if (pending.length) return [query(String(index), name, pending.shift())];
      if (next) {
        const offset = next;
        next = undefined;
        return [query(String(index), name, { topic: 'pull_request', offset })];
      }
      return [query(String(index), 'manage_external_source', task)];
    },
    96,
    undefined,
    {
      external,
      manageExternal(input) {
        writes.push(input);
        return { id: 'receipt', revision: 1 };
      },
      delegateExternal() {
        assert.fail('Unexpected source creation');
      },
    },
    8192,
  );
  assert.deepEqual(history, actions.toReversed());
  assert.deepEqual(recipients, item.targets);
  assert.deepEqual(seen, ['e'.repeat(64)]);
  assert.equal(content, item.content);
  assert.deepEqual(writes, [task]);
  assert(sent.length > 10);
});

test('event detail cursors stay inside the approved recipient, filters and grant', (t) => {
  const { db, item, target, external, project, actions } = busyEvent(t);
  const other = item.targets[1];
  const snapshot = {
    session: target.session,
    sources: [{ id: item.source, subscriptions: [target] }],
    events: [],
    older: true,
    archive: {
      ...external.archive,
      workerOnly: true,
      tasks: { [item.id]: [actions[0], { ...actions[1], session: other.session, id: 'hidden' }] },
    },
  };
  let active = true;
  const worker = {
    ...snapshot,
    readPage: archiveReader(
      db,
      project,
      { project: project.id, session: target.session },
      snapshot,
      true,
      () => assert(active),
    ),
  };
  const lookup = (args, view = worker) => externalQuery(view, 'list_external_events', args);
  const args = { sequence: 2, part: 'actions' };
  assert.deepEqual(lookup(args).records[0].actions, [actions[0]]);
  assert.deepEqual(lookup({ ...args, part: 'targets' }).records[0].targets, [target]);
  assert.equal(lookup({ ...args, recipient: other.session }).records.length, 0);
  assert.equal(lookup({ ...args, query: 'missing' }).records.length, 0);
  assert.equal(lookup({ ...args, sequence: 2 }, external).records[0].actions.length, 256);
  for (const input of [
    { ...args, sequence: 3 },
    { ...args, offset: 1 },
    { ...args, start: 1 },
    { ...args, start: -1 },
    { ...args, start: 0.5 },
    { ...args, part: 'other' },
    { ...args, part: null },
    { part: 'targets' },
  ])
    assert.throws(() => lookup(input));
  assert.throws(() => lookup(args, { ...worker, readPage: undefined }), /DENIED/);
  active = false;
  assert.throws(() => lookup(args));
});

test('a long repository description can be read without mixing in content or recipient fields', (t) => {
  const { db, item, external } = busyEvent(t);
  const description = '社区🌍'.repeat(160);
  db.atomic(() => db.put('external-page:4', '2', { item: { ...item, description }, previous: 1 }));
  const lookup = (input, bytes) =>
    externalQuery(
      external,
      'list_external_events',
      input,
      (page) => Buffer.byteLength(JSON.stringify(page)) <= bytes,
    );
  const page = lookup({}, 950);
  assert.equal(page.next, 1);
  const [row] = page.records;
  assert.equal(row.id, item.id);
  assert.equal(row.description, undefined);
  let cursor = row.more.find((part) => part.part === 'metadata');
  let metadata = '';
  let chunks = 0;
  while (cursor) {
    assert(++chunks < 20);
    const [entry] = lookup(cursor, 590).records;
    assert(entry.metadataJSON.isWellFormed());
    assert.equal(Array.from(metadata).length, entry.start);
    metadata += entry.metadataJSON;
    cursor = entry.more?.[0];
  }
  assert(chunks > 1);
  const result = JSON.parse(metadata);
  assert.equal(result.description, description);
  assert.deepEqual(result.community, item.community);
  for (const key of ['actions', 'targets', 'content']) assert(!Object.hasOwn(result, key));
  const [full] = lookup({ sequence: 2 }, 130000).records;
  assert.equal(full.description, description);
  assert.equal(full.actions.length, 256);
  assert.equal(full.targets.length, 24);
  assert.equal(full.content, item.content);
  assert.equal(full.more, undefined);
});

test('Super pages use spare room and preserve approved order, links and the first unseen row', () => {
  const sessions = Array.from({ length: 205 }, () => randomUUID());
  const supers = Array.from({ length: 270 }, (_, i) => ({
    session: sessions[i % sessions.length],
    run: randomUUID(),
    mode: 'ask',
    state: 'completed',
    at: 300 - i,
  }));
  const focus = sessions[1];
  const jobs = supers.filter((s) => s.session === focus);
  const workers = [
    { run: jobs[1].run, workerId: 'api' },
    { run: supers[2].run, workerId: 'other' },
    { run: jobs[1].run, workerId: 'ui' },
  ];
  const read = (name, args, limit) =>
    queryRecords(
      workers,
      name,
      JSON.stringify(args),
      supers,
      undefined,
      undefined,
      limit === undefined ? undefined : (page) => page.records.length <= limit,
    );
  const list = 'list_super_sessions',
    history = 'get_super_records';
  assert.equal(read(list, {}).next, 6);
  const found = [];
  let next = 0;
  do {
    const page = read(list, { offset: next }, 31);
    assert.equal(page.total, sessions.length);
    assert.equal(page.records.length, Math.min(31, sessions.length - next));
    assert(!page.records.some((r) => 'workerIds' in r));
    found.push(...page.records.map((r) => r.session));
    next = page.next;
    assert.equal(next, found.length < sessions.length ? found.length : null);
  } while (next !== null);
  assert.deepEqual(found, sessions);
  assert.deepEqual(read(list, { offset: 500 }, 31), { records: [], total: 205, next: null });
  const first = read(history, { session: focus }, 1);
  assert.equal(first.next, 1);
  assert.deepEqual(first.records, [{ ...jobs[0], workerIds: [] }]);
  const last = read(history, { session: focus, offset: first.next }, 1);
  assert.deepEqual(last.records, [{ ...jobs[1], workerIds: ['api', 'ui'] }]);
  assert.equal(last.next, null);
  assert.equal(read(history, { session: 'not-approved' }, 31).total, 0);
  for (const offset of [null, 0.1, -1, '1']) assert.throws(() => read(list, { offset }, 31), /DENIED/);
  assert.throws(() => read(history, { session: focus, path: 'x' }, 1), /DENIED/);
});

for (const [execution, diagnostic, label] of [
  ['linux-bash', 'bash-v1', 'Bash'],
  ['windows-powershell', 'powershell-v1', 'Windows PowerShell'],
]) {
  test('8192 keeps Main investigating a reused Worker with ' + label + ' capabilities', async () => {
    const workerId = 'a'.repeat(64);
    const session = randomUUID();
    const workerContext = workerCapabilityContext({
      view: { state: 'declared', model: 'matched', suite: 'node' },
      execution,
      diagnostic,
    });
    assert(workerContext.includes('offline ' + label));
    const logs = Array.from({ length: 17 }, (_, i) => [i + 1, 'bash', true, i === 0 ? 1 : 0]);
    const rows = Array.from({ length: 10 }, (_, i) => ({
      workerId,
      session,
      run: randomUUID(),
      module: '服务端支付模块',
      files: 9,
      state: 'completed',
      delivery: 'saved',
      workerState: 'completed',
      subagents: 2,
      activeSubagents: 0,
      runCalls: 17,
      lastTool: 'bash',
      lastToolReturned: true,
      lastExit: 0,
      activity: logs.slice(-6).map(([ordinal, name, returned, exit]) => ({ ordinal, name, returned, exit })),
      activityLog: logs,
      checkLog: [
        [2, 'bash', 0],
        [1, 'bash', 1, 2],
      ],
      recovered: true,
      sharedLog: [[3, 'test', 0]],
      ...(i === 0 && { needsIntervention: true, needsMainIntervention: true, delivery: 'conflict' }),
    }));
    const supers = rows.map(({ session, run, state }, i) => ({
      session,
      run,
      state,
      mode: 'build',
      at: Date.now() - i,
    }));
    const job = { workerId, run: rows[0].run };
    const plan = [
      ['list_super_sessions', {}],
      ['get_super_records', { session }],
      ['list_worker_sessions', {}],
      ['get_worker_records', { workerId }],
      ['get_worker_activity', job],
      ['get_worker_checks', job],
      ['list_worker_attention', {}],
    ];
    const results = new Map(plan.map(([name]) => [name, []]));
    let step = 0,
      offset = 0;
    const { events } = await ask(
      rows,
      (request, index) => {
        assert(index < 45);
        assert.equal(request.tools?.length, 7, 'lost Main tools at ' + plan[step]?.[0]);
        if (index) {
          const [name] = plan[step];
          const page = JSON.parse(request.messages.at(-1).content);
          assert(!page.omitted && page.records.length);
          const found = results.get(name);
          found.push(...page.records);
          if (page.next !== null) {
            assert.equal(page.next, found.length);
            offset = page.next;
          } else {
            assert.equal(found.length, page.total);
            offset = 0;
            step++;
          }
        }
        if (step === plan.length) return;
        const [name, args] = plan[step];
        return [query('q' + index, name, { ...args, offset })];
      },
      96,
      undefined,
      { workerContext, supers },
      8192,
    );
    assert.deepEqual(
      results.get('list_super_sessions').map((r) => r.session),
      [session],
    );
    assert.deepEqual(
      results.get('get_super_records').map((r) => r.run),
      rows.map((r) => r.run),
    );
    assert.deepEqual(
      results.get('list_worker_sessions').map((r) => r.workerId),
      [workerId],
    );
    assert.deepEqual(
      results.get('get_worker_records').map((r) => r.run),
      rows.map((r) => r.run),
    );
    assert.deepEqual(
      results.get('get_worker_activity').map((r) => r.ordinal),
      logs.map((r) => r[0]),
    );
    assert.deepEqual(
      results.get('get_worker_checks').map((r) => [r.scope, r.ordinal, r.resolvedBy]),
      [
        ['shared', 3, undefined],
        ['worker', 2, undefined],
        ['worker', 1, 2],
      ],
    );
    assert.deepEqual(
      results.get('list_worker_attention').map((r) => r.run),
      [job.run],
    );
    assert(events.filter((name) => name === 'main.records').length > 2);
  });
}

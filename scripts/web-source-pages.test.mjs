import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { externalQuery } from '../product/composition/dist/external-query.js';
import { ask, query } from './web-query-fixture.mjs';

function sourceDirectory() {
  const session = randomUUID();
  const sources = Array.from({ length: 9 }, (_, n) => ({
    id: randomUUID(),
    revision: n + 1,
    name: '每日摘要 ' + n,
    description: '汇总近期活动',
    category: 'agent',
    adapter: 'agent',
    provider: 'daily-' + n,
    kind: 'agent',
    state: 'active',
    secretConfigured: false,
    path: '/digest-' + n,
    task: n ? '整理变更' : '🌟项目进度\n'.repeat(200) + '只汇总本周',
    subscriptions: Array.from({ length: n ? 1 : 47 }, (_, i) => ({
      session: i ? randomUUID() : session,
      revision: i + 1,
    })),
  }));
  return { session, sources, events: [], older: false };
}

test('8192 reads every approved source, long report and subscriber before managing the last source', async () => {
  const external = sourceDirectory();
  const first = external.sources[0];
  const filter = { subscription: 'mine', category: 'agent' };
  const pending = [filter];
  const entries = [],
    subscribers = [],
    writes = [];
  let metadata = '';
  const { sent } = await ask(
    [],
    (request, index) => {
      assert(index < 70, 'directory did not advance');
      if (index) {
        const page = JSON.parse(request.messages.at(-1).content);
        if (page.id === 'receipt') return;
        assert(page.records?.length && !page.omitted && !page.error, 'missing source page');
        assert.equal(request.tools?.length, 4);
        for (const row of page.records) {
          if (row.name !== undefined) entries.push(row.id);
          if (row.id === first.id) {
            if (row.name) {
              assert.equal(row.subscriptionCount, first.subscriptions.length);
              assert.equal(row.revision, first.revision);
            }
            if (row.metadataJSON) {
              assert.equal(row.start, Array.from(metadata).length);
              assert(row.metadataJSON.isWellFormed());
              metadata += row.metadataJSON;
            }
            if (row.subscriptions) subscribers.push(...row.subscriptions);
          }
          if (row.more) pending.push(...row.more);
        }
        if (page.next !== null) {
          assert.equal(page.next, entries.length);
          assert.equal(page.total, external.sources.length);
          pending.push({ ...filter, offset: page.next });
        }
      }
      if (pending.length) return [query(String(index), 'list_external_sources', pending.shift())];
      const last = external.sources.at(-1);
      return [
        query(String(index), 'manage_external_source', {
          operation: 'pause',
          source: entries.at(-1),
          revision: last.revision,
        }),
      ];
    },
    96,
    undefined,
    {
      external,
      manageExternal(input) {
        writes.push(input);
        return { id: 'receipt', revision: 10 };
      },
      delegateExternal() {
        assert.fail('Unexpected delegation');
      },
    },
    8192,
  );
  const { subscriptions, ...expected } = first;
  assert.deepEqual(JSON.parse(metadata), expected);
  assert.deepEqual(subscribers, subscriptions);
  assert.deepEqual(
    entries,
    external.sources.map((s) => s.id),
  );
  assert.deepEqual(writes, [{ operation: 'pause', source: entries.at(-1), revision: 9 }]);
  assert(sent.length > 5);
});

test('source cursors cannot outlive a grant or combine different subscribers, filters or source revisions', () => {
  const external = sourceDirectory();
  const [first, second] = external.sources;
  const lookup = (input, view = external, bytes = 730) =>
    externalQuery(
      view,
      'list_external_sources',
      input,
      (page) => Buffer.byteLength(JSON.stringify(page)) <= bytes,
    );
  const [full] = lookup({ source: first.id }, external, 65536).records;
  assert.deepEqual(full, first);
  const {
    records: [summary],
    next,
  } = lookup({});
  assert.equal(next, 1);
  const [cursor] = summary.more;
  assert.equal(cursor.source, first.id);
  const partial = lookup(cursor).records[0];
  assert.equal(partial.start, 0);
  assert.deepEqual(partial.subscriptions, first.subscriptions.slice(0, partial.subscriptions.length));
  assert(partial.more.length);
  assert.deepEqual(
    lookup(partial.more[0]).records[0].subscriptions[0],
    first.subscriptions[partial.subscriptions.length],
  );
  for (const input of [
    { cursor: cursor.cursor },
    { ...cursor, source: second.id },
    { ...cursor, query: 'no-match' },
    { ...cursor, subscription: 'none' },
    { ...cursor, offset: 1 },
    { ...cursor, cursor: null },
    { ...cursor, cursor: cursor.cursor + 'x' },
    { ...cursor, cursor: cursor.cursor.replace(':0:', ':9999:') },
    { ...cursor, cursor: cursor.cursor.replace(':0:', ':-1:') },
  ])
    assert.throws(() => lookup(input));
  assert.throws(() => lookup(cursor, { ...external, session: randomUUID() }), /DENIED/);
  assert.throws(
    () =>
      lookup(cursor, {
        ...external,
        check() {
          throw Error('DENIED');
        },
      }),
    /DENIED/,
  );
  for (const row of [
    { ...first, revision: first.revision + 1 },
    { ...first, subscriptions: first.subscriptions.slice(0, 1) },
  ])
    assert.throws(() => lookup(cursor, { ...external, sources: [row] }), /DENIED/);
  const worker = { ...external, sources: [{ ...first, subscriptions: first.subscriptions.slice(0, 1) }] };
  const [own] = lookup({}, worker).records;
  assert.equal(own.subscriptionCount, 1);
  assert.deepEqual(lookup(own.more[0], worker).records[0].subscriptions, first.subscriptions.slice(0, 1));
  assert.deepEqual(lookup({ recipient: first.subscriptions[2].session }, worker).records, []);
});

test('source overviews fit hundreds of rows, reveal no report bodies and resume at the first unread match', async () => {
  const external = sourceDirectory();
  const template = external.sources[0];
  external.sources = Array.from({ length: 205 }, (_, i) => ({
    ...template,
    name: '日报 ' + i,
    id: randomUUID(),
    subscriptions: i % 2 ? template.subscriptions : [],
  }));
  const lookup = (args, bytes) =>
    externalQuery(
      external,
      'list_external_sources',
      { summary: true, ...args },
      (page) => Buffer.byteLength(JSON.stringify(page)) <= bytes,
    );
  const large = lookup({}, 64000);
  assert.equal(large.records.length, 205);
  assert.equal(large.next, null);
  assert(!JSON.stringify(large).includes('只汇总本周'));
  assert(!JSON.stringify(large).includes(template.subscriptions[1].session));
  assert.equal(large.records[0].subscriptionCount, 0);
  assert.equal(large.records[1].subscriptionCount, template.subscriptions.length);
  assert.equal(large.records[1].mine, true);
  const seen = [];
  let offset = 0;
  do {
    const page = lookup({ subscription: 'none', offset }, 1950);
    assert(page.records.length > 0);
    assert.equal(page.total, 103);
    for (const row of page.records) {
      assert.equal(row.subscriptionCount, 0);
      assert.equal(row.mine, false);
      seen.push(row.id);
    }
    offset = page.next;
    assert.equal(offset, seen.length < 103 ? seen.length : null);
  } while (offset);
  assert.deepEqual(
    seen,
    external.sources.filter((s) => !s.subscriptions.length).map((s) => s.id),
  );
  const actual = [];
  const { sent } = await ask(
    [],
    (request, index) => {
      assert(index < 70);
      if (index) {
        const page = JSON.parse(request.messages.at(-1).content);
        assert(page.records.length && !page.omitted);
        assert.equal(page.total, 205);
        for (const row of page.records) {
          assert(!row.task && !row.subscriptions);
          actual.push(row.id);
        }
        if (page.next === null) return;
        assert.equal(page.next, actual.length);
      }
      return [query(String(index), 'list_external_sources', { summary: true, offset: actual.length })];
    },
    96,
    undefined,
    {
      external,
      manageExternal() {
        assert.fail('Read only');
      },
      delegateExternal() {
        assert.fail('Read only');
      },
    },
    8192,
  );
  assert.deepEqual(
    actual,
    external.sources.map((row) => row.id),
  );
  assert(sent.length < 1 + Math.ceil(205 / 4));
  assert.throws(() => lookup({ summary: 'false' }, 1000));
  assert.throws(() => lookup({ source: template.id, cursor: 'invalid' }, 1000));
});

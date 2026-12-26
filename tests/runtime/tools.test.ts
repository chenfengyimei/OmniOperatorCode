import { test, expect } from 'vitest';
import { Catalog, type Binding } from '@omnioperator/rt-tools';
import { attach, project } from '@omnioperator/rt-tools/projection-v2';
import { projectRun } from '@omnioperator/rt-tools/projection-v3';
import type { HistoryEntry } from '@omnioperator/rt-contracts';
import { port, tool, settled } from './fixtures.ts';
function binding(name: string, mode: Binding['mode'] = 'read'): Binding {
  return { spec: { ...tool, name }, workspace: 'w', identity: 'same', mode, port };
}
const call = (name: string, i: number) => ({ id: 'c' + i, name, arguments: '{}' });
test('project preserves a read across a test and reminder, even with a reused call id', () => {
  const read = { ...port };
  attach(read, ({ operationId }) => 'data for ' + operationId);
  const catalog = new Catalog([{ ...binding('read'), port: read }, binding('test')]);
  const intents = ['read', 'test'].map((name, index) => {
    const intent = catalog.plan([call(name, 0)], ['read', 'test'], 'r', index + 1)[0];
    expect(intent).toBeDefined();
    if (!intent) throw Error('missing intent');
    return {
      ...intent,
      state: 'settled' as const,
      operationId: name,
      result: {
        callId: intent.call.id,
        status: 'ok' as const,
        effect: 'none' as const,
        digest: String(index).repeat(64),
      },
    };
  });
  const history: HistoryEntry[] = [];
  for (const intent of intents) {
    history.push(
      { runId: 'r', message: { role: 'assistant', content: '', calls: [intent.call] } },
      {
        runId: 'r',
        message: { role: 'tool', callId: intent.call.id, content: JSON.stringify(intent.result) },
      },
    );
  }
  const older = history[1];
  expect(older).toBeDefined();
  if (!older) throw Error('missing history');
  history.unshift({ ...older, runId: 'older' });
  history.push({ runId: 'r', message: { role: 'user', content: 'continue' } });
  expect(project(catalog, history, 'r', intents)).toEqual(history);
  const view = projectRun(catalog, history, 'r', intents, ['read', 'test'], 8192);
  expect(projectRun(catalog, history, 'r', intents, ['test'], 8192)).toEqual(history);
  expect(projectRun(catalog, history, 'r', intents, ['read'], 1)).toEqual(history);
  expect(() => projectRun(catalog, history, 'r', intents.slice(1), ['read'], 8192)).toThrow('CORRUPT');
  expect(() => projectRun(catalog, history, 'r', [...intents, ...intents], ['read'], 8192)).toThrow(
    'CORRUPT',
  );
  const projected = view[2];
  expect(projected).toBeDefined();
  if (!projected) throw Error('missing projected read');
  expect(JSON.parse(projected.message.content).untrustedData).toBe('data for read');
  expect(view[0]).toBe(history[0]);
  expect(view[4]).toBe(history[4]);
  expect(JSON.stringify(history)).not.toContain('untrustedData');
  const corrupted = history[2];
  expect(corrupted).toBeDefined();
  if (!corrupted) throw Error('missing corruptible history');
  corrupted.message.content = '{}';
  expect(() => projectRun(catalog, history, 'r', intents, ['read', 'test'], 8192)).toThrow('CORRUPT');
});
test('whole-run projection checks every pair before reading, respects revocation and prefers the newest bytes', () => {
  const reader = { ...port };
  let live = true;
  const reads: string[] = [];
  attach(reader, ({ key }) => {
    reads.push(key);
    return live ? key + '新'.repeat(100) : undefined;
  });
  const catalog = new Catalog([{ ...binding('read'), port: reader }]);
  const history: HistoryEntry[] = [];
  const intents = [1, 2].map((step) => {
    const [intent] = catalog.plan([call('read', 0)], ['read'], 'r', step);
    if (!intent) throw Error();
    const result = {
      callId: 'c0',
      status: 'ok' as const,
      effect: 'none' as const,
      digest: String(step).repeat(64),
    };
    history.push(
      { runId: 'r', message: { role: 'assistant', calls: [intent.call], content: '' } },
      { runId: 'r', message: { role: 'tool', callId: 'c0', content: JSON.stringify(result) } },
    );
    return { ...intent, state: 'settled' as const, operationId: 'op' + step, result };
  });
  const keys = intents.map((t) => t.key);
  expect(() => projectRun(catalog, history, 'r', intents.slice().reverse(), ['read'], 8192)).toThrow(
    'CORRUPT',
  );
  expect(reads).toEqual([]);
  const all = projectRun(catalog, history, 'r', intents, ['read'], 8192);
  expect(reads).toEqual(keys.slice().reverse());
  for (const [index, key] of keys.entries()) expect(all[2 * index + 1]?.message.content).toContain(key);
  const bytes = Buffer.byteLength(JSON.stringify(all[3]?.message));
  const latest = projectRun(catalog, history, 'r', intents, ['read'], bytes);
  expect(latest[3]).toEqual(all[3]);
  expect(latest[1]).toBe(history[1]);
  expect(projectRun(catalog, history, 'r', intents, ['read'], bytes - 1)).toEqual(history);
  live = false;
  expect(projectRun(catalog, history, 'r', intents, ['read'], 8192)).toEqual(history);
  expect(projectRun(new Catalog([binding('read')]), history, 'r', intents, ['read'], 8192)).toEqual(history);
  expect(JSON.stringify(history)).not.toContain('新');
});
test('reject full batch before any dispatch, including authority and duplicate keys', () => {
  const catalog = new Catalog([binding('one')]);
  for (const args of ['{}{}', '{"grantId":"x"}', '{"a":1,"a":1}', '{', 'null']) {
    expect(() =>
      catalog.plan([call('one', 0), { ...call('one', 1), arguments: args }], ['one'], 'r', 1),
    ).toThrow();
  }
  expect(() => catalog.plan([call('one', 0)], [], 'r', 1)).toThrow('DENIED');
  expect(() => catalog.describe(['one'], 'other')).toThrow('DENIED');
  expect(() => new Catalog([binding('one'), { ...binding('two'), identity: 'other' }])).toThrow('CONFLICT');
});
test('independent calls bounded, ordered feedback, write fence and durable intent', async () => {
  const sequence: string[] = [],
    completed: string[] = [];
  const gate = Promise.withResolvers<void>();
  const catalog = new Catalog(
    ['a', 'b', 'write', 'c'].map((name) => ({
      ...binding(name, name === 'write' ? 'exclusive' : 'read'),
      port: {
        ...port,
        async submit(_: string, id: string) {
          sequence.push(id);
          if (id === 'c0') await gate.promise;
          if (id === 'c1') gate.resolve();
          completed.push(id);
          return settled(id);
        },
      },
    })),
  );
  const names = ['a', 'b', 'write', 'c'];
  const intents = catalog.plan(names.map(call), names, 'r', 2);
  const changes: string[] = [];
  expect(
    await catalog.advance(
      intents,
      2,
      () => false,
      (t) => changes.push(t.state),
    ),
  ).toBe('settled');
  expect(completed).toEqual(['c1', 'c0', 'c2', 'c3']);
  expect(sequence).toEqual(intents.map((t) => t.result?.callId));
  expect(changes.slice(0, 2)).toEqual(['sent', 'sent']);
});
test('ambiguous admission and bad result never trigger resubmit', async () => {
  let sends = 0;
  const catalog = new Catalog([
    {
      ...binding('a'),
      port: {
        async submit() {
          sends++;
          throw Error();
        },
        async inspect() {
          return { ...settled('wrong') };
        },
      },
    },
  ]);
  const intents = catalog.plan([call('a', 0)], ['a'], 'r', 1);
  for (let i = 0; i < 3; i++)
    expect(
      await catalog.advance(
        intents,
        2,
        () => false,
        () => {},
      ),
    ).toBe('review');
  expect(sends).toBe(1);
});
test('a failed sent journal prevents admission and preserves the failure code', async () => {
  let submits = 0;
  const catalog = new Catalog([
    {
      ...binding('read'),
      port: {
        ...port,
        async submit(_, id) {
          submits++;
          return settled(id);
        },
      },
    },
  ]);
  const intents = catalog.plan([call('read', 0)], ['read'], 'r', 1);
  await expect(
    catalog.advance(
      intents,
      1,
      () => false,
      () => {
        throw new Error('CONFLICT');
      },
    ),
  ).rejects.toThrow('CONFLICT');
  expect(submits).toBe(0);
});

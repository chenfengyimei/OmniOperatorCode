import { test, expect } from 'vitest';
import { isDeepStrictEqual } from 'node:util';
import {
  publication,
  delivery,
  type Slot,
  type PublicationPort,
  type WritePort,
} from '@omnioperator/product-delivery';
import type { Delivery } from '@omnioperator/pd-contracts';

function slot<T>(): Slot<T> {
  let value: T | undefined;
  return {
    read: () => structuredClone(value),
    compareAndSet(before, next) {
      if (!isDeepStrictEqual(value, before)) throw Error('CONFLICT');
      value = structuredClone(next);
    },
  };
}
const original: Delivery = {
  id: 'write',
  project: 'one',
  base: 'a'.repeat(64),
  candidate: 'b'.repeat(64),
  approval: 'ticket',
  state: 'prepared',
};
function writeLab() {
  const baseline = { identity: 'project', tree: original.base, index: 'untouched', references: 'kept' };
  const actual = { ...baseline };
  const facts = { permit: true, stopped: true, interrupt: false, effects: 0 };
  const saved = slot<Delivery>();
  const port: WritePort = {
    authorized: () => facts.permit,
    observe: async () => ({ ...actual }),
    stopped: async () => facts.stopped,
    submit: async (r, action) => {
      expect(saved.read()?.state).toBe(action === 'apply' ? 'applying' : 'restoring');
      facts.effects++;
      actual.tree = action === 'apply' ? r.candidate : r.base;
      if (facts.interrupt) throw Error('lost reply');
    },
  };
  return { actual, facts, open: () => delivery(original, baseline, port, saved) };
}
test('writeback requires independent permission for undo and respects unrelated changes', async () => {
  const { open, actual, facts } = writeLab();
  expect((await open().execute('apply')).state).toBe('applied');
  facts.permit = false;
  await expect(open().execute('undo')).rejects.toThrow('DENIED');
  facts.permit = true;
  actual.index = 'modified';
  await expect(open().execute('undo')).rejects.toThrow('CONFLICT');
  actual.index = 'untouched';
  expect((await open().execute('undo')).state).toBe('restored');
  expect(actual.tree).toBe(original.base);
  expect(facts.effects).toBe(2);
});
test('lost acknowledgement requires actual stop and tree verification after restart', async () => {
  const { open, actual, facts } = writeLab();
  facts.interrupt = true;
  facts.stopped = false;
  expect((await open().execute('apply')).state).toBe('applying');
  expect((await open().inspect()).state).toBe('applying');
  await expect(open().execute('apply')).rejects.toThrow('CONFLICT');
  facts.stopped = true;
  actual.references = 'changed';
  expect((await open().inspect()).state).toBe('review');
  expect(facts.effects).toBe(1);
});
test('competing writers persist a single intent before the effect', async () => {
  const { open, facts } = writeLab();
  const results = await Promise.allSettled([open().execute('apply'), open().execute('apply')]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(facts.effects).toBe(1);
});
function publishLab() {
  const spec = {
    repository: 'test',
    target: 'refs/heads/feature',
    candidate: 'a'.repeat(40),
    expected: 'b'.repeat(40),
    scope: 'target',
    remotes: ['github', 'gitee'] as const,
    deadline: 60,
  };
  const heads = new Map<string, string>(spec.remotes.map((name) => [name, spec.expected]));
  const approvals = new Set<string>();
  const facts = { allowed: true, now: 5, offline: false, unknown: false };
  const batches: string[][] = [];
  const saved = slot<ReturnType<ReturnType<typeof publication>['current']>>();
  const sent = new Set<string>();
  const port: PublicationPort = {
    now: () => facts.now,
    approved: (k) => approvals.has(k),
    ancestor: () => facts.allowed,
    read: async (remote) => {
      if (facts.offline) throw Error('offline');
      return heads.get(remote);
    },
    inspect: async (key) => (sent.has(key) ? 'stopped' : facts.unknown ? 'unknown' : 'unsubmitted'),
    submit: async (rows) => {
      batches.push(rows.map((r) => r.plan.remote ?? ''));
      const row = rows[0];
      if (!row?.plan.remote) throw Error('missing');
      expect(saved.read()?.rows.some((r) => r.key === row.key && r.state === 'sent')).toBe(true);
      heads.set(row.plan.remote, spec.candidate);
      sent.add(row.key);
      throw Error('lost reply');
    },
  };
  const open = () => publication(spec, port, saved);
  for (const row of open().propose()) approvals.add(row.approval);
  return { open, facts, batches, approvals, heads, spec };
}
test('partial publication only sends the proven missing side under a fresh approval', async () => {
  const { open, approvals, batches } = publishLab();
  expect((await open().inspect()).state).toBe('pending');
  expect(await open().publish()).toMatchObject({ state: 'partial', outstanding: ['gitee'] });
  await expect(open().publish()).rejects.toThrow('CONFLICT');
  await expect(open().publish(true)).rejects.toThrow('DENIED');
  for (const r of open().propose(true)) approvals.add(r.approval);
  expect((await open().publish(true)).state).toBe('published');
  expect((await open().inspect()).state).toBe('published');
  expect(batches).toEqual([['github', 'gitee'], ['gitee']]);
});
test('missing stop information, lost remote or changed base forbid replay', async () => {
  const { open, facts, batches } = publishLab();
  await open().publish();
  facts.unknown = true;
  await expect(open().publish(true)).rejects.toThrow('REVIEW');
  facts.offline = true;
  expect((await open().inspect()).state).toBe('pending');
  expect(() => open().propose(true)).toThrow('REVIEW');
  expect(batches).toHaveLength(1);
});
test('remote fast-forward, deadline, candidate and approval are all required', async () => {
  const { open, heads, batches, facts, approvals, spec } = publishLab();
  heads.set('gitee', spec.candidate);
  await expect(open().publish()).rejects.toThrow('CONFLICT');
  heads.set('gitee', spec.expected);
  facts.allowed = false;
  await expect(open().publish()).rejects.toThrow('DENIED');
  facts.allowed = true;
  facts.now = 60;
  await expect(open().publish()).rejects.toThrow('DENIED');
  facts.now = 59;
  approvals.clear();
  await expect(open().publish()).rejects.toThrow('DENIED');
  expect(batches).toHaveLength(0);
});

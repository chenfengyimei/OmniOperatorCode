import { test, expect } from 'vitest';
import { hash, openTree, recoverPatch, bindScope } from '@omnioperator/cp-core';
import { openEngineeringLedger } from '@omnioperator/engineering-host';
import {
  advancePublication,
  preparePublication,
  type Publication,
  type Port,
} from '@omnioperator/git-governance';
import type { View } from '@omnioperator/protocols';

const intent = {
  workspace: 'ws',
  key: hash('call'),
  kind: 'edit' as const,
  scope: hash('scope'),
  actor: 'worker',
  request: hash('request'),
  input: hash('input'),
  before: hash('before'),
  after: hash('after'),
};
const receipt = {
  operationId: 'op',
  reason: 'succeeded' as const,
  at: 1,
  effect: 'applied' as const,
  result: hash('result'),
};
const view: View = { id: 'op', phase: 'settled', revision: 2, cleanup: 'clear', receipt };
const invalid: [string, View | undefined][] = [
  ['F01 missing original key', undefined],
  ['F02 missing receipt', { id: 'op', phase: 'settled', revision: 2, cleanup: 'clear' }],
  ['F03 cleanup held', { ...view, cleanup: 'held' }],
  ['F04 unresolved review', { ...view, phase: 'review' }],
  ['F05 unknown effect', { ...view, receipt: { ...receipt, effect: 'unknown' } }],
  ['F06 receipt substitution', { ...view, id: 'other' }],
  ['F07 missing result hash', { ...view, receipt: { ...receipt, result: 'unbound' } }],
  ['F08 effect absent on edit', { ...view, receipt: { ...receipt, effect: 'none' } }],
  ['F09 invalid view revision', { ...view, revision: 0 }],
  ['F10 uncommitted result', { ...view, phase: 'intent' }],
];
for (const [label, raw] of invalid)
  test(label, async () => {
    const db = openEngineeringLedger('project', 'trusted');
    try {
      db.begin(intent);
      let n = 0;
      for (let i = 0; i < 2; i++) {
        const blocked = await db.recover(
          'ws',
          async () => raw,
          async () => {
            n++;
            return intent.after;
          },
        );
        expect(blocked).toHaveLength(1);
      }
      expect(n).toBe(0);
      expect(() => db.begin({ ...intent, key: hash('new') })).toThrow('BLOCKED');
      db.check('independent', intent.after);
    } finally {
      db.close();
    }
  });
test('F11 crash after effect, mismatched snapshot, then valid reconciliation once', async () => {
  const db = openEngineeringLedger('project', 'trusted');
  try {
    db.begin(intent);
    for (const result of [intent.before, intent.after, intent.after]) {
      await db.recover(
        'ws',
        async (a, k) => {
          expect([a, k]).toEqual(['worker', intent.key]);
          return view;
        },
        async (i, d) => {
          expect(d).toBe(receipt.result);
          expect(i.scope).toBe(intent.scope);
          return result;
        },
      );
      expect(db.pending('ws').length).toBe(result === intent.before ? 1 : 0);
    }
    expect(db.events().map((e) => e.kind)).toEqual(['intent', 'settled']);
  } finally {
    db.close();
  }
});

function setup() {
  let active = true;
  const tree = openTree(
    'ws',
    'worker',
    [
      ['a', 'aa'],
      ['b', 'bb'],
    ],
    () => active,
  );
  const digest = tree.digest(),
    old = tree.observe('a').digest;
  const changes = [{ kind: 'delete' as const, path: 'a', expected: old }];
  const preview = tree.preview('request', changes);
  return {
    tree,
    digest,
    changes,
    preview,
    revoke() {
      active = false;
    },
  };
}
test('F12 revoked after preview', () => {
  const f = setup();
  f.revoke();
  expect(() => f.tree.commit('request', f.changes, 1, f.preview.digest)).toThrow();
  expect(f.tree.digest()).toBe(f.digest);
});
test('F13 preview mismatch', () => {
  const f = setup();
  expect(() => f.tree.commit('request', f.changes, 1, hash('different'))).toThrow('CONFLICT');
  expect(f.tree.digest()).toBe(f.digest);
});
test('F14 second change fails without publishing the first', () => {
  const f = setup();
  expect(() =>
    f.tree.preview('request', [...f.changes, { kind: 'delete', path: 'b', expected: hash('stale') }]),
  ).toThrow('STALE');
  expect(f.tree.digest()).toBe(f.digest);
});
test('F15 file alias appears mid-batch', () => {
  const f = setup();
  expect(() =>
    f.tree.preview('request', [...f.changes, { kind: 'create', path: 'B', text: 'collision' }]),
  ).toThrow('ALIAS');
  expect(f.tree.digest()).toBe(f.digest);
});
test('F16 lost patch confirmation', () => {
  const f = setup();
  for (let i = 0; i < 2; i++)
    expect(f.tree.commit('request', f.changes, 1, f.preview.digest)).toBe(f.preview.candidate);
  expect(f.tree.revision()).toBe(2);
  expect(recoverPatch(f.preview, hash('unknown'))).toBe('waiting-review');
});
test('F17 intervening write', () => {
  const f = setup(),
    b = [{ kind: 'delete' as const, path: 'b', expected: f.tree.observe('b').digest }];
  f.tree.commit('other', b, 1, f.tree.preview('other', b).digest);
  expect(() => f.tree.commit('request', f.changes, 1, f.preview.digest)).toThrow('STALE');
  expect(f.tree.read('a')).toBe('aa');
});
for (const [name, drift] of [
  ['F18 assignment replaced', { assignment: 'different' }],
  ['F19 task revision superseded', { revision: 2 }],
  ['F20 generation fenced', { generation: 2 }],
  ['F21 policy tightened', { write: [] }],
  ['F22 scope expired', {}],
] as const)
  test(name, () => {
    const scope = {
      project: 'project',
      actor: 'worker',
      workspace: 'ws',
      assignment: 'job',
      generation: 1,
      revision: 1,
      read: ['.'],
      write: ['src'],
      tools: ['edit'],
      expires: 10,
      policy: 'fixed',
    };
    let current = hash(scope),
      now = 1;
    const guard = bindScope(
      scope,
      () => now,
      () => current,
    );
    const request = { tool: 'edit', mode: 'write' as const, paths: ['src/a'], inputDigest: hash('patch') };
    guard.authorize(request);
    current = hash({ ...scope, ...drift });
    if (!Object.keys(drift).length) now = 10;
    expect(() => guard.authorize(request)).toThrow('STALE');
  });
for (const cut of [
  'F23 intent persistence',
  'F24 authorization during read',
  'F25 before effect',
  'F26 response lost',
  'F27 missing stop proof',
  'F28 observation failed',
  'F29 competing ref',
  'F30 journal lost final ack',
])
  test(cut, async () => {
    const old = 'a'.repeat(40),
      candidate = 'b'.repeat(40);
    let ref = old,
      auth = true,
      sends = 0,
      reads = 0,
      crash = true;
    const code = cut.slice(0, 3);
    let disk = preparePublication(
      {
        repository: 'repo',
        target: 'refs/heads/main',
        expected: old,
        candidate,
        action: 'push',
        remote: 'origin',
      },
      'scope',
      10,
      ['origin'],
    );
    const port: Port = {
      authorized: () => auth,
      ancestor: () => true,
      observe: async () => {
        reads++;
        if (code === 'F24') auth = false;
        if (reads === 2 && code === 'F28') throw Error('offline');
        return ref;
      },
      apply: async () => {
        sends++;
        if (code === 'F25') throw Error('interrupted');
        ref = code === 'F29' ? 'c'.repeat(40) : candidate;
        if (code === 'F26') throw Error('offline');
        return { id: 'operation', clear: code !== 'F27' };
      },
      inspect: async (key) => {
        expect(key).toBe(disk.key);
        return code === 'F25' ? undefined : { id: 'operation', clear: code !== 'F27' };
      },
    };
    const save = (v: Publication) => {
      if (crash && ((code === 'F23' && v.state === 'sent') || (code === 'F30' && v.state === 'verified')))
        throw Error('journal');
      disk = v;
    };
    const advance = () => advancePublication(disk, 'scope', 10, ['origin'], () => 1, port, save);
    if (code === 'F23' || code === 'F24') {
      await expect(advance()).rejects.toThrow(code === 'F23' ? 'journal' : 'APPROVAL');
      expect(sends).toBe(0);
      expect(disk.state).toBe('prepared');
      return;
    }
    await advance();
    crash = false;
    for (let i = 0; i < 2; i++) await advance();
    expect(sends).toBe(1);
    expect(disk.state).toBe(
      code === 'F29' ? 'conflict' : ['F25', 'F27'].includes(code) ? 'review' : 'verified',
    );
  });

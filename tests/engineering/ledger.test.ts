import { test, expect } from 'vitest';
import { withTempDirectory } from '@omnioperator/testing';
import { openEngineeringLedger } from '@omnioperator/engineering-host';
import { hash } from '@omnioperator/cp-core';
const r = {
  key: hash('call'),
  kind: 'edit' as const,
  scope: hash('scope'),
  workspace: 'ws',
  actor: 'worker',
  request: hash('request'),
  input: hash('input'),
  before: hash('old'),
  after: hash('new'),
};
test('SQLite intent survives two reopens, no replay on missing receipt, candidate must match', async () => {
  await withTempDirectory(async (root) => {
    const open = () => openEngineeringLedger('project', 'trusted', root);
    const first = open();
    try {
      first.begin(r);
      expect(() => first.begin(r)).toThrow('CONFLICT');
      expect(() => first.begin({ ...r, key: hash('other') })).toThrow('BLOCKED');
      expect(() => open()).toThrow();
      first.checkpoint();
    } finally {
      first.close();
    }
    for (let i = 0; i < 2; i++) {
      const next = open();
      try {
        expect(
          await next.recover(
            'ws',
            async (a, k) => {
              expect([a, k]).toEqual([r.actor, r.key]);
              return undefined;
            },
            async () => r.after,
          ),
        ).toHaveLength(1);
        expect(() => next.settle(r.key, r.scope, 'op', hash('receipt'), r.before)).toThrow('UNKNOWN');
        expect(() => next.check('ws', r.before)).toThrow('BLOCKED');
        next.check('independent', r.after);
      } finally {
        next.close();
      }
    }
    const final = open();
    try {
      final.settle(r.key, r.scope, 'op', hash('receipt'), r.after);
      final.settle(r.key, r.scope, 'op', hash('receipt'), r.after);
      expect(final.pending('ws')).toHaveLength(0);
      expect(final.events().map((e) => e.kind)).toEqual(['intent', 'settled']);
      expect(() => final.check('ws', r.before)).toThrow('STALE');
      final.check('ws', r.after);
    } finally {
      final.close();
    }
    expect(() => openEngineeringLedger('foreign', 'trusted', root)).toThrow();
  });
});

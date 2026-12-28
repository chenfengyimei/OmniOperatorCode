import { expect, it } from 'vitest';
import { createArcs, type Governance } from '@omnioperator/arcs-sdk';
import { disk } from '../owa/common.js';

const shape = '{"type":"object","properties":{},"additionalProperties":false}';
const agreement = {
  id: 'api',
  version: '1.0.0',
  participants: ['a', 'b'],
  sources: ['spec'],
  provider: ['support'],
  consumer: ['client'],
  shared: [],
  input: shape,
  output: shape,
  events: ['notify'],
  lifecycle: ['publish'],
  checks: ['compatibility'],
  migration: 'test',
  declaration: '0'.repeat(64),
};
const group = {
  id: 'release',
  members: ['a', 'b'],
  order: ['a', 'b'],
  contracts: ['api'],
  milestones: ['all'],
  checks: ['review'],
  revision: 1,
};
const delivery = {
  group: group.id,
  inputs: ['1'.repeat(64), '2'.repeat(64)],
  versions: ['1.0.0'],
  evidence: ['one', 'two'],
};
function setup(governance: Governance = {}) {
  const home = disk();
  let now = 100;
  const start = () => createArcs({ ...home, now: () => now }, governance);
  const host = start(),
    a = host.bind('alice');
  for (const id of ['a', 'b', 'c'])
    a.registerSubject(id, { id, projectId: home.projectId, owner: id, kind: 'workstream' });
  return {
    host,
    start,
    a,
    expire: () => {
      now = 500;
    },
  };
}
it.each(['expired', 'rejected', 'superseded'] as const)(
  'a %s proposal releases members, preserves history and cannot be published',
  (reason) => {
    const { host, start, a, expire } = setup();
    let active = host;
    try {
      const change = a.proposeChange('open', agreement, 500);
      const team = { ...group, contracts: [] };
      a.createGroup('create', team);
      const leave = (api: typeof a) =>
        api.changeMembership('leave', { ...team, members: ['a'], order: ['a'], revision: 2 }, 1);
      expect(() => leave(a)).toThrow('OBLIGATION');
      if (reason === 'expired') expire();
      if (reason === 'rejected') {
        const vote = {
          change: change.id,
          subject: 'b',
          decision: 'reject' as const,
          reason: 'wrong endpoint',
          fingerprint: change.fingerprint,
        };
        expect(host.bind('b').submitOpinion('no', vote).decision).toBe('reject');
        expect(host.bind('b').submitOpinion('no', vote).decision).toBe('reject');
      }
      if (reason === 'superseded') {
        const c = a.proposeChange('replacement', { ...agreement, version: '2.0.0' }, 1000);
        a.publishVersion('publish', c.id, c.fingerprint);
      }
      host.checkpoint();
      host.close();
      active = start();
      const b = active.bind('alice');
      expect(b.getChanges().find((c) => c.id === change.id)?.state).toBe(
        reason === 'expired' ? 'expired' : 'rejected',
      );
      expect(() => b.publishVersion('forbidden', change.id, change.fingerprint)).toThrow();
      expect(leave(b).members).toEqual(['a']);
      expect(b.getChanges().find((c) => c.id === change.id)?.candidate.digest).toBe(change.candidate.digest);
    } finally {
      active.close();
    }
  },
);
it.each(['contract', 'version', 'result', 'duplicate', 'shape'] as const)(
  'a validator with an invalid %s cannot authorize a change',
  (bad) => {
    const finding = {
      contract: 'api',
      version: '1.0.0',
      validator: 'custom',
      result: 'compatible' as const,
      reasons: [],
    };
    const changed =
      bad === 'duplicate'
        ? [finding, finding]
        : [{ ...finding, [bad]: bad === 'version' ? '2.0.0' : 'other' }];
    const { host, a } = setup({ check: () => changed });
    try {
      expect(() => a.proposeChange('open', { ...agreement, checks: ['custom'] }, 500)).toThrow();
      expect(a.getChanges()).toEqual([]);
    } finally {
      host.close();
    }
  },
);
it('a contract outside the caller relationship cannot be used as a comparison oracle', () => {
  const { host, a } = setup();
  try {
    const c = a.proposeChange('open', agreement, 500);
    a.publishVersion('publish', c.id, c.fingerprint);
    expect(() =>
      host.bind('c').validateContract({ ...agreement, version: '1.1.0', participants: ['b', 'c'] }),
    ).toThrow('DENIED');
  } finally {
    host.close();
  }
});
it.each(['extra version', 'validator', 'obsolete dependency'] as const)(
  'joint delivery rejects mismatched %s',
  (why) => {
    let calls = 0;
    const { host, a } = setup({
      verify: () => {
        calls++;
        return why === 'validator' ? ('false' as unknown as boolean) : true;
      },
    });
    try {
      const c = a.proposeChange('open', agreement, 500);
      a.publishVersion('publish', c.id, c.fingerprint);
      a.createGroup('group', group);
      let versions = delivery.versions;
      if (why === 'extra version') versions = [...versions, '2.0.0'];
      if (why === 'obsolete dependency') {
        const r = a.proposeRelationship('ab', {
          source: 'a',
          target: 'b',
          scope: 'project',
          types: ['dependency'],
          direction: 'forward',
          contracts: ['api'],
          policy: 'default',
          topics: [],
          obligations: [],
          from: 1,
          until: 500,
        });
        a.activateRelationship('on', r.id, r.revision);
        a.dependency('dep', {
          relationship: r.id,
          provider: 'a',
          consumer: 'b',
          object: 'api',
          version: '1.0.0',
          readiness: 'accepted',
          required: 'accepted',
          mode: 'hard',
          alternatives: [],
        });
        const next = a.proposeChange('next', { ...agreement, version: '1.1.0' }, 500);
        a.publishVersion('publish2', next.id, next.fingerprint);
        versions = ['1.1.0'];
      }
      expect(a.integrate('joint', { ...delivery, versions }, group.revision).accepted).toBe(false);
      expect(calls).toBe(why === 'validator' ? 1 : 0);
    } finally {
      host.close();
    }
  },
);
it('review evidence is rechecked at publication and a corrected validation can use the failed key', () => {
  let version = '1.0.0';
  const { host, a } = setup({
    check: () => [{ contract: 'api', version, validator: 'review', result: 'compatible', reasons: [] }],
  });
  try {
    const c = a.proposeChange('new', { ...agreement, checks: ['review'] }, 300);
    version = '1.1.0';
    expect(() => a.publishVersion('publish', c.id, c.fingerprint)).toThrow('VERSION');
    expect(a.getChanges()[0]?.state).toBe('proposed');
    version = '1.0.0';
    expect(a.publishVersion('publish', c.id, c.fingerprint).digest).toBe(c.candidate.digest);
  } finally {
    host.close();
  }
});

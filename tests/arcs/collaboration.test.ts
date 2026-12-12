import { createArcs, levels, templates, compatibility } from '@omnioperator/arcs-sdk';
import { assess } from '@omnioperator/contract-governance';
import { it, expect } from 'vitest';
import { disk, project } from '../owa/common.js';
const input = JSON.stringify({
  type: 'object',
  properties: { field: { type: 'string' } },
  required: ['field'],
  additionalProperties: false,
});
const empty = JSON.stringify({ type: 'object', properties: {}, additionalProperties: false });
const agreement = {
  id: 'api',
  version: '1.0.0',
  sources: ['public'],
  participants: ['a', 'b'],
  provider: ['support'],
  consumer: ['validate'],
  shared: [],
  events: ['changed'],
  lifecycle: ['start'],
  input,
  output: input,
  checks: ['compatibility'],
  migration: 'keep',
  declaration: 'a'.repeat(64),
};
const until = 4000000000000;
const policy = {
  evaluate: (...args: Parameters<typeof assess>) => assess(...args).result,
  verify: () => true,
};
type Api = ReturnType<ReturnType<typeof createArcs>['bind']>;
function init(a: Api) {
  for (const id of ['a', 'b', 'c'])
    a.registerSubject(id, { id, kind: 'workstream', projectId: 'project', owner: id });
  const change = a.proposeChange('initial', agreement, until);
  return a.publishVersion('publish', change.id, change.fingerprint);
}
function link(a: Api, source: string, target: string, contracts: string[] = []) {
  const r = a.proposeRelationship(source + target, {
    source,
    target,
    types: ['contract', 'dependency', 'synchronization'],
    topics: ['event'],
    contracts,
    obligations: ['check'],
    direction: 'forward',
    from: 1,
    until,
    scope: 'project',
    policy: 'default',
  });
  return a.activateRelationship(r.id, r.id, 1);
}
it('B/C F11 F12 three workstreams, negotiated removal across restarts, old digest retained', () => {
  const options = disk();
  let host = createArcs(options, policy);
  try {
    const a = host.bind('alice'),
      first = init(a),
      ab = link(a, 'a', 'b', ['api']);
    link(a, 'b', 'c');
    link(a, 'c', 'a');
    expect(a.queryGraph({ subject: 'a', direction: 'both', depth: 2, limit: 2, offset: 0 }).more).toBe(true);
    expect(a.queryGraph({ subject: 'a', direction: 'down', depth: 5, limit: 8, offset: 0 }).subjects).toEqual(
      ['a', 'b', 'c'],
    );
    const d = {
      relationship: ab.id,
      provider: 'a',
      consumer: 'b',
      object: 'api',
      version: first.version,
      required: 'mock-ready' as const,
      mode: 'stage' as const,
      alternatives: [],
    };
    a.dependency('mock', { ...d, readiness: 'mock-ready' });
    expect(a.getDependencies('b')[0]?.ready).toBe(true);
    expect(a.getDependencies('b', true)[0]?.ready).toBe(false);
    const group = a.createGroup('group', {
      id: 'team',
      members: ['a', 'b', 'c'],
      contracts: ['api'],
      order: ['a', 'b', 'c'],
      checks: ['review'],
      milestones: ['release'],
      revision: 1,
    });
    const integration = {
      group: 'team',
      inputs: ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64)],
      versions: ['1.0.0'],
      evidence: ['a', 'b', 'c'],
    };
    expect(a.integrate('early', integration, 1).accepted).toBe(false);
    a.dependency('real', { ...d, readiness: 'accepted' });
    expect(a.integrate('joint', integration, group.revision).accepted).toBe(true);
    const n = a.synchronize('notify', {
      relationship: ab.id,
      recipient: 'b',
      deadline: until,
      topic: 'event',
      reference: 'api',
    });
    expect(host.bind('b').ack('ack', n.id)).toBe('accepted');
    const candidate = { ...agreement, version: '2.0.0', output: empty, migration: 'upgrade' };
    const c = a.proposeChange('change', candidate, until);
    const rival = a.proposeChange('other', { ...candidate, version: '3.0.0' }, until);
    expect(c.result).toBe('breaking');
    expect(c.impact).toEqual(['a', 'b', 'c']);
    expect(() => a.publishVersion('new', c.id, c.fingerprint)).toThrow('CONSENT');
    for (const who of ['a', 'b', 'c']) {
      const vote = {
        subject: who,
        change: c.id,
        decision: 'agree' as const,
        fingerprint: c.fingerprint,
        reason: 'tested',
      };
      expect(() => host.bind('alice').submitOpinion('spoof', vote)).toThrow('DENIED');
      host.bind(who).submitOpinion('vote', vote);
      if (who === 'b') {
        host.checkpoint();
        host.close();
        host = createArcs(options, policy);
      }
    }
    const restored = host.bind('alice');
    expect(() => restored.publishVersion('new', c.id, c.fingerprint)).toThrow('APPROVAL');
    restored.approve('yes', c.id, c.fingerprint);
    const current = restored.publishVersion('new', c.id, c.fingerprint);
    expect(current.version).toBe('2.0.0');
    expect(restored.publishVersion('new', c.id, c.fingerprint)).toEqual(current);
    expect(() => restored.publishVersion('late', rival.id, rival.fingerprint)).toThrow('STALE');
    expect(restored.getContract('api', '1.0.0')).toEqual(first);
    const ob = { subject: 'a', relationship: ab.id, reference: 'review' };
    restored.obligation('pending', { ...ob, state: 'open' });
    expect(restored.closeRelationship('close', ab.id, ab.revision).state).toBe('closing');
    restored.obligation('finish', { ...ob, state: 'fulfilled' });
    expect(restored.closeRelationship('end', ab.id, ab.revision + 1).state).toBe('closed');
    expect(restored.getHistory(ab.id).length).toBe(5);
  } finally {
    host.close();
  }
});
it('directional structural compatibility, uncertain schemas, templates and safe renewal', () => {
  expect(levels).toHaveLength(6);
  expect(templates).toHaveLength(10);
  expect(
    compatibility({ ...agreement, version: '1.1.0', input: input.replace('["field"]', '[]') }, agreement)
      .result,
  ).toBe('compatible');
  expect(compatibility({ ...agreement, input: '{"anyOf":[{"type":"object"}]}' }).result).toBe('unknown');
  expect(() => compatibility({ ...agreement, version: '1.1.0', output: empty }, agreement)).toThrow(
    'MAJOR_REQUIRED',
  );
  expect(() => compatibility({ ...agreement, input: '{"type":"object","type":"integer"}' })).toThrow();
  const host = createArcs(project, policy);
  try {
    const a = host.bind('alice');
    init(a);
    const c = a.proposeChange('two', { ...agreement, version: '1.0.1', migration: 'updated note' }, until);
    link(a, 'b', 'c');
    expect(() => a.publishVersion('new', c.id, c.fingerprint)).toThrow('IMPACT_CHANGED');
    expect(() => host.bind('c').getContract('api')).toThrow('DENIED');
  } finally {
    host.close();
  }
});

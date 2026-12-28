import { expect, it } from 'vitest';
import { createArcs } from '@omnioperator/arcs-sdk';
import type { Dependency } from '@omnioperator/ar-contracts';
import { disk } from '../owa/common.js';

function setup() {
  const home = disk();
  const start = () => createArcs({ ...home, now: () => 100 });
  const host = start(),
    a = host.bind(home.owner);
  for (const id of ['a', 'b', 'c'])
    a.registerSubject(id, { id, owner: id, projectId: home.projectId, kind: 'workstream' });
  function link(key: string, source = 'a', target = 'b', both = false) {
    const r = a.proposeRelationship(key, {
      source,
      target,
      direction: both ? 'both' : 'forward',
      scope: 'project',
      types: ['dependency', 'synchronization'],
      policy: 'default',
      obligations: [],
      contracts: [],
      topics: ['api'],
      from: 1,
      until: 10000,
    });
    return a.activateRelationship(r.id, r.id, r.revision);
  }
  const dep = (r: ReturnType<typeof link>, patch: Partial<Dependency> = {}) =>
    a.dependency('dep' + r.id, {
      relationship: r.id,
      provider: r.source,
      consumer: r.target,
      object: 'api',
      version: '1.0.0',
      mode: 'hard',
      required: 'verified',
      readiness: 'proposed',
      alternatives: [],
      ...patch,
    });
  return { host, start, a, link, dep };
}
it.each([
  ['different version', { version: '2.0.0', readiness: 'accepted' }, false],
  ['weaker stage', { required: 'mock-ready', readiness: 'mock-ready' }, false],
  ['soft declaration', { mode: 'soft', readiness: 'proposed' }, false],
  ['verified actual provider', { mode: 'soft', readiness: 'verified' }, true],
] as const)('alternative %s must satisfy the original requirement', (_, patch, expected) => {
  const { host, a, link, dep } = setup();
  try {
    const ab = link('ab');
    dep(ab, { mode: 'alternative', alternatives: ['c'] });
    dep(link('cb', 'c'), patch);
    const entry = (final = false) => a.getDependencies('b', final).find((d) => d.relationship === ab.id);
    expect(entry()?.ready).toBe(expected);
    expect(entry(true)?.ready).toBe(false);
  } finally {
    host.close();
  }
});
it('a replacement dependency retires only the matching closed wait and keeps the history', () => {
  const { host, a, link, dep } = setup();
  try {
    const ab = link('ab');
    dep(ab);
    a.closeRelationship('close', ab.id, ab.revision);
    expect(a.getDependencies('b')[0]?.ready).toBe(false);
    const other = link('other');
    dep(other, { object: 'different', readiness: 'accepted' });
    expect(a.getDependencies('b').some((d) => !d.ready)).toBe(true);
    const replacement = link('replacement');
    dep(replacement, { readiness: 'accepted' });
    expect(a.getDependencies('b', true).every((d) => d.ready)).toBe(true);
    expect(a.getHistory(ab.id).at(-1)?.state).toBe('closed');
    expect(a.getDependencies('b').map((d) => d.relationship)).not.toContain(ab.id);
  } finally {
    host.close();
  }
});
it('an old closed wait cannot invent a deadlock, an actual pair of waits is still refused', () => {
  const { host, a, link, dep } = setup();
  try {
    const ab = link('ab');
    dep(ab);
    const ba = link('ba', 'b', 'a');
    expect(() => dep(ba)).toThrow('DEADLOCK');
    a.closeRelationship('close', ab.id, ab.revision);
    expect(dep(ba).relationship).toBe(ba.id);
    expect(() => dep(link('repeat'))).toThrow('DEADLOCK');
  } finally {
    host.close();
  }
});
it('an old synchronization cannot regain validity after suspension, resume and restart', () => {
  const { host, start, a, link } = setup();
  let current = host;
  try {
    const ab = link('ab');
    const input = {
      relationship: ab.id,
      recipient: 'b',
      deadline: 1000,
      topic: 'api',
      reference: 'contract',
    };
    const old = a.synchronize('old', input);
    const paused = a.suspendRelationship('pause', ab.id, ab.revision);
    a.resumeRelationship('resume', ab.id, paused.revision);
    const next = a.synchronize('new', input);
    host.checkpoint();
    host.close();
    current = start();
    expect(current.bind('b').ack('old', old.id)).toBe('revoked');
    expect(current.bind('b').ack('new', next.id)).toBe('accepted');
  } finally {
    current.close();
  }
});
it('only a bidirectional relationship allows the target owner to notify the source', () => {
  const { host, link } = setup();
  try {
    const input = { recipient: 'a', deadline: 1000, topic: 'api', reference: 'contract' };
    const forward = link('forward'),
      both = link('both', 'a', 'b', true);
    const send = (relationship: string) => host.bind('b').synchronize('post', { ...input, relationship });
    expect(() => send(forward.id)).toThrow('DENIED');
    expect(() => host.bind('c').synchronize('post', { ...input, relationship: both.id })).toThrow('DENIED');
    expect(host.bind('a').ack('receive', send(both.id).id)).toBe('accepted');
  } finally {
    host.close();
  }
});
it('resume checks the current wait graph and rolls back a newly created cycle', () => {
  const { host, a, link, dep } = setup();
  try {
    const ab = link('ab');
    dep(ab);
    const paused = a.suspendRelationship('pause', ab.id, ab.revision);
    const ba = link('ba', 'b', 'a');
    const item = dep(ba);
    expect(() => a.resumeRelationship('resume', ab.id, paused.revision)).toThrow('DEADLOCK');
    expect(a.getRelationship(ab.id)).toEqual(paused);
    a.dependency('ready', { ...item, readiness: 'verified' });
    expect(a.resumeRelationship('resume', ab.id, paused.revision).state).toBe('active');
  } finally {
    host.close();
  }
});

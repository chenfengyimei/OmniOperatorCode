import { expect, it } from 'vitest';
import { openProject } from '@omnioperator/owa-composition';
import { control } from '@omnioperator/owa-composition/control-v1';
import { options, until } from './system.js';
import { disk, spec, proposal } from './common.js';
it('B C F10 F11 durable publish, three long-lived participants and verified joint delivery', async () => {
  const home = disk();
  let now = 1000;
  const settings = () =>
    options({
      ...home,
      now: () => now,
      integration: ({ inputs, evidence }, g) =>
        inputs.length === g.order.length &&
        evidence.every((id) =>
          p.evidence().some((e) => e.id === id && e.state === 'verified' && inputs.includes(e.digest)),
        ),
    });
  let p: ReturnType<typeof openProject> = openProject(settings());
  try {
    const arcs = p.arcs('alice');
    expect(() => control(p.connect() as unknown as typeof p)).toThrow('DENIED');
    for (const id of ['a', 'b', 'c'])
      arcs.registerSubject(id, { id, owner: id, projectId: home.projectId, kind: 'workstream' });
    const shape = '{"type":"object","properties":{},"additionalProperties":false}';
    const agreement = {
      id: 'catalog',
      version: '1.0.0',
      participants: ['a', 'b', 'c'],
      sources: ['spec'],
      provider: ['typed'],
      consumer: ['validate'],
      shared: [],
      input: shape,
      output: shape,
      events: ['notify'],
      lifecycle: ['publish'],
      checks: ['compatibility'],
      migration: 'keep old',
      declaration: '0'.repeat(64),
    };
    const change = arcs.proposeChange('propose', agreement, 10000);
    const published = arcs.publishVersion('publish', change.id, change.fingerprint);
    for (const [src, dst] of [
      ['a', 'b'],
      ['b', 'c'],
    ] as const) {
      const r = arcs.proposeRelationship(src + dst, {
        source: src,
        target: dst,
        direction: 'both',
        scope: 'project',
        types: ['contract', 'dependency', 'review'],
        policy: 'review',
        obligations: ['verify'],
        contracts: ['catalog'],
        topics: [],
        from: 1,
        until: 20000,
      });
      arcs.activateRelationship(r.id, r.id, 1);
    }
    arcs.createGroup('group', {
      id: 'release',
      members: agreement.participants,
      order: agreement.participants,
      contracts: ['catalog'],
      revision: 1,
      milestones: ['one'],
      checks: ['all'],
    });
    await p.close();
    p = openProject(settings());
    await p.ready;
    const c = p.connect(),
      operator = control(p);
    expect(() => operator.pending('b', 'a')).toThrow('DENIED');
    for (const id of agreement.participants) {
      const item = operator.pending(id, id)[0];
      if (!item) throw Error();
      expect(operator.acknowledge(id, 'ack', item)).toBe(published.digest);
      expect(operator.acknowledge(id, 'ack', item)).toBe(published.digest);
      expect(operator.pending(id, id)).toEqual([]);
    }
    const g = c.createGoal('g', spec);
    p.commitPlan(
      'plan',
      g.id,
      1,
      0,
      agreement.participants.map((id) => ({ ...proposal(id), contracts: ['catalog'] })),
    );
    await until(() => c.getGoal(g.id).state === 'completed');
    const evidence = p.evidence(),
      a = p.arcs('alice');
    const delivered = a.integrate(
      'merge',
      {
        group: 'release',
        inputs: evidence.map((e) => e.digest),
        versions: ['1.0.0'],
        evidence: evidence.map((e) => e.id),
      },
      1,
    );
    expect(delivered.accepted).toBe(true);
    for (const t of c.listTasks()) {
      const info = operator.explain(t.id);
      expect(info.attempts[0]?.contract.contracts).toEqual([published.digest]);
      expect(info.decisions).toHaveLength(1);
    }
    expect(operator.health().reservedOrUnknown).toHaveLength(0);
    operator.remember(
      'decision',
      {
        id: 'v1',
        version: 1,
        kind: 'decision',
        summary: 'Publish the reviewed version.',
        until: 3000,
        tags: ['catalog'],
        artifacts: [evidence[0]?.artifact ?? ''],
        visibility: ['alice'],
      },
      0,
    );
    expect(operator.find('alice', 'catalog')).toHaveLength(1);
    expect(operator.find('bob', 'catalog')).toHaveLength(0);
    now = 4000;
    expect(operator.find('alice', 'catalog')).toHaveLength(0);
  } finally {
    await p.close();
  }
});

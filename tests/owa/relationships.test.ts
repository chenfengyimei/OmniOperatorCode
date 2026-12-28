import { expect, it } from 'vitest';
import { openProject } from '@omnioperator/owa-composition';
import { options, until } from './system.js';
import { disk, proposal, spec } from './common.js';
const shape = '{"type":"object","properties":{},"additionalProperties":false}';
const agreement = {
  id: 'api',
  version: '1.0.0',
  participants: ['a', 'b'],
  sources: ['spec'],
  provider: ['typed'],
  consumer: ['validate'],
  shared: [],
  input: shape,
  output: shape,
  events: ['notify'],
  lifecycle: ['publish'],
  checks: ['compatibility'],
  migration: 'keep',
  declaration: '0'.repeat(64),
};
function setup() {
  let now = 1000;
  const p = openProject(options({ ...disk(), autonomous: false, now: () => now }));
  const a = p.arcs('alice');
  for (const id of ['a', 'b'])
    a.registerSubject(id, { id, owner: id, projectId: 'project', kind: 'workstream' });
  const change = a.proposeChange('change', agreement, 10000);
  const released = a.publishVersion('publish', change.id, change.fingerprint);
  const link = (key: string, contracts: string[] = []) =>
    a.proposeRelationship(key, {
      source: 'a',
      target: 'b',
      direction: 'forward',
      scope: 'project',
      types: ['contract', 'dependency'],
      contracts,
      topics: [],
      obligations: [],
      policy: 'default',
      from: 1,
      until: 9000,
    });
  const activate = (key: string, contracts: string[] = []) => {
    const r = link(key, contracts);
    return a.activateRelationship(r.id, r.id, 1);
  };
  const run = async (contracts: string[] = []) => {
    const c = p.connect(),
      g = c.createGoal('g', spec);
    p.commitPlan('plan', g.id, 1, 0, [{ ...proposal('b'), contracts }]);
    await p.tick();
    return c;
  };
  return {
    p,
    a,
    link,
    activate,
    run,
    released,
    advance: () => {
      now = 2000;
    },
  };
}
it('OWA pins even non-contract dependency revisions, invalidating late results after suspend/resume', async () => {
  const { p, a, activate, run } = setup();
  try {
    const r = activate('dep');
    a.dependency('d', {
      relationship: r.id,
      provider: 'a',
      consumer: 'b',
      object: 'asset',
      version: '1.0.0',
      mode: 'hard',
      readiness: 'accepted',
      required: 'verified',
      alternatives: [],
    });
    const c = await run();
    const first = p.allocations()[0];
    if (!first) throw Error('missing allocation');
    await until(() => p.observe(first.id)?.state === 'completed');
    const paused = a.suspendRelationship('pause', r.id, r.revision);
    a.resumeRelationship('resume', r.id, paused.revision);
    await p.tick();
    expect(c.getReport(first.contract.goalId).acceptance).toEqual([]);
    expect(first.contract.relations).toEqual([r.id]);
    expect(p.allocations()).toHaveLength(1);
  } finally {
    await p.close();
  }
});
it.each(['closed', 'proposed'] as const)(
  'a %s edge does not veto a reviewed active replacement',
  async (state) => {
    const { p, a, activate, link, run } = setup();
    try {
      if (state === 'closed') {
        const prior = activate('old', ['api']);
        a.closeRelationship('close', prior.id, prior.revision);
      } else link('not-approved', ['api']);
      const active = activate('current', ['api']);
      await run(['api']);
      expect(p.allocations().map((x) => x.contract.relations)).toEqual([[active.id]]);
    } finally {
      await p.close();
    }
  },
);
it.each(['closed', 'suspended'] as const)(
  'a %s contract with no valid replacement still stops new dispatch',
  async (state) => {
    const { p, a, activate, run } = setup();
    try {
      const prior = activate('old', ['api']);
      if (state === 'closed') a.closeRelationship('close', prior.id, prior.revision);
      else a.suspendRelationship('pause', prior.id, prior.revision);
      const c = await run(['api']);
      expect(c.explainTask(c.listTasks()[0]?.id ?? '')).toContain('relationship');
      expect(p.allocations()).toEqual([]);
    } finally {
      await p.close();
    }
  },
);
it('an expired incompatible proposal cannot prevent work using the current published agreement', async () => {
  const { p, a, run, advance, released } = setup();
  try {
    const next = a.proposeChange('future', { ...agreement, version: '2.0.0', events: [] }, 1500);
    expect(next.result).toBe('breaking');
    advance();
    await run(['api']);
    expect(p.allocations().map((x) => x.contract.contracts)).toEqual([[released.digest]]);
    await until(() => p.observe(p.allocations()[0]?.id ?? '')?.state === 'completed');
    await p.tick();
    expect(p.connect().listTasks()[0]?.state).toBe('completed');
    expect(() => a.publishVersion('late', next.id, next.fingerprint)).toThrow('EXPIRED');
  } finally {
    await p.close();
  }
});
it('new work waits for the approved dependency version and resumes on its reviewed replacement', async () => {
  const { p, a, run, activate } = setup();
  try {
    const first = activate('old', ['api']);
    const dep = {
      relationship: first.id,
      provider: 'a',
      consumer: 'b',
      object: 'api',
      version: '1.0.0',
      mode: 'hard' as const,
      readiness: 'accepted' as const,
      required: 'verified' as const,
      alternatives: [],
    };
    a.dependency('old-dep', dep);
    const update = a.proposeChange('upgrade', { ...agreement, version: '1.1.0' }, 9000);
    const released = a.publishVersion('approve-upgrade', update.id, update.fingerprint);
    const c = await run(['api']);
    expect(p.allocations()).toEqual([]);
    expect(c.explainTask(c.listTasks()[0]?.id ?? '')).toContain('dependency');
    a.closeRelationship('close', first.id, first.revision);
    const second = activate('new', ['api']);
    a.dependency('new-dep', { ...dep, relationship: second.id, version: '1.1.0' });
    await p.tick();
    expect(p.allocations().map((row) => row.contract.contracts)).toEqual([[released.digest]]);
    expect(p.allocations()[0]?.contract.relations).toEqual([second.id]);
  } finally {
    await p.close();
  }
});

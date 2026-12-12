import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openStore } from '@omnioperator/project-store';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { createArcs } from '@omnioperator/arcs-sdk';
import { openProject } from '@omnioperator/owa-composition';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { cycle, order } from '@omnioperator/owa-core';
import { createRuntime } from '@omnioperator/rt-composition';
import { gateway } from '@omnioperator/rt-gateway';
import { defaults } from '@omnioperator/rt-budget';
import { fixture, scenario, workerAnswer, offline } from './owa-lab.mjs';

const rss = process.memoryUsage().rss;
const samples = {};
async function measure(name, fn) {
  const row = [];
  for (let n = 0; n < 9; n++) {
    const t = performance.now();
    await fn(n);
    row.push(performance.now() - t);
  }
  row.sort((a, b) => a - b);
  samples[name] = [4, 8, 8].map((i) => Number(row[i].toFixed(3)));
}
let tokens = 0;
await measure('project-loop-close', async () => {
  const result = await scenario();
  tokens += result.usage.tokens;
  assert.equal(result.pending, 0);
});
for (const size of [32, 128, 512]) {
  const edges = new Map(Array.from({ length: size }, (_, i) => ['t' + i, i ? ['t' + (i - 1)] : []]));
  await measure('dag-' + size, () => assert.equal(cycle(edges), undefined));
}
const goals = [
  { id: 'x', deadline: 2 },
  { id: 'y', deadline: 1 },
];
const queue = Array.from({ length: 64 }, (_, i) => ({
  id: 't' + i,
  goalId: i % 2 ? 'x' : 'y',
  priority: ['normal', 'high', 'low'][i % 3],
  createdAt: i,
}));
await measure('queue-64', () => assert.equal(order(queue, goals, 100, 'x').length, 64));
const projectId = 'lab',
  owner = 'user',
  until = Date.now() + 300000;
for (const size of [100, 1000]) {
  const db = createArcs({ projectId, owner });
  try {
    const api = db.bind(owner);
    for (let i = 0; i <= size; i++) {
      const id = 'n' + i;
      api.registerSubject(id, { id, kind: 'workstream', projectId, owner });
      if (i) {
        const r = api.proposeRelationship('p' + i, {
          source: 'n' + Math.floor((i - 1) / 4),
          target: id,
          types: ['contract'],
          direction: 'forward',
          from: 1,
          until,
          policy: 'project',
          scope: 'lab',
          topics: [],
          contracts: [],
          obligations: [],
        });
        api.activateRelationship('a' + i, r.id, 1);
      }
    }
    await measure('graph-' + size, () =>
      assert.equal(
        api.queryGraph({ subject: 'n0', direction: 'down', depth: 16, offset: 0, limit: 2048 }).subjects
          .length,
        size + 1,
      ),
    );
  } finally {
    db.close();
  }
}
const limits = {
  ...defaults,
  tools: 0,
  steps: 1,
  retries: 0,
  window: 4000,
  output: 512,
  tokens: 4000,
  costMicros: 4000,
};
const budget = { tokens: 32000, costMicros: 32000, steps: 8, tools: 0 };
const profiles = fixture.map(({ profile: id }) => ({
  id,
  role: 'general',
  model: 'local',
  workspace: 'ws' + id,
  capabilities: [],
  concurrency: 1,
  window: 4000,
  cost: 0,
  canPropose: false,
}));
await measure('worker-cancel-reassign', async () => {
  const runtime = createRuntime({ memory: true, maxWorkers: 1 });
  try {
    for (const id of ['original', 'replacement']) {
      const w = runtime.createWorker(
        {
          id,
          identity: { spaceId: projectId, principalId: id },
          bindings: [],
          config: {
            definition: { id: 'lab', revision: 1, tools: [], model: 'local', system: 'Synthetic lifecycle.' },
            limits,
            price: { revision: 1, input: 1, cached: 1, output: 1 },
          },
          gateway: gateway(offline(workerAnswer('b')), { binding: id, allow: () => true }),
        },
        'shared',
      );
      const request = w.assign({
        assignmentId: id,
        agentDefinitionId: 'lab',
        modelBinding: 'local',
        workspaceBinding: 'shared',
        objective: 'Return B',
        acceptanceCriteria: 'B',
        allowedCapabilities: [],
        inputReferences: [],
        outputContract: 'json',
        budget: limits,
        deadline: until,
      });
      if (id === 'original') {
        const rejection = assert.rejects(request);
        await w.cancel();
        await rejection;
      } else {
        await request;
        assert.equal((await w.inspect()).output, workerAnswer('b'));
      }
      await w.close();
    }
  } finally {
    await runtime.close();
  }
});
const directory = mkdtempSync(join(tmpdir(), 'owa-bench-'));
try {
  const config = { projectId, owner, directory };
  const initial = openStore(config);
  try {
    initial.command(owner, 'unknown', { key: 'original' }, (emit) => {
      initial.put('reserve', 'original', { held: true });
      emit('RecoveryRequired', 'original');
      return true;
    });
    initial.checkpoint();
  } finally {
    initial.close();
  }
  await measure('sqlite-reopen-twice', () => {
    for (let i = 0; i < 2; i++) {
      const db = openStore(config);
      try {
        assert.equal(db.need('reserve', 'original').held, true);
        assert.equal(db.tail(), 1);
        assert.equal(
          db.command(owner, 'unknown', { key: 'original' }, () => assert.fail('replayed')),
          true,
        );
      } finally {
        db.close();
      }
    }
  });
} finally {
  rmSync(directory, { recursive: true, force: true });
}
const comparisons = [];
for (const workload of ['simple', 'parallel', 'dependency', 'change'])
  for (const group of ['A', 'B', 'C', 'D']) {
    const plan = structuredClone(fixture.slice(0, workload === 'simple' ? 1 : 2));
    if (['dependency', 'change'].includes(workload)) plan[1].requires = ['a'];
    const result = {
      workload,
      group,
      calls: 0,
      tokens: 0,
      tools: 0,
      notifications: 0,
      rework: 0,
      invalid: 0,
      duplicate: 0,
      detected: null,
      completed: 0,
    };
    const accepted = new Set();
    function verify(name, text) {
      if (accepted.has(name)) {
        result.duplicate++;
        if (workload === 'change') result.rework++;
      }
      if (text !== workerAnswer(name)) {
        result.invalid++;
        return false;
      }
      accepted.add(name);
      return true;
    }
    function config(id, name) {
      const text = name === 'main' ? JSON.stringify(plan) : workerAnswer(name),
        source = offline(text);
      return {
        id,
        identity: { spaceId: projectId, principalId: name },
        config: {
          definition: { id: 'lab', revision: 1, tools: [], model: 'local', system: 'Synthetic benchmark.' },
          limits,
          price: { revision: 1, input: 1, cached: 1, output: 1 },
        },
        bindings: [],
        gateway: gateway(
          {
            model: 'local',
            async *stream(request) {
              result.calls++;
              result.tokens += 20;
              const unit = request.messages.at(-1)?.content?.match(/^Synthetic ([ab])$/)?.[1];
              yield* (unit ? offline(workerAnswer(unit)) : source).stream();
            },
          },
          { binding: id, allow: () => true },
        ),
      };
    }
    const t = performance.now();
    if (group === 'A' || group === 'B') {
      const rt = createRuntime({ memory: true });
      try {
        const agent = await rt.createAgent(config('main', 'main'));
        async function run(name) {
          if (group === 'A') {
            const session = agent.openSession(name);
            const r = await session.inspect(session.submit('Synthetic ' + name));
            verify(name, r.answer);
          } else {
            const w = rt.createWorker(config(name, name), 'ws' + name);
            await w.assign({
              assignmentId: name,
              agentDefinitionId: 'lab',
              modelBinding: 'local',
              workspaceBinding: 'ws' + name,
              objective: 'Return ' + name,
              acceptanceCriteria: 'exact',
              allowedCapabilities: [],
              inputReferences: [],
              outputContract: 'json',
              budget: limits,
              deadline: until,
            });
            verify(name, (await w.inspect()).output);
            await w.close();
          }
        }
        if (group === 'B') {
          const session = agent.openSession('plan');
          assert.deepEqual(JSON.parse((await session.inspect(session.submit('Plan'))).answer), plan);
        }
        if (group === 'B' && workload === 'parallel') await Promise.all(plan.map((p) => run(p.profile)));
        else for (const item of plan) await run(item.profile);
      } finally {
        await rt.close();
      }
    } else {
      const rt = runtimeAdapter({ memory: true }, config);
      const p = openProject({
        projectId,
        owner,
        runtime: rt,
        profiles,
        budget,
        perRun: { tokens: 4000, costMicros: 4000, steps: 1, tools: 0 },
        authorize: () => true,
        autonomous: false,
        validator: {
          id: 'sample',
          environment: 'lab',
          author: 'reviewer',
          version: '1.0.0',
          verify: ({ task, output }) => ({
            valid: verify(task.profile, JSON.stringify(output)),
            content: JSON.stringify(output),
            visibility: [],
            ttl: 60000,
          }),
        },
      });
      try {
        const c = p.connect(),
          api = p.arcs(owner);
        const schema = JSON.stringify({
          type: 'object',
          properties: { field: { type: 'string' } },
          required: ['field'],
          additionalProperties: false,
        });
        const agreement = {
          id: 'api',
          version: '1.0.0',
          participants: ['a', 'b'],
          sources: ['spec'],
          provider: ['send'],
          consumer: ['read'],
          shared: [],
          input: schema,
          output: schema,
          events: [],
          lifecycle: [],
          checks: ['compatibility'],
          migration: 'retain',
          declaration: 'a'.repeat(64),
        };
        let rel;
        if (group === 'D' && plan.length > 1) {
          for (const id of ['a', 'b']) api.registerSubject(id, { id, owner, projectId, kind: 'workstream' });
          const proposal = api.proposeChange('change', agreement, until);
          api.publishVersion('publish', proposal.id, proposal.fingerprint);
          const r = api.proposeRelationship('link', {
            source: 'a',
            target: 'b',
            types: ['contract', 'synchronization'],
            direction: 'forward',
            from: 1,
            until,
            policy: 'review',
            scope: 'lab',
            topics: ['change'],
            contracts: ['api'],
            obligations: ['verify'],
          });
          rel = api.activateRelationship('enable', r.id, 1);
          for (const row of plan) row.contracts = ['api'];
        }
        const g = c.createGoal('goal', {
          objective: workload,
          criteria: 'exact',
          deadline: until,
          budget,
          priority: 'normal',
        });
        await p.plan('plan', g.id);
        let changed = false;
        for (let i = 0; i < 20 && c.getGoal(g.id).state !== 'completed'; i++) {
          await p.tick();
          await delay(2);
          if (workload === 'change' && rel && !changed) {
            const change = api.proposeChange(
              'remove',
              {
                ...agreement,
                version: '2.0.0',
                output: JSON.stringify({ type: 'object', properties: {}, additionalProperties: false }),
              },
              until,
            );
            result.detected = change.result === 'breaking';
            assert.throws(() => api.publishVersion('break', change.id, change.fingerprint));
            const sync = api.synchronize('tell', {
              relationship: rel.id,
              recipient: 'b',
              topic: 'change',
              reference: change.id,
              deadline: until,
            });
            api.ack('ack', sync.id);
            result.notifications++;
            changed = true;
          }
        }
        assert.equal(c.getGoal(g.id).state, 'completed');
        assert.equal(c.inspect().pending.length, 0);
      } finally {
        await p.close();
      }
    }
    result.completed = accepted.size;
    assert.equal(result.completed, plan.length);
    comparisons.push({ ...result, ms: Number((performance.now() - t).toFixed(3)) });
  }
console.log(
  JSON.stringify(
    {
      platform: process.platform,
      node: process.version,
      iterations: 9,
      unit: 'ms',
      quantiles: ['P50', 'P95', 'P99'],
      samples,
      tokens,
      rssBefore: rss,
      rssAfter: process.memoryUsage().rss,
      comparisons,
    },
    null,
    2,
  ),
);

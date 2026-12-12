import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { openProject } from '@omnioperator/owa-composition';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { gateway } from '@omnioperator/rt-gateway';
import { defaults } from '@omnioperator/rt-budget';

export const fixture = ['a', 'b'].map((id) => ({
  local: id,
  profile: id,
  requires: [],
  objective: 'Return ' + id.toUpperCase(),
  criteria: 'exact uppercase letter',
}));
export function offline(text) {
  return {
    model: 'local',
    async *stream() {
      yield { kind: 'text', text };
      yield { kind: 'end', finish: 'stop' };
      yield { kind: 'usage', usage: { input: 12, output: 8, cached: 0, reasoning: 0 } };
      yield { kind: 'done' };
    },
  };
}
export const workerAnswer = (id) =>
  JSON.stringify({ summary: id.toUpperCase(), remaining: [], requests: [], risks: [], artifacts: [] });
export async function scenario(source, model = 'local', costMicros = 32000) {
  const projectId = randomUUID(),
    began = performance.now();
  const budget = { tokens: 32000, costMicros, steps: 8, tools: 0 },
    perRun = { tokens: 4000, costMicros: Math.floor(costMicros / 8), steps: 1, tools: 0 };
  const runtime = runtimeAdapter({ memory: true, maxWorkers: 3 }, (id, p) => {
    const system =
      p === 'main'
        ? 'Plan as instructed or summarize verified evidence. Return ONLY JSON, no markdown.'
        : 'Output exactly ' + workerAnswer(p) + ' as a JSON object. No markdown.';
    const definition = { id: 'lab', revision: 1, tools: [], model, system };
    const src = source
      ? source(projectId, id, p)
      : offline(p === 'main' ? JSON.stringify(fixture) : workerAnswer(p));
    return {
      id,
      identity: { spaceId: projectId, principalId: p },
      bindings: [],
      config: {
        definition,
        limits: { ...defaults, ...perRun, window: 4000, output: 2048, retries: 0 },
        price: { revision: 1, input: 1000000, cached: 1000000, output: 1000000 },
      },
      gateway: gateway(src, { binding: id, allow: (r) => r.model === model && !r.tools.length }),
    };
  });
  const profiles = fixture.map(({ profile: id }) => ({
    id,
    role: 'general',
    model,
    workspace: 'ws' + id,
    capabilities: [],
    concurrency: 1,
    window: 4000,
    cost: 0,
    canPropose: false,
  }));
  const p = openProject({
    projectId,
    owner: 'user',
    profiles,
    budget,
    perRun,
    runtime,
    authorize: (p) => !p.capabilities.length,
    validator: {
      id: 'letter',
      author: 'checker',
      environment: 'lab',
      version: '1.0.0',
      verify: ({ task, output }) => ({
        content: JSON.stringify(output),
        valid: output.summary === task.profile.toUpperCase(),
        visibility: [],
        ttl: 120000,
      }),
    },
  });
  try {
    const c = p.connect(),
      goal = c.createGoal('goal', {
        objective:
          'Plan exactly two independent tasks with profile a returning A and profile b returning B. The tasks JSON array should equal ' +
          JSON.stringify(fixture),
        criteria: 'Two uppercase letters',
        priority: 'normal',
        budget,
        deadline: Date.now() + 120000,
      });
    const plan = await p.plan('plan', goal.id);
    assert.deepEqual(plan.tasks.map((t) => t.profile).sort(), ['a', 'b']);
    const limit = Date.now() + (source ? 65000 : 3000);
    while (Date.now() < limit && c.getGoal(goal.id).state !== 'completed') {
      if (c.listTasks().some((t) => ['failed', 'waiting-review', 'replanning'].includes(t.state)))
        throw Error('WORKER');
      await delay(3);
    }
    assert.equal(c.getGoal(goal.id).state, 'completed');
    const summary = await p.summarize('final', goal.id);
    assert(summary && c.getReport(goal.id).acceptance.length === 2);
    assert.equal(c.inspect().pending.length, 0);
    return {
      ms: Math.round(performance.now() - began),
      assignments: p.allocations().length,
      usage: p.usage(),
      pending: c.inspect().pending.length,
    };
  } finally {
    await p.close();
  }
}

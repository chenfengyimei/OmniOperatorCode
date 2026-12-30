// Disposable OWA child. No tools, network, kernel grants or user workspace.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { openProject } from '@omnioperator/owa-composition';
import { gateway } from '@omnioperator/rt-gateway';
import { definition, limits, mock, owner, price } from '../runtime/fixtures.ts';

const { phase, settings, spec, proposal } = JSON.parse(readFileSync(0, 'utf8'));
assert(['before', 'after'].includes(phase));
// Only fixed stage names and elapsed time are captured in the parent's
// error message. No project paths, identifiers or model data.
const stage = (name) => writeSync(2, `handoff ${phase} ${name} ${Math.round(performance.now())}ms\n`);
stage('loaded');
const { directory } = settings;
let dispatches = 0;
const runtime = runtimeAdapter({ directory: join(directory, 'runtime') }, (id, profile) => ({
  id,
  identity: owner,
  bindings: [],
  config: { definition, limits, price },
  gateway: gateway(
    mock(async (_, signal) => {
      assert.equal(profile, 'a');
      dispatches++;
      if (!signal.aborted)
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
      return [];
    }),
    { binding: 'handoff', allow: () => true },
  ),
}));
function stop(packet) {
  stage('stopping');
  assert.equal(dispatches, 1);
  assert.equal(p.allocations().length, 1);
  const stopped = p.allocations()[0];
  assert.equal(stopped.id, task.assignment);
  assert.equal(stopped.state, packet ? 'cancelled' : 'running');
  writeFileSync(
    join(directory, 'cut.json'),
    JSON.stringify({ phase, task: task.id, assignment: task.assignment, intervention: request.id, packet }),
    { flag: 'wx', mode: 0o600, flush: true },
  );
  stage('flushed');
  process.kill(process.pid, 'SIGKILL');
}
const p = openProject({
  ...settings,
  autonomous: false,
  runtime,
  authorize: () => true,
  transfer: async (old, next) => {
    assert.equal(next, 'b');
    assert.equal(old.id, task.assignment);
    const result = p.observe(old.id);
    assert.equal(result.state, 'cancelled');
    assert.deepEqual(result.operations, []);
    if (phase === 'before') stop();
    return {
      assignmentId: old.id,
      generation: old.generation,
      revoked: true,
      stopped: true,
      workspaceFree: true,
      effectsSettled: true,
      replacementGranted: true,
    };
  },
  validator: {
    id: 'test',
    author: 'reviewer',
    version: '1.0.0',
    environment: 'test',
    verify() {
      throw Error('unexpected verification');
    },
  },
});
await p.ready;
stage('ready');
const c = p.connect();
const goal = c.createGoal('goal', spec);
p.commitPlan('plan', goal.id, 1, 0, [proposal]);
await p.tick();
const deadline = performance.now() + 3000;
while (!dispatches) {
  assert(performance.now() < deadline);
  await new Promise((resolve) => setTimeout(resolve, 5));
}
const [task] = c.listTasks();
stage('dispatched');
const request = c.requestIntervention('replace', task.id, task.revision, 'takeover', 'inspect');
for (const state of ['evaluating', 'approved', 'assigned', 'running'])
  p.intervention.change(state, request.id, state, 'b');
stage('takeover');
const packet = await p.intervention.takeover(request.id, 'b');
assert.equal(phase, 'after');
assert.equal(packet.previous, task.assignment);
stop(packet);

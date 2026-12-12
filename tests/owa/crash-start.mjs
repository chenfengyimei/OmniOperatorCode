import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gateway } from '@omnioperator/rt-gateway';
import { bindKernel, runtimeAdapter } from '@omnioperator/owa-adapters';
import { openProject } from '@omnioperator/owa-composition';

export async function begin({ config, tool, directory, owa }, client, grantId, request, identity) {
  const runtime = runtimeAdapter({ directory: join(directory, 'runtime') }, (id) => ({
    id,
    config,
    identity,
    bindings: [bindKernel({ ...tool, client, grantId, request })],
    gateway: gateway(
      {
        model: 'fixture',
        async *stream() {
          yield { kind: 'call', index: 0, id: 'call', name: 'write', arguments: '{}' };
          yield { kind: 'end', finish: 'tool_calls' };
          yield { kind: 'usage', usage: { input: 8, output: 4, cached: 0, reasoning: 0 } };
          yield { kind: 'done' };
        },
      },
      { binding: 'crash', allow: () => true },
    ),
  }));
  const p = openProject({
    ...owa,
    directory,
    runtime,
    authorize: () => true,
    validator: {
      id: 'reject',
      version: '1.0.0',
      author: 'checker',
      environment: 'crash',
      verify() {
        throw Error('incomplete');
      },
    },
  });
  const g = p
    .connect()
    .createGoal('new', {
      objective: 'synthetic',
      criteria: 'once',
      deadline: Date.now() + 60000,
      budget: owa.budget,
      priority: 'normal',
    });
  p.commitPlan('plan', g.id, 1, 0, [
    { local: 'a', profile: 'a', objective: 'write once', criteria: 'once', requires: [] },
  ]);
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const a = p.allocations()[0];
    const op = a && p.observe(a.id)?.operations[0];
    if (op?.operationId) {
      writeFileSync(
        join(directory, 'links.json'),
        JSON.stringify({ allocation: a.id, grantId, key: op.key, binding: request.args.binding }),
        { mode: 0o600, flush: true },
      );
      return op.operationId;
    }
    await delay(5);
  }
  throw Error('missing intent');
}

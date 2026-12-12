import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRuntime } from '@omnioperator/rt-composition';
import { gateway } from '@omnioperator/rt-gateway';
import { bindKernel } from '@omnioperator/rt-adapters';

// Test child only. The kernel fixture owns the crash cut after observing a durable physical write.
export async function begin({ config, tool, directory }, client, grantId, request, identity) {
  const runtime = createRuntime({ directory });
  const source = {
    model: 'fixture',
    async *stream() {
      yield { kind: 'call', index: 0, id: 'call', name: 'write', arguments: '{}' };
      yield { kind: 'end', finish: 'tool_calls' };
      yield { kind: 'done' };
    },
  };
  const agent = await runtime.createAgent({
    id: 'agent',
    identity,
    config,
    gateway: gateway(source, { binding: 'crash', allow: () => true }),
    bindings: [bindKernel({ ...tool, client, grantId, request })],
  });
  const s = agent.openSession('crash'),
    runId = s.submit('Synthetic one-shot effect');
  const status = await s.inspect(runId);
  const op = status.operations[0];
  if (!op?.operationId || status.state !== 'waiting-approval') throw Error('Missing approval');
  writeFileSync(
    join(directory, 'links.json'),
    JSON.stringify({ grantId, runId, key: op.key, binding: request.args.binding }),
    {
      mode: 0o600,
      flush: true,
    },
  );
  return op.operationId;
}

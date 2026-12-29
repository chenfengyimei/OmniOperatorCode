// Test child only. Interrupt after a durable effect, before its receipt reaches Runtime.
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRuntime } from '@omnioperator/rt-composition';
import { gateway } from '@omnioperator/rt-gateway';
import {
  assignment,
  owner,
  definition,
  limits,
  price,
  tool,
  calls,
  mock,
  answer,
  settled,
} from './fixtures.ts';

const [directory, deadline] = process.argv.slice(2);
const events = join(directory, 'trace');
const log = (event) => appendFileSync(events, event + '\n', { flush: true });
const runtime = createRuntime({ directory });
try {
  const worker = runtime.createWorker(
    {
      id: 'worker',
      identity: owner,
      config: { definition: { ...definition, tools: ['write'] }, limits, price },
      bindings: [
        {
          spec: { ...tool, name: 'write' },
          mode: 'exclusive',
          workspace: assignment.workspaceBinding,
          identity: 'test',
          port: {
            async submit(key) {
              log('submit ' + key);
              process.exit(73);
            },
            async inspect(key, id) {
              log('inspect ' + key);
              if (!readFileSync(events, 'utf8').includes('submit ' + key + '\n')) return { state: 'review' };
              const operation = settled(id);
              operation.result.effect = 'applied';
              return operation;
            },
          },
        },
      ],
      gateway: gateway(
        mock((req) => {
          const resumed = req.messages.at(-1)?.role === 'tool';
          log(resumed ? 'summary' : 'initial');
          return resumed ? answer('verified') : calls('write');
        }),
        { binding: 'mock', allow: () => true },
      ),
    },
    assignment.workspaceBinding,
  );
  await worker.assign({ ...assignment, deadline: Number(deadline), allowedCapabilities: ['write'] });
  const { state, runId, output } = await worker.inspect();
  console.log(JSON.stringify({ state, runId, output }));
  await worker.close();
} finally {
  await runtime.close();
}

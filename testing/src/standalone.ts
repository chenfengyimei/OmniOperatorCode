import { strict as assert } from 'node:assert';
import { createKernel } from '@omnioperator/composition';
import { TestBackend } from './backend.js';
import { fixtures, unwrap } from './fixtures.js';
import { testOptions, testClient, invokeGrant, nextTurn } from './kernel.js';

const backend = new TestBackend(),
  host = createKernel(testOptions(backend));
const health = unwrap(await host.start());
try {
  const control = unwrap(host.management());
  const client = await testClient(control);
  const grant = unwrap(await control.grant(unwrap(control.admin('grants', 'lab')), invokeGrant()));
  const op = unwrap(await client.submit(grant.id, fixtures().Request));
  await nextTurn();
  const view = unwrap(await client.get(op.id));
  assert.equal(view.receipt?.reason, 'succeeded');
  assert.equal(view.cleanup, 'clear');
  assert.equal(backend.calls.execute, 1);
  console.log(
    JSON.stringify({
      backend: 'mock',
      state: health.state,
      phase: view.phase,
      effect: view.receipt.effect,
      count: backend.counter.count,
    }),
  );
} finally {
  const report = unwrap(await host.close());
  assert.equal(report.complete, true);
  console.log(JSON.stringify(report));
}

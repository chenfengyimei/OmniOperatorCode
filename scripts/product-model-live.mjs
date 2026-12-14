// Explicit, synthetic only. No repository contents, no credentials in fixtures.
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { connect } from '@omnioperator/product-sdk';
import { startDaemon } from '@omnioperator/product-daemon';
import { go } from '@omnioperator/rt-providers';
import { account } from './product-account.mjs';
import { fault } from '@omnioperator/product-core';
if (process.env.CI || !process.env.OPENCODE_GO_API_KEY || !process.env.OMNI_PRODUCT_ACCOUNT) {
  console.error('UNTESTED · OpenCode Go credential or private phase account absent, or CI');
  process.exitCode = 3;
} else {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'omni-live-')));
  let ledger,
    daemon,
    client,
    usage,
    stage = 'open';
  try {
    ledger = account(process.env.OMNI_PRODUCT_ACCOUNT, go.model);
    const root = join(tmp, 'state'),
      path = join(tmp, 'sample');
    mkdirSync(path);
    daemon = await startDaemon(root);
    client = await connect({ root, start: false });
    const p = await client.projects.open({ path });
    const project = p.id;
    await p.trust(true);
    await client.call('model.set', {
      project,
      revision: 0,
      provider: 'go',
      model: go.model,
      endpoint: go.base,
      tokens: 32768,
      cost: 32768,
      rate: 1000000,
      key: 'go',
    });
    const c = await p.conversations.create({ title: 'Synthetic acceptance' });
    const text =
      'Give a two-step plan for checking that add(2, 3) returns 5. Exactly two numbered lines in plain English. Do not run tools.';
    const r = await c.submit({ mode: 'plan', text, requestKey: 'plan' });
    stage = 'approval';
    assert.equal((await r.result()).state, 'approval');
    const [a] = await p.approvals();
    assert.equal(a.scope.prompt, 'Return an actionable plan only.\n' + text);
    assert.equal(a.scope.endpoint, go.base);
    const held = ledger.reserve({ requests: 1, tokens: 16384, cost: 16384 });
    await p.decide(r.id, a.revision, 'approve');
    stage = 'response';
    const result = await r.result(AbortSignal.timeout(50000));
    const { requests, tokens, cost, unknown, reserved } = await client.call('usage.get', { project });
    usage = { requests, tokens, cost, unknown, reserved };
    ledger.settle(held, usage);
    assert.equal(result.state, 'completed');
    stage = 'validation';
    assert(result.answer?.includes('5') && result.answer.length > 10);
    assert.equal(requests, 1);
    assert.equal(unknown + reserved, 0);
    assert(tokens > 0 && tokens <= 32768 && cost <= 32768);
    stage = 'verified';
  } catch (e) {
    process.exitCode = 1;
    console.error(fault(e));
  } finally {
    console.log(
      JSON.stringify({
        model: go.model,
        scenario: 'main-planning-only',
        stage,
        usage,
        phase: ledger?.totals(),
      }),
    );
    ledger?.close();
    client?.close();
    await daemon?.close();
    rmSync(tmp, { recursive: true, force: true, maxRetries: 4 });
  }
}

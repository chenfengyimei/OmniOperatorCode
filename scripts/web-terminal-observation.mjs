import assert from 'node:assert/strict';

// Test only. Drop a WB19 summary after reading the real host response.
// Never suppress an execution receipt or replay a signed command.
export async function terminalReads(page, turn, run, original) {
  const path = '**/workbench/v1';
  const refresh = turn.getByRole('button', { name: '重新核对记录', exact: true });
  const proof = turn.getByText(/已核对服务停止证明/);
  const failed = turn.getByText('无法核对轨迹', { exact: true });
  const expired = turn.getByText(/观察租约已过期/);
  const requests = new Set(),
    outcomes = [];
  let writes = 0;
  const faults = ['lost', 'wrong-run', 'expired-clock', 'current'];
  async function intercept(route) {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    const message = req.postDataJSON();
    if ('key' in message.body) writes++;
    if (message.body.action !== 'toolTrace') return route.fallback();
    assert.deepEqual(message.body, { action: 'toolTrace', run });
    assert(!requests.has(message.request));
    requests.add(message.request);
    const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 8000 });
    try {
      const reply = await response.json();
      assert(reply.ok && reply.request === message.request);
      assert.deepEqual(reply.result, original);
      const fault = faults[outcomes.length];
      assert(fault);
      outcomes.push(fault);
      if (fault === 'lost') return await route.abort('connectionreset');
      if (fault === 'wrong-run') reply.result.run = crypto.randomUUID();
      if (fault === 'expired-clock') reply.result.terminal.expires = Date.now() + 350;
      await route.fulfill({ json: reply });
    } finally {
      await response.dispose();
    }
  }
  await page.route(path, intercept);
  try {
    for (const [i, fault] of faults.entries()) {
      await refresh.press('Enter');
      if (i < 2) {
        await failed.waitFor();
        assert.equal(await proof.count(), 0);
        assert.equal(await turn.locator('.tool-observation li').count(), 0);
      } else {
        await proof.waitFor();
        if (fault === 'expired-clock') await expired.waitFor();
        else await expired.waitFor({ state: 'detached' });
        assert.equal(
          await turn.locator('.tool-observation li[data-paired=true]').count(),
          original.operations.length,
        );
      }
      await turn.locator('.tool-observation button:not([aria-disabled=true])').waitFor();
      assert.equal(requests.size, i + 1);
      assert.equal(outcomes[i], fault);
      assert.equal(
        await turn
          .locator(
            '.tool-observation input, .tool-observation textarea, .tool-observation a[href], .tool-observation iframe',
          )
          .count(),
        0,
      );
    }
    assert.equal(writes, 0);
    return { outcomes, writes, reads: requests.size };
  } finally {
    await page.unroute(path, intercept);
  }
}

// Only called for the disposable, committed extension project after the
// gateway and the original product daemon have closed.
export async function terminalReopens({ root, project, trust, pkg, run, mark }) {
  const { join } = await import('node:path');
  const { randomUUID } = await import('node:crypto');
  const { openJournal, digest } = await pkg('product-store');
  const { startDaemon } = await pkg('product-daemon');
  const { operate } = await pkg('product-sdk', 'operator-v1');
  const { workbench } = await pkg('product-sdk', 'workbench-v1');
  const edit = (fn) => {
    const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
    try {
      const value = db.atomic(() => fn(db));
      db.checkpoint();
      return value;
    } finally {
      db.close();
    }
  };
  const stable = () =>
    edit((db) =>
      digest(
        ['operation', 'ticket', 'web-intent', 'charge', 'https-mcp', 'run', 'delivery'].map((k) =>
          db.list(k),
        ),
      ),
    );
  const original = stable();
  const reports = [];
  const generations = new Set();
  const observe = async (name, expectation) => {
    mark('terminal-' + name);
    const daemon = await startDaemon(root);
    try {
      const ask = (body, generation) => workbench({ project, trust, generation, body }, root);
      const { generation } = await ask({ action: 'open' }, 0);
      assert(!generations.has(generation));
      generations.add(generation);
      const command = { action: 'terminal', run };
      const views = [
        () => ask({ action: 'toolTrace', run }, generation),
        () => ask(command, generation),
        () => operate(project, command, root),
      ];
      if (expectation === 'denied') {
        for (const read of views) await assert.rejects(read(), /DENIED/);
      } else {
        const good = expectation === 'verified';
        const trace = await views[0]();
        assert.equal(trace.run, run);
        assert.equal(trace.operations.length, 8);
        assert(trace.operations.every((o) => o.result === good && o.stop === good));
        assert.equal(trace.terminal.verified, good);
        assert.equal(trace.terminal.service, good ? 'stopped' : 'review');
        const wb = await views[1]();
        assert.deepEqual(wb, await views[2]());
        assert.equal(wb.lease.operation, run);
        assert.equal(wb.lease.project, project);
        assert.equal(wb.lease.generation, trace.terminal.generation);
        assert.equal(wb.service.state, trace.terminal.service);
        assert.equal(wb.verified, trace.terminal.verified);
        assert.equal(wb.output, 'digest-only');
        assert.equal(wb.state, 'completed');
      }
      reports.push({ name, expectation, views: views.length });
    } finally {
      await daemon.close();
    }
    assert.equal(stable(), original);
  };
  await observe('original', 'verified');
  const lease = edit((db) => db.need('terminal', run));
  const cuts = [
    [
      'empty',
      'execution-evidence',
      (value) => {
        value.proofs = [];
      },
    ],
    [
      'result',
      'execution-evidence',
      (value) => {
        delete value.proofs[0].result;
      },
    ],
    [
      'stop',
      'execution-evidence',
      (value) => {
        delete value.proofs[0].stop;
      },
    ],
    [
      'duplicate',
      'execution-evidence',
      (value) => {
        value.proofs[1].operation = value.proofs[0].operation;
      },
    ],
    [
      'other',
      'execution-evidence',
      (value) => {
        value.proofs[0].operation = randomUUID();
      },
    ],
    [
      'lease-op',
      'terminal',
      (value) => {
        value.operation = randomUUID();
      },
    ],
    [
      'lease-project',
      'terminal',
      (value) => {
        value.project = randomUUID();
      },
    ],
  ];
  for (const [name, kind, corrupt] of cuts) {
    const before = edit((db) => {
      const prior = db.need(kind, run);
      const modified = structuredClone(prior);
      corrupt(modified);
      assert.notEqual(digest(prior), digest(modified));
      db.put(kind, run, modified);
      return prior;
    });
    try {
      await observe(name, kind === 'terminal' ? 'denied' : 'review');
    } finally {
      edit((db) => db.put(kind, run, before));
    }
  }
  for (const n of [1, 2]) await observe('restored-' + n, 'verified');
  assert.deepEqual(
    edit((db) => db.need('terminal', run)),
    lease,
  );
  return { reports, generations: generations.size, unchanged: true };
}

// This query reaches an isolated loopback peer which deliberately never
// answers tools/call. The browser may cancel a run, never settle that call.
export async function cancelQuery({ page, service, confirm, responseFor }) {
  const { setTimeout: delay } = await import('node:timers/promises');
  const turn = page.locator('.turn').last();
  await turn.locator('.status[data-state=running]').waitFor({ timeout: 60000 });
  const run = await turn.getAttribute('data-turn');
  assert(run);
  await Promise.race([
    service.waiting,
    delay(60000, undefined, { ref: false }).then(() => {
      throw Error('query not seen');
    }),
  ]);
  const seen = [...service.seen];
  assert.deepEqual(seen, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
  const response = await responseFor('control', () => confirm('取消运行'));
  const { body } = response.request().postDataJSON();
  assert.equal(body.run, run);
  assert.equal(body.command, 'cancel');
  const reply = await response.json();
  assert(reply.ok && reply.result.id === run && reply.result.state === 'review');
  assert(await Promise.race([service.disconnected, delay(3000, false, { ref: false })]));
  await turn.locator('.status[data-state=review]').waitFor();
  const trace = await responseFor('toolTrace', () =>
    turn.getByRole('button', { name: '终端观察', exact: true }).click(),
  );
  const view = (await trace.json()).result;
  assert(view.run === run && !view.terminal.verified && view.terminal.service === 'review');
  await turn.getByText(/服务停止待核查/).waitFor();
  assert.equal(await turn.getByRole('button', { name: '取消运行' }).count(), 0);
  assert.equal(await turn.getByRole('button', { name: '审查差异与证据' }).count(), 0);
  return { run, control: body.key, seen };
}

export async function inspectCancellation({
  service,
  subject,
  project,
  root,
  pkg,
  trust,
  restart,
  git,
  parent,
  modelCount,
}) {
  const { workbench } = await pkg('product-sdk', 'workbench-v1');
  const { run, control, seen } = subject;
  const stable = [];
  let original;
  for (let cycle = 0; cycle < 2; cycle++) {
    const { client, p } = await restart();
    const ask = (body, generation) => workbench({ project, trust, generation, body }, root);
    const { generation } = await ask({ action: 'open' }, 0);
    const read = (body) => ask(body, generation);
    const { intent } = await read({ action: 'lookup', intent: control });
    assert(
      intent.key === control &&
        intent.state === 'accepted' &&
        intent.action === 'control' &&
        intent.reference === run,
    );
    const recent = await read({ action: 'recent', after: 0 });
    assert.equal(recent.next, null);
    assert.equal(recent.items.filter((i) => i.action === 'control').length, 1);
    const { unresolved } = await read({ action: 'diagnostics' });
    assert.equal(unresolved.length, 1);
    assert.equal(unresolved[0].id, run);
    const org = await read({ action: 'organization', after: 0 });
    const item = org.cases.alerts.find((row) => row.run === run);
    assert(item?.unresolved && item.state === 'review' && item.https?.state === 'pending');
    assert.deepEqual(item.actions, ['inspect-only']);
    assert.equal(item.decisions.length, 0);
    const wb = await read({ action: 'terminal', run });
    assert(!wb.verified && wb.service.state === 'review');
    const { usage } = await read({ action: 'usage' });
    assert.equal(usage.requests, modelCount());
    const info = await p.inspect();
    assert.equal(info.reviews.length, 0);
    assert.equal(git('rev-parse', 'HEAD'), parent);
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(git('remote'), '');
    assert.deepEqual(service.seen, seen);
    const summary = {
      intent,
      recent: recent.items,
      unresolved,
      usage,
      item,
      ops: info.operations,
      wb,
      runs: await client.call('runs.list', { project }),
    };
    if (!original) original = summary;
    else assert.deepEqual(summary, original);
    stable.push(generation);
  }
  assert.notEqual(stable[0], stable[1]);
  return {
    loopback: true,
    toolsCalls: 1,
    peerClosed: true,
    controls: 1,
    originalLookups: stable.length,
    reopens: stable.length,
    unchanged: true,
    run: 'review',
    https: 'pending',
    actions: ['inspect-only'],
    projectsWritten: 0,
    reviewCount: 0,
    service: 'review',
    operations: original.ops.length,
    usage: { ...original.usage, project: undefined },
  };
}

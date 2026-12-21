// For native desktop browsers without Playwright support. The person operating
// the page makes every decision. No approval, retry or commit is injected here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

// The automatic run uses the same read-only proof checks as the native driver.
export async function checkDelivery(
  { pkg, client, project, path, p, root, git, original, file, parent },
  finish,
) {
  const { workbench } = await pkg('product-sdk', 'workbench-v1');
  const trust = (await client.projects.open({ path })).info.revision;
  const { generation } = await workbench({ project, trust, generation: 0, body: { action: 'open' } }, root);
  const read = (body) => workbench({ project, trust, generation, body }, root);
  const runs = await client.call('runs.list', { project });
  const info = await p.inspect();
  const tickets = (await read({ action: 'recent', after: 0 })).tickets.reverse();
  const { requests, tokens, unknown, reserved } = await client.call('usage.get', { project });
  const record = {
    platform: process.platform,
    arch: process.arch,
    live: false,
    states: runs.map((r) => [r.mode, r.state]),
    tickets: tickets.map((t) => [t.kind, t.state]),
    requests,
    tokens,
    unknown,
    reserved,
  };
  if (!finish) return record;
  const [check, review] = info.reviews;
  assert(runs.some((r) => ['ask', 'plan'].includes(r.mode) && r.state === 'completed'));
  assert.equal(runs.filter((r) => r.mode === 'build' && r.state === 'completed').length, 2);
  assert(review?.changes.length === 2 && review.decision.evidence.length >= 6);
  assert.deepEqual(
    review.tests.map((t) => t.status),
    ['failed', 'passed'],
  );
  assert.equal(check.decision.base, review.decision.candidate);
  assert.equal(check.decision.candidate, review.decision.candidate);
  assert.equal(check.changes.length, 0);
  assert.deepEqual(
    check.tests.map((t) => t.status),
    ['passed'],
  );
  const current = await read({ action: 'review', run: review.decision.id });
  assert.equal(current.proof?.state, 'passed');
  assert.equal(current.proof.job, check.decision.id);
  assert(info.bridges.every((b) => b.verified) && !unknown && !reserved);
  assert.deepEqual(record.tickets, [
    ['apply', 'applied'],
    ['undo', 'restored'],
    ['apply', 'applied'],
    ['commit', 'committed'],
  ]);
  assert(tickets.every((t) => t.run === review.decision.id && t.candidate === review.decision.candidate));
  assert.notEqual(readFileSync(join(path, file), 'utf8'), original);
  assert.equal(git('rev-parse', 'HEAD^'), parent);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('log', '-1', '--format=%an:%cn'), '尘风:尘风');
  return {
    ...record,
    verified: true,
    commit: git('rev-parse', 'HEAD'),
    proof: check.tests.length,
    receipts: review.decision.evidence.length,
  };
}

export async function journey(options) {
  const { pkg, kit, path, root, parent, live } = options;
  assert(!live && !process.env.CI && parent && process.env.OMNI_GIT_PROFILE);
  const { startWeb } = await pkg('web-gateway');
  const assets = join(kit, 'lib/node_modules/@omnioperator/omnicode/dist/web');
  const trial = options.amount && (await import('./web-manual-amount.mjs')).manualAmount(options);
  let pending = false;
  let input, timer, web;
  async function open() {
    pending = false;
    web = await startWeb({
      root,
      assets,
      notice: () => {
        pending = true;
        console.log('收到本机页面配对申请。请核对当前测试页面。');
      },
    });
    await web.register(path);
    console.log(web.origin);
    console.log('在测试浏览器打开本机地址，在此输入页面配对码。仅使用合成项目和本地模型。');
  }
  try {
    await open();
    input = createInterface({ input: process.stdin, terminal: false });
    timer = setTimeout(() => input.close(), 1200000);
    if (trial) console.log(trial.hint());
    else
      console.log(
        '依次在 Chat 讨论方案、新建会话、用 Super 开发、审批、复验、写回、撤销、再写回、提交。可输入 status，finish 核查并退出，exit 放弃。',
      );
    for await (const command of input) {
      if (command === 'exit') break;
      if (/^\d{6}$/.test(command)) {
        try {
          assert(pending);
          web.allow(command, 'work', trial ? [options.project] : undefined);
          pending = false;
          console.log('paired');
        } catch {
          console.log('pairing failed');
        }
        continue;
      }
      if (trial && command !== 'status') {
        if (command === trial.next()) {
          // The page must be closed before checking the last effect and
          // restarting the daemon. No business command is issued here.
          if (command === 'reopen' || command === 'finish') {
            await web.close();
            web = undefined;
          }
          const result = await trial.check();
          if (command === 'finish') return result;
          if (command === 'reopen') await open();
        }
        console.log(trial.hint());
        continue;
      }
      if (!['status', 'finish'].includes(command)) continue;
      const result = await checkDelivery(options, command === 'finish');
      console.log(JSON.stringify(result));
      if (command === 'finish') return;
    }
    throw Error('Manual workflow incomplete');
  } finally {
    clearTimeout(timer);
    input?.close();
    await web?.close();
  }
}

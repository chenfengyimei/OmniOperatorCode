import assert from 'node:assert/strict';

const request = '请委托 Worker 新建 GitHub 信息源和企业微信自定义接收渠道，只订阅前者。';
const answer = 'Worker 已创建两个信息源，GitHub 已订阅。两个来源仍需设置签名密钥。';
const github = { name: '团队仓库', adapter: 'github', instruction: '接收 Issue 和 PR' };
const chat = { name: '客服转接', adapter: 'custom', instruction: '接收企业微信转接消息' };

export function delegatedResponse(payload, steps, tool) {
  if (payload.messages[0].content.includes('source configuration Worker')) {
    assert.equal(payload.tools, undefined);
    assert.equal(payload.messages.length, 2);
    const { objective: data, inputs } = JSON.parse(payload.messages.at(-1).content);
    assert.deepEqual(inputs, []);
    const repo = data.includes(github.instruction);
    assert.equal(
      data,
      (repo ? '团队仓库 · github\n' : '客服转接 · custom\n') + (repo ? github : chat).instruction,
    );
    return {
      content: JSON.stringify(
        repo
          ? { description: '跟踪仓库讨论与拉取请求', provider: 'team-pr' }
          : { description: '客服群机器人转接', kind: 'wecom.message', provider: 'support-chat' },
      ),
    };
  }
  if (!payload.messages.some((m) => m.role === 'user' && m.content.includes(request))) return;
  assert(payload.tools.some((t) => t.function.name === 'delegate_external_source'));
  if (!steps.length) {
    const calls = [github, github, chat].map((args, i) => ({
      ...tool('delegate_external_source', args, i).tool_calls[0],
      index: i,
    }));
    return { tool_calls: calls };
  }
  const [first, replay, second, subscribed, list] = steps;
  assert.equal(first.secretConfigured, false);
  assert.equal(first.requiresActivation, false);
  assert(first.id && first.workerSession && first.workerRun);
  assert.equal(first.id, first.source);
  assert.deepEqual(first, replay);
  assert.equal(first.workerSession, second.workerSession);
  assert.notEqual(first.workerRun, second.workerRun);
  assert.notEqual(first.source, second.source);
  if (steps.length === 3)
    return tool('manage_external_source', { operation: 'subscribe', source: first.source }, 3);
  if (steps.length === 4) return tool('list_external_sources', { source: first.source }, 4);
  assert.equal(steps.length, 5);
  assert.equal(list.records[0].subscriptions[0].session, list.session);
  assert.equal(list.records[0].subscriptions[0].revision, subscribed.revision);
  return { content: answer };
}

export async function exerciseDelegation(page, call, button, capture) {
  await page.setViewportSize({ width: 1280, height: 830 });
  await button('新建会话', page.locator('.rail')).first().click();
  const before = await call({ action: 'modelScope' });
  await page.locator('main .composer textarea').fill(request);
  await page.locator('main .composer .send').click();
  const turn = page.locator('main .chat [data-turn]').filter({ hasText: answer });
  await turn.locator('.response-actions').waitFor();
  const { usage } = await call({ action: 'modelScope' });
  assert.equal(usage.requests - before.usage.requests, 6);
  assert.equal(usage.tokens - before.usage.tokens, 480);
  assert.equal(usage.reserved, 0);
  assert.equal(usage.unknown, 0);
  const registry = await call({ action: 'externalSources' });
  const repo = registry.sources.find((s) => s.name === github.name);
  const relay = registry.sources.find((s) => s.name === chat.name);
  assert.equal(repo.category, 'community');
  assert.equal(repo.adapter, 'github');
  assert.equal(relay.category, 'chat');
  assert.equal(relay.kind, 'wecom.message');
  assert.equal(registry.subscriptions.filter((s) => s.source === repo.id).length, 1);
  assert.equal(registry.subscriptions.filter((s) => s.source === relay.id).length, 0);
  const open = button('查看 Worker 会话', turn);
  await open.waitFor();
  await turn.locator('.tool-disclosure').click();
  assert.equal(await turn.getByText(/委托 Worker 配置信息源/).count(), 2);
  assert.equal(await turn.getByText('收到 Worker 的创建回执', { exact: true }).count(), 2);
  await capture('events-delegated');
  await page.reload();
  await open.click();
  const worker = page.locator('main .chat');
  await worker.getByText(repo.id, { exact: true }).waitFor();
  await worker.getByText(relay.id, { exact: true }).waitFor();
  assert.equal(await worker.locator('[data-turn]').count(), 2);
  assert.equal(await worker.getByText(answer, { exact: true }).count(), 0);
  await capture('events-source-worker');
}

// A non-local connection exercises the real PD12 approval surface. Never
// approve or contact it. A malformed suffix used to leave this card pending.
export async function exerciseApproval(page, call, button, capture) {
  const before = await call({ action: 'modelScope' });
  await call({
    action: 'modelConfigure',
    provider: 'go',
    storage: 'temporary',
    credential: 'test-only-' + crypto.randomUUID(),
    key: crypto.randomUUID(),
    model: 'deepseek-v4.1-flash',
    name: 'Approval only',
    revision: before.model.revision,
  });
  await page.reload();
  await button('新建会话', page.locator('.rail')).first().click();
  await page.locator('main .model-picker-trigger').filter({ hasText: 'deepseek-v4.1-flash' }).waitFor();
  await page.locator('main .composer textarea').fill('请委托 Worker 创建活动提醒信息源');
  await page.locator('main .composer .send').click();
  const approval = page.locator('.turn-approval');
  await approval.getByText(/每次委托 Worker/).waitFor();
  await button('仅批准本次', approval).waitFor();
  await capture('events-delegation-approval');
  await button('拒绝', approval).click();
  await approval.waitFor({ state: 'hidden' });
  assert.equal((await call({ action: 'modelScope' })).usage.requests, before.usage.requests);
}

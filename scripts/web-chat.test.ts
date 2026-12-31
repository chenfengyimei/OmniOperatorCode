import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WebCommand } from '@omnioperator/wb-contracts';
import {
  actionGroup,
  choiceIntro,
  groupOf,
  nextStep,
  planChoices,
  planDraft,
  questionFor,
  readDecisions,
  readTasks,
  requestHeading,
  resultStatus,
  taskName,
  workStatus,
} from '../interfaces/workbench-ui/src/board/progress.ts';
import { buildPreflightIssue, buildPreflightText } from '../interfaces/workbench-ui/src/build-preflight.ts';
import { budgetRows, tokenMetrics, usd } from '../interfaces/workbench-ui/src/budget-format.ts';
import { changeSummary, indexChanges } from '../interfaces/workbench-ui/src/change-index.ts';
import { changedText, layout, parseChange, visible } from '../interfaces/workbench-ui/src/change-lines.ts';
import type { Request, Run, Thread } from '../interfaces/workbench-ui/src/channel.ts';
import {
  type Approval,
  canApproveSubmission,
  canAutomaticallyDeliver,
  type Grant,
  readTurnApproval,
  rememberSubmission,
} from '../interfaces/workbench-ui/src/chat-approval.ts';
import { displayTurns } from '../interfaces/workbench-ui/src/conversation-feed.ts';
import { bindWrite, type RecentIntent } from '../interfaces/workbench-ui/src/intent.ts';
import { activeMode, engineeringMode, modes, textModes } from '@omnioperator/workbench-client';
import {
  parseCustomWindow,
  parseWindow,
  presetLabel,
  promptSize,
  windowChoice,
  windowIndex,
  windowLabel,
  windowPresets,
} from '@omnioperator/workbench-client';
import {
  assignmentText,
  conversationName,
  discussion,
  eventRequest,
  requestText,
} from '../interfaces/workbench-ui/src/request-text.ts';
import { pairOperations } from '@omnioperator/workbench-client';
import {
  continuation,
  interrupted,
  readPoint,
  reasonText,
  recoverableTurn,
  referenceStart,
} from '../interfaces/workbench-ui/src/turn-recovery.ts';

test('budget views preserve microdollars and separate settled, reserved and unconfirmed tokens', () => {
  const usage = { requests: 5, tokens: 1_050_000, reserved: 3, unknown: 17, cost: 1_050_001 };
  for (const en of [false, true]) {
    assert.equal(usd(0, en), '$0');
    assert.equal(usd(1, en), '$0.000001');
    assert.equal(usd(100_000, en), '$0.1');
    assert.equal(usd(1_000_000, en), '$1');
    assert.equal(usd(1_050_000, en), '$1.05');
    assert.equal(usd(Number.MAX_SAFE_INTEGER, en), '$9,007,199,254.740991');
    const [tokens, cost] = budgetRows(usage, { tokens: 0, cost: 1_050_002 }, en);
    assert.equal(tokens.limit, 0);
    assert.equal(tokens.display(tokens.used), '1,050,020');
    assert.equal(cost.display(cost.limit - cost.used), '$0.000001');
    assert.deepEqual(
      tokenMetrics(usage, en).map(([, value]) => value),
      ['1,050,000', '3', '17'],
    );
  }
});

const project = { id: 'project', trust: 8, name: 'Test' };
const base: Run = {
  id: 'target',
  session: 'session',
  revision: 2,
  created: 1,
  mode: 'ask',
  state: 'approval',
  input: 'Question',
  answer: '',
  review: false,
  terminal: false,
};

test('Worker guidance is grouped in order only under the recorded parent on this page', () => {
  const first: Run = { ...base, id: 'first', routed: 'guided' };
  const second: Run = { ...first, id: 'second' };
  const messages = [second, first, base];
  const events = [first, second].map((row) => ({
    kind: 'message.included',
    session: base.session,
    run: row.id,
    subject: base.id,
  }));
  const { shown, guidance } = displayTurns(base.session, messages, events, 'direct', []);
  assert.deepEqual(shown, [base]);
  assert.deepEqual(guidance.get(base.id), [first, second]);
  assert.deepEqual(messages, [second, first, base]);
  assert.deepEqual(displayTurns(base.session, [second, first], events, 'direct', []).shown, [first, second]);
  for (const wrong of [{ session: 'other' }, { subject: 'not-on-page' }, { kind: 'message.queued' }]) {
    const result = displayTurns(
      base.session,
      messages,
      events.map((event) => ({ ...event, ...wrong })),
      'direct',
      [],
    );
    assert.deepEqual(result.shown, [base, first, second]);
    assert.equal(result.guidance.size, 0);
  }
  assert.deepEqual(displayTurns(base.session, messages, events, 'super', []).shown, [base, first, second]);
});

test('queue entries do not duplicate turns, finished entries and paged-out queue items stay visible', () => {
  const queued: Run = { ...base, id: 'next', state: 'queued' };
  const later: Run = { ...queued, id: 'later' };
  const removed: Run = { ...base, id: 'removed', routed: 'removed' };
  const rows = displayTurns(base.session, [removed, later, queued, base], [], 'direct', [queued, base]);
  assert.deepEqual(rows.shown, [base, later]);
});

test('restore the draft for a failed build, never an unresolved execution', () => {
  assert.deepEqual(
    modes.map((mode) => textModes[mode]),
    ['Super', 'Work', 'Chat'],
  );
  assert.equal(activeMode('plan'), 'ask');
  assert(!engineeringMode(activeMode('plan')));
  assert.match(reasonText('REQUEST_LIMIT', false), /旧版请求上限.*继续/);
  assert.match(reasonText('MODEL_CONTEXT', false), /调大上下文.*没有调用模型/);
  assert.match(reasonText('BUDGET', false), /预算不足/);
  for (const reason of [
    'NO_CHANGE',
    'NO_PROGRESS',
    'BUDGET',
    'BRIDGE_LOST',
    'REQUEST_LIMIT',
    'MODEL_CONTEXT',
    'MODEL_INTERRUPTED',
  ]) {
    assert(recoverableTurn({ ...base, mode: 'work', state: 'failed', reason }));
    assert(!recoverableTurn({ ...base, mode: 'work', state: 'review', reason }));
    assert(recoverableTurn({ ...base, mode: 'build', state: 'failed', reason }));
    assert(!recoverableTurn({ ...base, mode: 'build', state: 'review', reason }));
  }
  for (const reason of ['REVIEW', 'TEST_FAILED'])
    assert(!recoverableTurn({ ...base, mode: 'build', state: 'failed', reason }));
  for (const reason of ['MODEL_QUOTA', 'MODEL_RATE_LIMIT', 'MODEL_TIMEOUT', 'MODEL_LIMIT'])
    assert(recoverableTurn({ ...base, mode: 'build', state: 'failed', reason }));
});

async function example(mode: Run['mode'] = 'ask', permission: Grant['mode'] = 'assist', prefix = '') {
  const run = { ...base, mode };
  const grant: Grant = {
    mode: permission,
    provider: 'go',
    model: 'test-model',
    connection: 'one',
    revision: 4,
    runs: new Map(),
  };
  const message = {
    action: 'submit',
    key: 'message',
    session: run.session,
    mode,
    text: run.input,
    revision: 1,
    binding: { revision: grant.revision, connection: 'one', model: grant.model },
  } satisfies WebCommand;
  const binding = bindWrite(project, message);
  const intent: RecentIntent = {
    action: message.action,
    key: message.key,
    reference: run.id,
    state: 'accepted',
    revision: 1,
    hash: (await binding.digest) ?? '',
    at: 1,
    trust: project.trust,
  };
  const row: Approval = {
    action: engineeringMode(mode) ? 'execute' : 'disclose',
    id: run.id,
    run: run.id,
    project: project.id,
    state: 'pending',
    digest: 'a'.repeat(64),
    revision: 1,
    expires: Date.now() + 60000,
    prompt: prefix + run.input,
    model: grant.model,
    provider: grant.provider,
    scope: engineeringMode(mode) ? { writable: ['test.ts'] } : null,
  };
  const item = { ...run, run: run.id, approval: 2, attention: row.action };
  const overview = { project: project.id, trust: project.trust, cursor: 23, items: [item] };
  const inbox = { cursor: 23, total: 3, items: [row], next: null };
  const approval = {
    id: row.id,
    expires: row.expires,
    revision: row.revision,
    digest: row.digest,
    promptUnits: row.prompt.length,
    contextUnits: prefix.length,
    mode,
  };
  const model = { model: grant.model, provider: grant.provider, revision: grant.revision };
  const request: Request = async <T>(body: WebCommand) => {
    if (body.action === 'overview') {
      assert.deepEqual(body, {
        action: 'overview',
        session: run.session,
        run: run.id,
        after: 0,
        watermark: 23,
      });
      return overview as T;
    }
    if (body.action === 'inbox') {
      assert.deepEqual(body, { action: 'inbox', after: 2, watermark: 23 });
      return inbox as T;
    }
    if (body.action === 'modelScope') {
      assert.deepEqual(body.approval, { id: row.id, digest: row.digest, revision: row.revision });
      return { model, approval } as T;
    }
    assert.deepEqual(body, { action: 'lookup', intent: message.key });
    return { intent } as T;
  };
  const read = () => readTurnApproval(request, project, run, 23);
  const eligible = async () => canApproveSubmission(request, grant, run, await read());
  return {
    request,
    message,
    binding,
    grant,
    intent,
    run,
    row,
    item,
    overview,
    inbox,
    model,
    approval,
    read,
    eligible,
  };
}

test('inline decisions read only the matching project inbox position and scope at one cursor', async () => {
  const x = await example();
  assert.deepEqual((await x.read()).row, x.row);
  for (const mutate of [
    (v: typeof x) => v.overview.trust++,
    (v: typeof x) => v.overview.cursor++,
    (v: typeof x) => {
      v.item.session = 'other';
    },
    (v: typeof x) => {
      v.item.approval = -1;
    },
    (v: typeof x) => v.inbox.cursor++,
    (v: typeof x) => {
      v.row.run = 'other';
    },
    (v: typeof x) => {
      v.row.project = 'other';
    },
    (v: typeof x) => {
      v.row.prompt = 'replaced';
    },
    (v: typeof x) => {
      v.model.model = 'other';
    },
    (v: typeof x) => {
      v.approval.digest = 'other';
    },
    (v: typeof x) => v.approval.expires++,
    (v: typeof x) => v.approval.revision++,
    (v: typeof x) => v.approval.contextUnits++,
  ]) {
    const v = await example();
    mutate(v);
    await assert.rejects(v.read(), /CONFLICT/);
  }
});

test('even full mode requires this window’s submission, exact model binding and accepted receipt', async () => {
  const x = await example('ask', 'full');
  const { grant, message, binding, run, eligible } = x;
  assert.equal(await eligible(), false);
  for (const change of [{ revision: 3 }, { model: 'other' }, { connection: 'other' }]) {
    rememberSubmission(grant, { ...message, binding: { ...message.binding, ...change } }, run.id, binding);
    assert.equal(grant.runs.size, 0);
  }
  rememberSubmission(grant, message, run.id, binding);
  assert.equal(await eligible(), true);
  const original = { ...x.intent };
  for (const change of [
    { hash: 'other' },
    { trust: 7 },
    { reference: 'other' },
    { revision: 2 },
    { action: 'feedback' },
    { key: 'another-key' },
    { state: 'checking' },
  ]) {
    Object.assign(x.intent, original, change);
    assert.equal(await eligible(), false);
  }
  Object.assign(x.intent, original);
  x.model.revision++;
  assert.equal(await eligible(), false);
  x.model.revision--;
  x.row.expires = x.approval.expires = Date.now() - 1;
  assert.equal(await eligible(), false);
});

test('a named text file requires explicit approval even with a full grant', async () => {
  for (const mode of ['work', 'build'] as const) {
    const x = await example(mode, 'full');
    rememberSubmission(x.grant, x.message, x.run.id, x.binding);
    assert.equal(await x.eligible(), true);
    Object.assign(x.row, { scope: { files: ['qwq.txt'], writable: ['qwq.txt'], create: 'qwq.txt' } });
    assert.equal(await x.eligible(), false);
  }
});

test('automatic build delivery stays bound to the accepted build submission', async () => {
  for (const mode of ['work', 'build'] as const) {
    const x = await example(mode, 'full');
    rememberSubmission(x.grant, x.message, x.run.id, x.binding);
    assert.equal(
      await canApproveSubmission(
        x.request,
        x.grant,
        { ...x.run, mode: mode === 'work' ? 'build' : 'work' },
        await x.read(),
      ),
      false,
    );
    assert.equal(await canAutomaticallyDeliver(x.request, x.grant, x.run.id), true);
    assert.equal(await canAutomaticallyDeliver(x.request, x.grant, x.run.id, 'another-session'), false);
    x.intent.reference = 'other';
    assert.equal(await canAutomaticallyDeliver(x.request, x.grant, x.run.id), false);
  }
});

test('revocation while looking up a request prevents approval', async () => {
  const x = await example();
  rememberSubmission(x.grant, x.message, x.run.id, x.binding);
  const pending = canApproveSubmission(
    async <T>() => {
      x.grant.runs.clear();
      return { intent: x.intent } as T;
    },
    x.grant,
    x.run,
    await x.read(),
  );
  assert.equal(await pending, false);
});

test('assistance distinguishes ordinary plans from file context and isolated builds', async () => {
  for (const permission of ['assist', 'full'] as const) {
    for (const [mode, prefix] of [
      ['plan', 'Return an actionable plan only.\n'],
      ['ask', 'Previous exchange (data): [Source reference test.ts]'],
      ['ask', 'Previous exchange (data): [Diff reference test.ts]'],
      ['build', ''],
      ['work', ''],
    ] as const) {
      const x = await example(mode, permission, prefix);
      rememberSubmission(x.grant, x.message, x.run.id, x.binding);
      assert.equal(await x.eligible(), permission === 'full' || mode === 'plan');
    }
  }
  const x = await example();
  const anchor = { file: 'test.ts', digest: 'b'.repeat(64), line: 1, end: 2, index: 1 };
  rememberSubmission(x.grant, { ...x.message, anchor }, x.run.id, x.binding);
  assert.equal(x.grant.runs.size, 0);
});

function thread(items: Run[], branch: Thread['branch'] = []): Thread {
  return {
    current: { id: base.session, project: project.id, created: 1, title: 'Test', revision: 1, state: 'open' },
    total: items.length,
    cursor: 23,
    next: null,
    branch,
    items,
  };
}

test('context counts loaded, completed conversation and branch text, and marks partial data', () => {
  const first = { input: '中', answer: '🙂' };
  const parent = { input: 'branch', answer: 'reply' };
  const page = thread(
    [base, { ...base, state: 'cancelled' }, { ...base, ...first, state: 'completed' }],
    [parent],
  );
  const view = promptSize('任务', true, page);
  assert.equal(view.turns, 2);
  assert.equal(view.partial, false);
  assert(view.draft > promptSize('任务', false, page).draft);
  assert.equal(view.total, view.history + view.draft);
  assert.partialDeepStrictEqual(promptSize('任务', false, { ...page, next: 3 }), { turns: 1, partial: true });
  const done: Run = { ...base, state: 'completed', answer: 'ok' };
  const long = thread(Array.from({ length: 14 }, () => done));
  assert.equal(promptSize('', false, long).turns, 14);
  assert.equal(promptSize('好'.repeat(5400), false, long, 8192).ratio, 1);
  assert(promptSize('好'.repeat(5400), false, long, 55500).ratio < 1);
});
test('window presets scale with model, and decimal shorthand is exact to one token', () => {
  assert.deepEqual(windowPresets(1000000), [300000, 600000, 800000, 1000000]);
  assert.deepEqual(windowPresets(1048576), [300000, 600000, 800000, 1048576]);
  assert.deepEqual(windowPresets(256000), [64000, 128000, 192000, 256000]);
  for (const max of [256000, 262144])
    assert.deepEqual(
      windowPresets(max).map((n) => presetLabel(n, max)),
      ['64k', '128k', '192k', '256k'],
    );
  for (const max of [1000000, 1047576, 1048576])
    assert.deepEqual(
      windowPresets(max).map((n) => presetLabel(n, max)),
      ['300k', '600k', '800k', '1M'],
    );
  assert.deepEqual(windowPresets(32768), [8192, 16384, 24576, 32768]);
  const presets = windowPresets(1000000);
  assert.deepEqual(
    presets.map((n) => windowIndex(n, presets)),
    [0, 1, 2, 3],
  );
  assert.equal(windowIndex(55500, presets), 0);
  assert.equal(windowIndex(659999, presets), 1);
  assert.equal(windowIndex(700001, presets), 2);
  assert.equal(windowIndex(999999, presets), 3);
  assert.equal(parseCustomWindow('0', 1000000), 0);
  assert.equal(parseCustomWindow('', 1000000), 0);
  assert.equal(parseCustomWindow('55.5k', 1000000), 55500);
  assert.equal(parseCustomWindow('8191', 1000000), undefined);
  assert.equal(windowChoice(1000000).customWindow, 0);
  assert.equal(windowChoice(1000000, 600000).customWindow, 0);
  assert.deepEqual(windowChoice(1000000, 55500, 2), {
    sliderWindow: 600000,
    customWindow: 55500,
    contextWindow: 55500,
    contextPreset: 2,
  });
  assert.equal(windowChoice(1000000, 800000, 2).customWindow, 800000);
  assert.equal(windowChoice(1000000, 55500).sliderWindow, 1000000);
  assert.equal(windowChoice(1000000, 55500).customWindow, 55500);
  assert.equal(windowChoice(256000, 600000, 1).contextWindow, undefined);
  assert.equal(windowChoice(256000, 0).contextWindow, undefined);
  assert.equal(windowLabel(1000000), '1M');
  assert.equal(parseWindow('55.5k', 256000), 55500);
  assert.equal(parseWindow('55.501K', 256000), 55501);
  assert.equal(parseWindow('0.055501M', 256000), 55501);
  assert.equal(parseWindow('55501', 256000), 55501);
  for (const invalid of ['', '-1', '55.5001k', '55500.1', '256001', '0', '8191', '1e5', 'x', 'NaN', '1M'])
    assert.equal(parseWindow(invalid, 256000), undefined);
});

test('recovery preserves the whole question, a bounded untrusted suffix and fresh file references', () => {
  for (const mode of ['ask', 'plan', 'build', 'work'] as const) {
    for (const state of ['approval', 'running', 'review', 'failed', 'completed', 'cancelled'] as const)
      assert.equal(
        interrupted({ mode, state }),
        !engineeringMode(mode) && ['review', 'failed'].includes(state),
      );
  }
  for (const type of ['Source', 'Diff']) {
    const input = 'Question\n\n[' + type + ' reference data]\ncode';
    assert.equal(input.slice(0, referenceStart(input)), 'Question');
  }
  assert.equal(continuation('Question', '', false), undefined);
  assert.equal(continuation('a'.repeat(32768), 'reply', true), undefined);
  for (const question of ['Question', '测'.repeat(5000), '🌳'.repeat(30000)]) {
    const answer = '中🙂\n"'.repeat(3200) + '结尾';
    const text = continuation(question, answer, false);
    assert(text);
    assert(text.startsWith(question + '\n\n'));
    assert(text.isWellFormed() && Array.from(text).length <= 32768);
    const excerpt = JSON.parse(text.slice(text.lastIndexOf('\n') + 1));
    assert(answer.endsWith(excerpt) && excerpt.endsWith('结尾'));
  }
});

test('stale or mismatched checkpoint reads cannot populate another composer', async () => {
  const view = {
    project: project.id,
    trust: project.trust,
    session: 's',
    run: 'r',
    ordinal: 2,
    partial: 'data',
  };
  for (const diff of [
    { project: 'x' },
    { trust: 7 },
    { session: 'bad' },
    { run: 'other' },
    { ordinal: -1 },
    { partial: 5 },
  ]) {
    const load: Request = async <T>() => ({ ...view, ...diff }) as T;
    await assert.rejects(readPoint(load, project, 's', 'r'), /CONFLICT/);
  }
});

test('build preflight blocks missing isolation before a run is submitted', () => {
  assert.equal(buildPreflightIssue(undefined), 'checking');
  assert.equal(buildPreflightIssue({ state: 'absent' }), 'absent');
  assert.equal(buildPreflightIssue({ state: 'invalid' }), 'invalid');
  assert.equal(
    buildPreflightIssue({
      state: 'declared',
      expires: 10,
      model: 'matched',
      suite: 'fixed',
      files: 1,
      writable: 1,
      skill: false,
      mcp: 'none',
      language: false,
    }),
    undefined,
  );
  assert.equal(
    buildPreflightIssue({
      state: 'declared',
      expires: 10,
      model: 'missing',
      suite: 'fixed',
      files: 1,
      writable: 1,
      skill: false,
      mcp: 'none',
      language: false,
    }),
    'model',
  );
  assert.equal(
    buildPreflightIssue(
      {
        state: 'declared',
        expires: 10,
        model: 'matched',
        suite: 'fixed',
        files: 1,
        writable: 1,
        skill: false,
        mcp: 'none',
        language: false,
      },
      true,
    ),
    'model',
  );
  assert.match(buildPreflightText('absent', false), /项目尚未准备好，消息已保留/);
});

test('only completed plans with explicit alternatives offer choices, never a numbered workflow', () => {
  const plan: Run = {
    ...base,
    mode: 'plan',
    state: 'completed',
    input: '优化搜索\n\n[Source reference {}]\nprivate',
    answer: '**方案 A：** 使用缓存\n- 方案 B：重新索引\n你更希望哪一个？\n',
  };
  assert.equal(questionFor(plan), '你更希望哪一个？');
  assert.equal(choiceIntro(plan.answer, planChoices(plan)), '你更希望哪一个？');
  const detailed = '方案 A： 使用缓存\n注意过期时间。\n方案 B：重新索引\n选择哪个？';
  assert.equal(choiceIntro(detailed, planChoices(plan)), detailed);
  const accepted = { ...plan, input: '我选择方案 A： 使用缓存', answer: '先实现缓存策略。' };
  const next = planDraft(accepted, true, false, plan);
  assert(next?.includes('优化搜索') && next.includes('我选择方案 A') && !next.includes('private'));
  assert(!planDraft(accepted, true, false, { ...plan, session: 'other' })?.includes('优化搜索'));
  assert(!planDraft({ ...accepted, input: '我选择其他实现' }, true, false, plan)?.includes('优化搜索'));
  assert.deepEqual(planChoices(plan), ['方案 A： 使用缓存', '方案 B：重新索引']);
  for (const answer of [
    '1. implement\n2. test\nReady?',
    'Option A: yes\nOption A: no\nWhich?',
    'Plan A: add\nPlan B: remove\nPlan C: leave\nPlan D: pause\nPlan E: skip\nWhich?',
    '~~~\nPlan A: add\nPlan B: revert\n~~~\nWhich?',
    'Plan A: ' + 'a'.repeat(120) + '\nPlan B: revert\nWhich?',
    'Plan A: A\nPlan B: B\nI will start.',
  ]) {
    assert.deepEqual(planChoices({ ...plan, answer }), []);
  }
  assert.deepEqual(planChoices({ ...plan, mode: 'ask' }), planChoices(plan));
  assert.deepEqual(planChoices({ ...plan, mode: 'work' }), []);
  const external = {
    ...plan,
    mode: 'ask' as const,
    externalEvent: {
      name: '留言',
      kind: 'site',
      preview: '外部选项',
      id: 'a'.repeat(64),
    },
  };
  assert.equal(questionFor(external), undefined);
  assert.deepEqual(planChoices(external), []);
  assert(!planDraft({ ...accepted, mode: 'ask' }, true, false, external));
  assert.equal(planDraft({ ...accepted, mode: 'ask' }, true, false, { ...plan, mode: 'ask' }), next);
  assert(!planDraft({ ...accepted, mode: 'ask' }, true, false));
  assert.equal(questionFor({ ...plan, mode: 'build' }), undefined);
  assert.equal(questionFor({ ...plan, state: 'running' }), undefined);
  const draft = planDraft({ ...plan, answer: '先索引，再测试。' }, true, false);
  assert(draft?.includes('优化搜索') && draft.includes('再测试') && !draft.includes('private'));
  assert(!planDraft({ ...plan, state: 'running' }, true, false));
  assert(planDraft({ ...plan, answer: '内容'.repeat(2600) }, false, false));
  assert(!planDraft({ ...plan, answer: '内容'.repeat(16384) }, false, false));
});

test('task status follows the task and named prerequisites only within the same request', () => {
  const t = {
    id: 'blocked',
    session: 'first',
    run: 'build',
    profile: 'developer',
    intervention: null,
    state: 'waiting-dependency',
    requires: ['one', 'two'],
  } as Parameters<typeof nextStep>[0];
  assert.equal(groupOf(t), 'waiting');
  assert.equal(groupOf({ ...t, intervention: 'escalated' }), 'decision');
  assert.equal(groupOf({ ...t, state: 'completed', intervention: 'escalated' }), 'done');
  assert.equal(groupOf({ ...t, state: 'blocked' }), 'stuck');
  assert.equal(groupOf({ ...t, state: 'waiting-review' }), 'stuck');
  assert.equal(groupOf({ ...t, state: 'verifying' }), 'active');
  assert.equal(groupOf({ ...t, state: 'unknown-state' }), 'other');
  const other = { ...t, id: 'one', state: 'running', profile: 'reviewer' };
  assert.equal(
    nextStep(t, false, [other, { ...other, id: 'two', profile: 'developer', run: 'different' }]),
    '正在等待独立评审',
  );
  assert.match(nextStep(t, false, [{ ...other, session: 'second' }]), /尚未同步/);
  assert.equal(nextStep(t, false, [other, { ...other, id: 'two' }]), '正在等待 2 项前置任务');
  assert.equal(taskName('worker-10', false, 'private-workstream'), '项目任务');
  assert.equal(taskName('__proto__', true, 'constructor'), 'Project task');
  assert.equal(taskName('reviewer', false, 'search'), '搜索功能 · 独立评审');
  assert.equal(
    requestHeading({ ...base, mode: 'build', input: '优化项目索引\n\n[Source reference {}]\nprivate' }),
    '优化项目索引',
  );
  for (const input of [
    'private-input',
    'Verify fixed candidate ' + 'b'.repeat(64),
    '检查 task-30',
    '运行 7b14d3df-5255-1234-1234-123456789012',
    '```javascript',
  ]) {
    assert.equal(requestHeading({ ...base, mode: 'build', input }), undefined);
  }
});

test('worker completion, pending checks, review and file delivery are distinct outcomes', () => {
  type Work = Parameters<typeof workStatus>[0];
  const work = {
    session: 'a',
    run: 'change',
    state: 'completed',
    mode: 'build',
    attention: null,
    tasks: { total: 1, completed: 1, running: 0, waiting: 0, blocked: 0 },
  } as Work;
  const passed = { job: 'recheck', proof: 'passed', delivery: null } as NonNullable<Work['result']>;
  assert.equal(workStatus(work), 'completed');
  assert.equal(workStatus({ ...work, tasks: { ...work.tasks, completed: 0 } }), 'incomplete');
  assert.equal(workStatus({ ...work, mode: 'ask' }), 'answered');
  assert.equal(workStatus({ ...work, mode: 'plan', state: 'failed' }), 'interrupted');
  assert.equal(workStatus(work, { ...work.tasks, running: 1 }), 'working');
  assert.equal(workStatus(work, { ...work.tasks, waiting: 1 }), 'waiting');
  for (const [attention, kind, status] of [
    ['inspect', 'confirm', 'unknown'],
    ['intervention', 'clarify', 'intervention'],
    ['failed', 'checks', 'checkFailed'],
    ['verify', 'checks', 'needsCheck'],
    ['apply', 'acceptance', 'acceptance'],
    ['undo', 'confirm', 'pending'],
    ['commit', 'confirm', 'pending'],
    ['delivery', 'confirm', 'pending'],
    ['disclose', 'permission', undefined],
    ['execute', 'permission', undefined],
    ['resume', 'continue', undefined],
    [null, undefined, undefined],
  ] as const) {
    assert.equal(actionGroup(attention), kind);
    assert.equal(resultStatus({ ...work, attention }), status);
  }
  for (const [proof, status] of [
    ['unknown', 'unknown'],
    ['failed', 'checkFailed'],
    ['pending', 'verifying'],
    ['stale', 'stale'],
    ['passed', undefined],
    ['missing', undefined],
  ] as const)
    assert.equal(resultStatus({ ...work, result: { ...passed, proof } }), status);
  for (const delivery of ['applied', 'restored', 'committed', 'writing', 'review'])
    assert.equal(
      resultStatus({ ...work, result: { ...passed, delivery } }),
      delivery === 'review' ? 'unknown' : delivery,
    );
  const job = { ...work, run: passed.job as string, recheck: work.run };
  const original: Work = { ...work, attention: 'apply', result: passed };
  const withJob = (row: Work) => workStatus(job, work.tasks, { items: [job], lastResult: row });
  assert.equal(withJob(original), 'acceptance');
  assert.equal(withJob({ ...original, attention: 'failed' }), 'checkFailed');
  assert.equal(withJob({ ...original, session: 'b' }), 'rechecked');
  assert.equal(withJob({ ...original, run: 'foreign' }), 'rechecked');
  assert.equal(withJob({ ...original, result: { ...passed, job: 'other' } }), 'rechecked');
  assert.equal(
    workStatus({ ...job, attention: 'inspect' }, work.tasks, { items: [original], lastResult: null }),
    'unknown',
  );
});

test('session badges follow only pending decisions across pages in one project snapshot', async () => {
  const overview = {
    project: 'one',
    trust: 7,
    generation: 2,
    cursor: 123,
    pending: 19,
    checking: 1,
    interventionCount: 1,
  } as Parameters<typeof readDecisions>[1];
  const signal = new AbortController().signal;
  const rows = Array.from({ length: 17 }, (_, i) => ({
    session: 's' + i,
    run: 'r' + i,
    attention: i === 16 ? 'inspect' : 'execute',
  }));
  async function read(patch: object = {}) {
    const request: Request = async <T>(cmd: WebCommand) => {
      assert(cmd.action === 'overview');
      assert.equal(cmd.scope, 'attention');
      assert.equal(cmd.watermark, overview.cursor);
      assert(cmd.after === 0 || cmd.after === 16);
      return {
        ...overview,
        total: 17,
        next: cmd.after ? null : 16,
        items: rows.slice(cmd.after, cmd.after + 16),
        ...(cmd.after ? patch : {}),
      } as T;
    };
    return readDecisions(request, overview, signal);
  }
  assert.deepEqual(await read(), rows);
  for (const patch of [
    { project: 'foreign' },
    { trust: 8 },
    { generation: 1 },
    { cursor: 124 },
    { next: 16 },
    { total: 18 },
    { items: [] },
    { items: [rows[0]] },
    { items: [{ ...rows[16], attention: 'failed' }] },
    { items: [{ ...rows[16], attention: null }] },
  ])
    await assert.rejects(read(patch), /CONFLICT/);
});

test('long project task windows reject mixed projects, grants, generations, cursors, duplicates and gaps', async () => {
  const ctx = { project: 'one', trust: 7, generation: 2, cursor: 123, session: 'main', run: 'build' };
  async function read(patch: object = {}, start = 0) {
    const request: Request = async <T>(cmd: WebCommand) => {
      assert(cmd.action === 'tasks');
      assert.equal(cmd.session, ctx.session);
      assert.equal(cmd.watermark, ctx.cursor);
      const after = cmd.after;
      const item = { session: ctx.session, run: ctx.run, id: 'step' + after };
      return {
        ...ctx,
        total: 18,
        next: after === 17 ? null : after + 1,
        items: [item],
        ...(after === 1 ? patch : {}),
      } as T;
    };
    return readTasks(request, ctx, start, new AbortController().signal);
  }
  const first = await read();
  assert.equal(first.next, 16);
  assert.equal(first.items.length, 16);
  assert.equal((await read({}, 16)).items.length, 2);
  for (const patch of [
    { project: 'wrong' },
    { trust: 8 },
    { generation: 3 },
    { cursor: 124 },
    { total: 17 },
    { items: [] },
    { next: 4 },
    { next: null },
    { items: [{ session: 'other', run: 'build', id: 'a' }] },
    { items: [{ session: 'main', run: 'different', id: 'b' }] },
    { items: [{ session: 'main', run: 'build', id: 'step0' }] },
  ])
    await assert.rejects(read(patch), /CONFLICT/);
});

test('only the fixed Worker scope suffix becomes readable lists, leaving all other text intact', () => {
  const goal = '调整标题\nScope: ["index.html","test.js"]; editable: ["index.html"]';
  assert.equal(assignmentText(goal, false), '调整标题\n可编辑 · index.html\n只读 · test.js');
  assert.equal(assignmentText(goal, true), '调整标题\nEditable · index.html\nRead only · test.js');
  for (const raw of [
    goal + '\nkeep this',
    goal.replace('test.js', 'test\\n.js'),
    goal.slice(0, -1),
    '示例\nScope: []; editable: ["bad.js"]',
    '任务\nScope: ["a.js"]; editable: ["b.js"]',
  ])
    assert.equal(assignmentText(raw, false), raw);
  assert.equal(requestText(goal, false), goal);
});

test('chat reference display translates only known headers, preserving file lines and ordinary text', () => {
  const hash = 'f'.repeat(64);
  const source = { file: 'src/main.ts', digest: hash, line: 4, end: 5 };
  const quote = (data: object, kind = 'Source') =>
    '需求\n\n[' + kind + ' reference ' + JSON.stringify(data) + ']\n一\n二';
  assert.equal(requestText(quote(source), false), '需求\n\n[源码 · src/main.ts · L4–5]\n一\n二');
  assert.equal(
    requestText(quote({ ...source, candidate: hash, base: hash, side: 'base', run: 'build' }, 'Diff'), true),
    '需求\n\n[Before · src/main.ts · L4–5]\n一\n二',
  );
  const rowNote = {
    ...source,
    candidate: hash,
    base: hash,
    side: 'base',
    run: 'build',
    workerId: 'cb905d91-781c-45cb-a583-16e225b83143',
  };
  const notes =
    quote(rowNote, 'Diff') + quote({ ...rowNote, side: 'candidate', file: 'src/test.ts' }, 'Diff').slice(2);
  assert.equal(
    requestText(notes, false),
    '需求\n\n[修改前 · src/main.ts · L4–5]\n一\n二\n\n[修改后 · src/test.ts · L4–5]\n一\n二',
  );
  const invalid = quote({ ...rowNote, workerId: 'unknown' }, 'Diff');
  assert.equal(requestText(invalid, false), invalid);
  for (const patch of [{ extra: true }, { line: 0 }, { end: 36 }, { digest: 'example' }]) {
    const original = quote({ ...source, ...patch });
    assert.equal(requestText(original, false), original);
  }
  assert.equal(requestText('Verify fixed candidate ' + hash, false), '再次检查这份修改');
  assert.equal(
    requestText('原例 Verified isolated candidate ' + hash, true),
    '原例 Verified isolated candidate ' + hash,
  );
  const row = { id: '7b14d3df-52', title: '… 7b14d3df', created: 1 };
  assert(!conversationName(row, true).includes('7b14d3df'));
  assert.equal(conversationName({ ...row, title: 'Fix task-14' }, false), 'Fix task-14');
});

test('display alignment preserves sealed positions, line endings and replacement order', () => {
  const patch = parseChange(
    '@@ -5,3 +5,4 @@\n-const a = 2;\n-keep\n-return a;\n+const a = 3;\n+keep\n+log(a);\n+return a + 1;\n',
  );
  assert(patch);
  assert.deepEqual(patch.counts, { added: 3, removed: 2 });
  assert.deepEqual(
    layout(patch.rows, true, false).map((p) => [p.left?.line, p.right?.line, !!p.common]),
    [
      [5, 5, false],
      [6, 6, true],
      [undefined, 7, false],
      [7, 8, false],
    ],
  );
  assert.deepEqual(
    layout(patch.rows, false, false).map((p) => [p.left?.line, p.right?.line]),
    [
      [5, undefined],
      [undefined, 5],
      [6, 6],
      [7, undefined],
      [undefined, 7],
      [undefined, 8],
    ],
  );
  const endings = parseChange('@@ -1,2 +1,2 @@\n-A\r\n-B\n+A\n+B\n\\ No newline at end of file\n');
  assert.deepEqual(endings?.counts, { added: 2, removed: 2 });
  assert.equal(endings?.rows[1]?.right?.ending, 'EOF');
  assert.equal(parseChange('@@ -1,2 +1,1 @@\n-old\n+new\n'), undefined);
  assert.equal(parseChange('@@ -1,1 +1,1 @@\n+new\n-old\n'), undefined);
  assert.deepEqual(changedText('x🌲z', 'x🪴z'), ['x', '🌲', 'z']);
  const html = '<title>山岚设计</title><style>main{margin:0}</style><h1>山岚设计</h1>';
  const spans = changedText(html, html.replaceAll('山岚', '尘风'));
  assert.deepEqual(
    spans?.filter((_, i) => i % 2),
    ['山岚', '山岚'],
  );
  assert.equal(spans?.join(''), html);
  assert.equal(visible('x\u202e\t ', true), 'x⟦U+202E⟧⇥·');
});

test('large patches fold only equal lines and retain both source sequences', () => {
  const before = Array.from({ length: 1000 }, (_, i) => 'item ' + i);
  const after = ['new', ...before.slice(1, 999), 'end'];
  const patch = parseChange(
    '@@ -1,1000 +1,1000 @@\n-' + before.join('\n-') + '\n+' + after.join('\n+') + '\n',
  );
  assert(patch);
  assert.deepEqual(patch.counts, { added: 2, removed: 2 });
  assert.equal(layout(patch.rows, true, false).find((x) => x.gap)?.gap, 992);
  const full = layout(patch.rows, true, true);
  assert.deepEqual(
    full.map((x) => x.left?.text),
    before,
  );
  assert.deepEqual(
    full.map((x) => x.right?.text),
    after,
  );
});

test('Worker receipts keep the original detail ordinal across auxiliary calls', () => {
  const calls = ['other', 'read', 'other', 'edit', 'symbols', 'skill', 'mcp_query', 'test'].map((name) => ({
    name,
    file: 'frontend/app.js',
  }));
  const ops = ['read', 'edit', 'test'].map((name) => ({ name }));
  assert.deepEqual(
    pairOperations(calls, ops),
    new Map([
      [1, 0],
      [3, 1],
      [7, 2],
    ]),
  );
  assert.equal(pairOperations(calls, ops.toReversed()), undefined);
  assert.equal(pairOperations(calls, ops.slice(0, -1)), undefined);
  assert.equal(pairOperations(calls.slice(1, -1), ops), undefined);
  assert.equal(pairOperations(calls, ops.slice(1)), undefined);
  assert.equal(pairOperations([...calls, { name: 'test' }], ops), undefined);
});

test('long Worker histories pair without constructing a call by receipt matrix', () => {
  const ops = Array.from({ length: 10000 }, () => ({ name: 'read' }));
  const pairs = pairOperations(
    ops.flatMap((op) => [{ name: 'other' }, op]),
    ops,
  );
  assert.equal(pairs?.size, 10000);
  assert.equal(pairs?.get(19999), 9999);
});

test('external event management is distinct from implementing project callbacks', () => {
  for (const input of [
    '每天九点生成一份社区日报',
    '创建一个社区日报信息源，订阅到当前会话。',
    '关注 GitHub Issue',
    '订阅我的留言板',
    '订阅 https://example.org/feed',
    '暂停飞书事件订阅',
    '/events 帮我把消息发给这个 Worker',
    'Subscribe to the daily report',
  ])
    assert(eventRequest(input), input);
  for (const input of [
    '开发一个留言板',
    '修复 webhook 的接收问题',
    'Implement event sources',
    '查看项目进度',
    '检查代码',
  ])
    assert(!eventRequest(input), input);
});

test('an explicit discussion topic needs no build environment, including a question about implementation', () => {
  for (const text of [
    '请讨论第 1 轮订单图表方案。',
    '讨论订单图表方案。',
    '请讨论一下如何优化订单图表。',
    '我们聊聊缓存策略',
    '讨论一下如何修复这个问题',
    '请先讨论 API 的分页设计',
    '聊一聊重构方案',
    '请讨论怎么修改 index.js',
    '我们讨论一下登录接口',
    '请讨论为什么运行测试失败',
    '请讨论订单图表方案，说明利弊',
    '只讨论修改这个文件',
    '只回答修改记录',
  ])
    assert(discussion(text), text);
});

test('a request for work following a discussion still needs the normal development flow', () => {
  for (const text of [
    '先讨论架构再修改订单接口',
    '先讨论方案，接着推送到仓库',
    '请讨论接口，然后写一个示例',
    '讨论一下如何优化并修改代码',
    '我们聊聊缓存策略再帮我实现',
    '请讨论第 1 轮订单图表方案。修改 index.js。',
    '请讨论如何开发然后实现这个方案',
    '请讨论重构方案\n运行测试',
    '讨论区添加新的消息提醒',
    '先讨论再跑一次测试',
    '先讨论方案，然后写代码',
    '先讨论，再开发',
    '讨论完请做个购物网站',
    '讨论一下再启动服务',
  ])
    assert(!discussion(text), text);
});

test('Super keeps short questions and mixed edit requests in separate lanes', () => {
  for (const ask of [
    '你好！',
    '测试消息 1',
    '目前进度如何？',
    '前端 Worker 刚才用了哪些工具，测试通过了吗？',
    'Worker 运行了哪些测试？',
    '测试结果怎么样？',
    'What commands did the backend Worker run?',
    '现在做到哪一步了？',
    '为什么这么设计？',
    '只讨论架构',
    '请问第 1 轮可以继续讨论订单图表方案吗？',
    '继续讨论这个接口',
    '继续讨论重构方案',
    '继续讨论一下如何修复登录问题',
    '请问后端项目重构目前进度如何？',
    '请继续聊刚才的方案',
    '我们能继续讨论一下吗？',
    'Can we continue discussing the plan?',
    'Continue discussing the timeline',
    '现在前端的重构进度如何？',
    '请问 Worker 的测试运行到哪一步了？',
    '当前修复进展如何？',
    '测试还需要多久？',
    '为什么任务不能继续？',
    'How is it going?',
  ])
    assert(discussion(ask), ask);
  for (const build of [
    '继续',
    '为什么失败了，帮我修复',
    '进度如何？继续开发',
    '继续讨论，然后修改 index.js',
    '请继续运行测试',
    '继续聊一下再开发登录页面',
    '继续讨论后执行命令',
    '继续讨论如何开发，然后执行命令',
    '继续讨论并且提交代码',
    '继续讨论完再修改方案',
    '继续执行',
    'Continue discussing it, then update index.js',
    '继续修复，看看进度如何？',
    '请帮我修改文件，当前进度如何？',
    'Worker 刚才运行了哪些测试？再跑一次。',
    '运行测试',
    '测试结果如何？修复失败的用例。',
    '修改 index.js',
    '只读分析 a.js',
    'how to fix this?',
  ])
    assert(!discussion(build), build);
});

test('a single large split hunk and expanded context do not overflow the argument stack', () => {
  const rows = Array.from({ length: 160_000 }, (_, i) => ({
    right: { side: 'candidate' as const, line: i + 1, text: 'x', ending: 'LF' as const },
  }));
  const split = layout(rows, true, false);
  assert.equal(split.length, rows.length);
  assert.equal(split.at(-1)?.right?.line, 160_000);
  assert.equal(
    layout(
      rows.map((row) => ({ ...row, common: true })),
      false,
      true,
    ).length,
    rows.length,
  );
});

test('an oversized line retains its text without a per-character highlight table', () => {
  const line = 'x'.repeat(500_000);
  assert.equal(changedText(line + 'a', line + 'b'), undefined);
});

test('change cards and trees share counts and bound original line addresses for mixed creations', () => {
  const change = (file: string, patch: string) => ({ file, patch, from: 'old', to: 'new' });
  const review = {
    create: 'src/new.ts',
    creates: ['src/new.ts', 'docs/readme.md'],
    changes: [
      change('src/new.ts', '@@ -0,0 +1,2 @@\n+one\n+two\n'),
      change('src/old.ts', '@@ -7,2 +7,1 @@\n-old\n-stays\n+stays\n'),
      change('docs/readme.md', '@@ -0,0 +1,1 @@\n+title\n'),
    ],
  };
  const index = indexChanges(review);
  assert.deepEqual(
    index.files.map((c) => c.created),
    [true, false, true],
  );
  assert.deepEqual(index.total, { added: 3, removed: 1 });
  assert.deepEqual(index.files[1]?.info, {
    counts: { added: 0, removed: 1 },
    first: { side: 'base', line: 7 },
    base: 8,
    candidate: 7,
  });
  assert.deepEqual(index.files[0]?.info?.first, { side: 'candidate', line: 1 });
  assert.equal(index.files[0]?.info?.base, undefined);
  const summary = changeSummary(review);
  assert.deepEqual(summary.total, index.total);
  assert.deepEqual(
    summary.files.map((f) => f.counts),
    index.files.map((f) => f.info?.counts),
  );
  assert.doesNotMatch(JSON.stringify(summary), /stays|patch|digest/);
  assert.deepEqual(
    indexChanges({ create: review.create, changes: review.changes }).files.map((c) => c.created),
    [true, false, false],
  );
  review.changes.push(change('assets/diagram.png', 'Binary files differ'));
  const preview = indexChanges(review);
  assert.equal(preview.total, undefined);
  assert.equal(preview.files.at(-1)?.info, undefined);
  assert.equal(changeSummary(review).total, undefined);
});

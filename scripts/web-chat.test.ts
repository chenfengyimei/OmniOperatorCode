import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WebCommand } from '@omnioperator/wb-contracts';
import { buildPreflightIssue, buildPreflightText } from '../interfaces/web/src/build-preflight.ts';
import type { Request, Run, Thread } from '../interfaces/web/src/channel.ts';
import {
  type Approval,
  canAutomaticallyDeliver,
  canApproveSubmission,
  type Grant,
  readTurnApproval,
  rememberSubmission,
} from '../interfaces/web/src/chat-approval.ts';
import { bindWrite, type RecentIntent } from '../interfaces/web/src/intent.ts';
import { promptSize } from '../interfaces/web/src/prompt-size.ts';
import { continuation, interrupted, readPoint, referenceStart } from '../interfaces/web/src/turn-recovery.ts';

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
    action: mode === 'build' ? 'execute' : 'disclose',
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
    scope: mode === 'build' ? { writable: ['test.ts'] } : null,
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

test('automatic build delivery stays bound to the accepted build submission', async () => {
  const x = await example('build', 'full');
  rememberSubmission(x.grant, x.message, x.run.id, x.binding);
  assert.equal(await canAutomaticallyDeliver(x.request, x.grant, x.run.id), true);
  assert.equal(await canAutomaticallyDeliver(x.request, x.grant, x.run.id, 'another-session'), false);
  x.intent.reference = 'other';
  assert.equal(await canAutomaticallyDeliver(x.request, x.grant, x.run.id), false);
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

test('context includes the plan prefix and recent completed exchanges before the newest branch data', () => {
  const first = { input: '中', answer: '🙂' };
  const parent = { input: 'branch', answer: 'reply' };
  const page = thread(
    [base, { ...base, state: 'cancelled' }, { ...base, ...first, state: 'completed' }],
    [{ input: 'x'.repeat(8200), answer: '-' }, parent],
  );
  const text =
    [parent, first].map((x) => 'Previous exchange (data): ' + JSON.stringify(x) + '\n').join('') +
    'Return an actionable plan only.\n任务';
  assert.partialDeepStrictEqual(promptSize('任务', true, page), {
    turns: 2,
    units: text.length,
    bytes: Buffer.byteLength(text),
    partial: false,
  });
  assert.partialDeepStrictEqual(promptSize('任务', false, { ...page, next: 3 }), { turns: 1, partial: true });
});

test('context stops at twelve exchanges or the first length limit with no skipping', () => {
  const done: Run = { ...base, state: 'completed', answer: 'ok' };
  const page = thread(Array.from({ length: 14 }, () => done));
  assert.partialDeepStrictEqual(promptSize('', false, page), { turns: 12, partial: false });
  assert.partialDeepStrictEqual(promptSize('a'.repeat(8192), false, page), { turns: 0, ratio: 1 });
  assert.equal(promptSize('好'.repeat(5400), false).ratio, 16200 / 16384);
  assert.equal(promptSize('', false, thread([{ ...done, answer: '好'.repeat(5500) }, done])).turns, 0);
  assert.equal(promptSize('a'.repeat(9000), false).ratio, 1);
});

test('recovery preserves the whole question, a bounded untrusted suffix and fresh file references', () => {
  for (const mode of ['ask', 'plan', 'build'] as const) {
    for (const state of ['approval', 'running', 'review', 'failed', 'completed', 'cancelled'] as const)
      assert.equal(interrupted({ mode, state }), mode !== 'build' && ['review', 'failed'].includes(state));
  }
  for (const type of ['Source', 'Diff']) {
    const input = 'Question\n\n[' + type + ' reference data]\ncode';
    assert.equal(input.slice(0, referenceStart(input)), 'Question');
  }
  assert.equal(continuation('Question', '', false), undefined);
  assert.equal(continuation('a'.repeat(8000), 'reply', true), undefined);
  for (const question of ['Question', '测'.repeat(5000)]) {
    const answer = '中🙂\n"'.repeat(3200) + '结尾';
    const text = continuation(question, answer, false);
    assert(text);
    assert(text.startsWith(question + '\n\n'));
    assert(text.isWellFormed() && text.length <= (question.length < 100 ? 4096 : 8000));
    assert(Buffer.byteLength(text) <= 16384);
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
  assert.match(buildPreflightText('absent', false), /隔离环境/);
});

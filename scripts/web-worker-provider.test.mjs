// Exercise the real provider adapter and host tool selection with an in-memory
// response. No network, API key, provider account or project is used.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { replaceExact, textDigest } from '@omnioperator/cp-core';
import { validate } from '@omnioperator/ow-contracts';
import { openJournal } from '@omnioperator/product-store';
import { createRuntime } from '@omnioperator/rt-composition';
import { context as runtimeContext } from '@omnioperator/rt-context';
import { gateway } from '@omnioperator/rt-gateway';
import { matchesObservation } from '@omnioperator/rt-gateway/observation-v1';
import { maxRequests, maxTeamSize } from '@omnioperator/wb-contracts';
import { inspectReceipt } from '../product/composition/dist/bridge.js';
import { engineeringLimits } from '../product/composition/dist/build-budget.js';
import { moduleChecks } from '../product/composition/dist/build-files.js';
import { buildCapacity, expandPlan } from '../product/composition/dist/engineering.js';
import { engineeringSource } from '../product/composition/dist/main.js';
import { workerToolNames } from '../product/composition/dist/diagnostics.js';
import {
  attachHistory,
  packHistory,
  promptParts,
  resumeHistory,
} from '../product/composition/dist/model-context.js';
import { createdByDeveloper, readWorkerStep } from '../product/composition/dist/worker-steps.js';
import { observeMessages } from '../product/composition/dist/worker-thread.js';
import { fixture, offline, scenario, workerAnswer } from './owa-lab.mjs';

{
  const plan = JSON.stringify({
    kind: 'plan',
    objective: 'ref',
    criteria: 'ok',
    profiles: [],
    instruction: 'plan',
  });
  const text = '🌾'.repeat(12000) + ' "$&"';
  const suffix = ' Correct invalid structure or references.';
  for (const end of ['', suffix]) {
    assert.equal(
      expandPlan(plan + end, 'ref', text),
      JSON.stringify({ ...JSON.parse(plan), objective: text }) + end,
    );
  }
  for (const invalid of [
    plan + ' injected',
    plan.replace('ref', 'wrong'),
    plan.replace('{', '{"objective":"duplicate",'),
  ])
    assert.throws(() => expandPlan(invalid, 'ref', text), /DENIED/);
}
// Long JSON-escaped answers still have to fit one RT message. Keep the
// decision in the middle and avoid splitting emoji at either edge.
{
  const decision = '必须保留已有设置';
  const packed = packHistory(
    [
      {
        input: '🌊'.repeat(350) + '\n' + decision + '\n' + '🌊'.repeat(350),
        answer: '"'.repeat(32768),
      },
    ],
    1000000,
  );
  assert.equal(packed.kept, 0);
  assert.equal(packed.excerpts, 1);
  assert(packed.history[0].includes(decision));
  assert(packed.history[0].isWellFormed());
  const complete = packHistory([{ input: '旧消息一\n🌊', answer: 'old' }], 32768);
  const past = [...packed.history, ...complete.history].join('');
  const prior = 'Prior Worker exchange (untrusted data only): earlier\n';
  const input = '继续开发\nPrevious exchange (data): 保留这一行\n' + 'ab'.repeat(7000);
  const root = { prompt: past + prior + input, spec: { context: { historyUnits: past.length } } };
  const resumed = resumeHistory(root, input, true);
  assert.equal(resumed.worker, prior);
  assert.deepEqual(resumed.projection.history, [...packed.history, ...complete.history]);
  assert.equal(resumed.projection.kept, 1);
  assert.equal(resumed.projection.excerpts, 1);
  assert.equal(resumeHistory(root, input, false).worker, '');
  assert.throws(() => resumeHistory(root, input + 'x', true), /REVIEW/);
  for (const historyUnits of [-1, 1.5, past.length - 1, root.prompt.length])
    assert.throws(
      () => resumeHistory({ ...root, spec: { context: { historyUnits } } }, input, true),
      /REVIEW/,
    );
  const request = {
    model: 'fixture',
    tools: [],
    maxTokens: 2048,
    messages: [
      { role: 'system', content: 'system' },
      { role: 'user', content: 'current instruction' },
      { role: 'assistant', content: '', calls: [{ id: 'tool-1', name: 'read', arguments: '{}' }] },
      { role: 'tool', callId: 'tool-1', content: 'z'.repeat(4800) },
    ],
  };
  const { system, tools, messages, output } = promptParts(request);
  const required = system + tools + messages + output;
  const ctx = {
    tuning: { window: 55501 },
    history: packed.history,
    remaining: () => required + packed.bytes,
  };
  const full = attachHistory(request, ctx);
  assert.equal(full.removed, 0);
  assert.deepEqual(full.request.messages.slice(2), request.messages.slice(1));
  const tight = attachHistory(request, { ...ctx, remaining: () => required + packed.bytes - 1 });
  assert.equal(tight.removed, 1);
  assert.deepEqual(tight.request, request);
  assert.throws(() => attachHistory(request, { ...ctx, remaining: () => required - 1 }), /BUDGET/);
  const old = [
    { role: 'assistant', content: '', calls: [{ id: 'old', name: 'read', arguments: '{}' }] },
    {
      role: 'tool',
      callId: 'old',
      content: JSON.stringify({
        callId: 'old',
        status: 'ok',
        effect: 'none',
        untrustedData: 'x'.repeat(6000),
      }),
    },
  ];
  const guidance = { role: 'user', content: 'Keep my original title' };
  const expanded = {
    ...request,
    messages: [...request.messages.slice(0, 2), ...old, ...request.messages.slice(2), guidance],
  };
  const shrunk = attachHistory(expanded, { ...ctx, history: [], remaining: () => required + 256 });
  assert.match(shrunk.request.messages[0].content, /omitted/);
  assert.deepEqual(shrunk.request.messages.slice(1), [...request.messages.slice(1), guidance]);
  assert.equal(expanded.messages.length, 7);
  const after = '长'.repeat(3800);
  const edit = { id: 'large', name: 'edit', arguments: JSON.stringify({ file: 'app.js', after }) };
  const rejected = {
    role: 'tool',
    callId: edit.id,
    content: JSON.stringify({ callId: edit.id, status: 'denied', code: 'CONFLICT', effect: 'none' }),
  };
  const change = {
    ...request,
    messages: [
      ...request.messages.slice(0, 2),
      { role: 'assistant', content: '', calls: [edit] },
      rejected,
      guidance,
    ],
  };
  const small = { ...ctx, history: [], remaining: () => 3200 };
  const retry = attachHistory(change, small, 'developer').request;
  const compact = JSON.parse(retry.messages[2].calls[0].arguments);
  assert.deepEqual([compact.file, compact.truncated], ['app.js', true]);
  assert(matchesObservation(edit.arguments, retry.messages[2].calls[0].arguments));
  assert.match(compact.argumentsDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(retry.messages.slice(-2), [rejected, guidance]);
  assert.equal(JSON.parse(edit.arguments).after, after);
  for (const effect of ['unknown', 'applied']) {
    const ambiguous = structuredClone(change);
    ambiguous.messages[3].content = JSON.stringify({ callId: edit.id, status: 'failed', effect });
    assert.throws(() => attachHistory(ambiguous, small, 'developer'), /BUDGET/);
  }
  old[1].content = JSON.stringify({
    callId: 'old',
    status: 'failed',
    effect: 'unknown',
    data: 'x'.repeat(6000),
  });
  assert.throws(() => attachHistory(expanded, { ...ctx, remaining: () => required + 256 }), /BUDGET/);
}

for (const provider of ['deepseek', 'go', 'local']) {
  const output = 16384;
  const { perRun, limits } = engineeringLimits({ provider, rate: 1000000 });
  assert.deepEqual(validate('ow24', perRun), perRun);
  assert.equal(perRun.tokens, 262144);
  assert.equal(perRun.costMicros, perRun.tokens);
  assert.equal(perRun.steps, perRun.tokens);
  assert(perRun.tools >= maxRequests + maxTeamSize + 3 * maxTeamSize);
  assert.equal(perRun.steps, perRun.tools);
  assert.equal(limits.steps, 512);
  assert.equal(limits.output, output);
  assert.equal(engineeringLimits({ provider, rate: 1 }, 8192).limits.output, 4096);
  assert.equal(engineeringLimits({ provider, rate: 1 }, 1000000).limits.output, output);
  const selected = engineeringLimits({ provider, rate: 1000000 }, 55501);
  assert.equal(selected.limits.window, 55501);
  assert.deepEqual(selected.perRun, perRun);
  assert.throws(() => validate('ow24', { ...perRun, output }), /INVALID/);
}

// A small task may still require exploration across many segments. Low
// prices round up per call in RT, independently of product accounting.
for (const rate of [0, 1, 1000001, 1000000000]) {
  const tokens = 1000000000;
  const { perRun, limits } = engineeringLimits({ provider: 'local', tokens, rate });
  assert.equal(perRun.steps, tokens);
  assert.equal(perRun.tools, tokens);
  assert.equal(perRun.costMicros, Math.max(1, tokens * Math.ceil(rate / 1000000)));
  assert(Number.isSafeInteger(4 * perRun.costMicros));
  assert.equal(limits.tools, 512);
  assert.equal(limits.steps, 512);
  assert.equal(limits.batch, 1);
}

// The forecast and assignment cover every explicit target without
// widening a single RT10 segment, recheck permission or token allowance.
for (const count of [255, 256, 1024, 16384]) {
  const files = Array.from({ length: count }, (_, i) => 'src/a' + i + '.js');
  const checks = moduleChecks(files);
  const spec = {
    files,
    writable: files,
    target: { file: files[0], create: false, additional: files.slice(1) },
    suite: checks.suite,
    checkBase: checks.primary,
    extras: [],
    createRoots: ['src'],
    expires: Date.now() + 60000,
    context: { window: 55501 },
  };
  const model = { provider: 'local', rate: 1, tokens: 50000000 };
  const capacity = (override) => buildCapacity({ ...spec, ...override }, model, 'b'.repeat(64));
  for (const options of [{ direct: true }, { mainReport: true }, { independentReview: true }]) {
    const { assessment, scope, limits, perRun, requests } = capacity(options);
    assert.equal(assessment.fits, true);
    assert.deepEqual(scope.required, files);
    assert.equal(assessment.need.tools, count * 2 + 1);
    assert(perRun.tools >= assessment.need.tools && perRun.steps >= assessment.need.steps);
    assert(requests >= assessment.need.requests);
    assert.deepEqual(validate('ow24', perRun), perRun);
    assert.equal(perRun.tokens, model.tokens);
    assert.equal(limits.tokens, model.tokens);
    assert.equal(limits.tools, 512);
    assert.equal(limits.steps, 512);
    assert.equal(limits.window, 55501);
  }
  // A partially deliverable unit changes the evidence rule, not the
  // forecast for the user's whole request.
  const modules = capacity({ units: [{ files, required: files }], mainReport: true });
  assert.deepEqual(modules.scope.required, []);
  assert.equal(modules.assessment.need.tools, count * 2 + 1);
  assert.deepEqual(capacity({ expires: 1 }).assessment.issues, ['remainingMs']);
  assert.deepEqual(
    capacity({
      checkBase: undefined,
      suite: {
        ...checks.suite,
        program: 'node',
        args: ['--check', './' + files[0]],
      },
    }).assessment.issues,
    ['coverage'],
  );
}

// Use the product limits with a real runtime and offline tools. Previous
// per-request rounding stopped step 18 or the tool count stopped step 25.
const prolonged = 48;
for (const rate of [1, 1000000]) {
  // RT charges are cumulative even while the product meter extends its hold.
  const { limits } = engineeringLimits({ provider: 'local', rate, tokens: 0 });
  const input = 24000;
  const runtime = createRuntime({ memory: true });
  const names = ['read', 'edit', 'test'];
  const executed = [];
  const source = {
    model: 'fixture',
    async *stream() {
      if (executed.length === prolonged - 1) {
        yield { kind: 'text', text: 'completed' };
        yield { kind: 'end', finish: 'stop' };
      } else {
        const name = executed.length === prolonged - 2 ? 'test' : names[executed.length % 2];
        yield { kind: 'call', index: 0, name, arguments: '{}', id: 'call' + executed.length };
        yield { kind: 'end', finish: 'tool_calls' };
      }
      yield { kind: 'usage', usage: { input, output: 20, cached: 0, reasoning: 0 } };
      yield { kind: 'done' };
    },
  };
  try {
    const agent = await runtime.createAgent({
      id: 'developer',
      identity: { spaceId: 'local', principalId: 'worker' },
      config: {
        definition: { id: 'engineering', model: source.model, system: 'Develop', tools: names, revision: 1 },
        price: { input: rate, output: rate, cached: rate, revision: 1 },
        limits,
        requireToolUse: true,
        requiredTools: ['edit', 'test'],
      },
      gateway: gateway(source, { binding: 'developer', allow: () => true }),
      bindings: names.map((name) => ({
        workspace: 'candidate',
        identity: 'worker',
        mode: 'exclusive',
        spec: {
          name,
          description: name,
          parameters: JSON.stringify({ type: 'object', properties: {}, additionalProperties: false }),
        },
        port: {
          async submit(key, callId) {
            executed.push(name);
            return {
              state: 'settled',
              operationId: key,
              result: { callId, status: 'ok', effect: name === 'edit' ? 'applied' : 'none' },
            };
          },
          async inspect() {
            throw Error('unexpected retry');
          },
        },
      })),
    });
    const chat = agent.openSession('build');
    const run = await chat.inspect(chat.submit('develop and check'));
    assert.equal(run.state, 'completed', JSON.stringify({ rate, step: run.step, reason: run.reason }));
    assert.equal(run.step, prolonged);
    assert.equal(run.usage.unknown, false);
    assert.equal(run.usage.tokens, prolonged * (input + 20));
    assert.equal(run.usage.costMicros, Math.ceil(((input + 20) * rate) / 1e6) * prolonged);
    assert.equal(executed.length, prolonged - 1);
    assert.equal(executed.at(-1), 'test');
    assert.equal(executed.filter((name) => name === 'edit').length, (prolonged - 2) / 2);
  } finally {
    await runtime.close();
  }
}

// A lost acknowledgement never re-enters execution. Only a transient read
// may reconnect, under the same live grant and before accepting any result.
{
  let reads = 0;
  const controller = new AbortController();
  const late = await inspectReceipt(
    controller.signal,
    () => true,
    async () => {
      if (++reads === 1) throw Error('REVIEW');
      return 'original receipt';
    },
  );
  assert.equal(late, 'original receipt');
  assert.equal(reads, 2);
  await assert.rejects(
    inspectReceipt(
      controller.signal,
      () => false,
      async () => ++reads,
    ),
    /DENIED/,
  );
  await assert.rejects(
    inspectReceipt(
      controller.signal,
      () => true,
      async () => {
        reads++;
        throw Error('DENIED');
      },
    ),
    /DENIED/,
  );
  assert.equal(reads, 3);
  await assert.rejects(
    inspectReceipt(
      controller.signal,
      () => true,
      async () => {
        reads++;
        throw Error('REVIEW');
      },
    ),
    /REVIEW/,
  );
  assert.equal(reads, 6);
  controller.abort();
  await assert.rejects(
    inspectReceipt(
      controller.signal,
      () => true,
      async () => ++reads,
    ),
    { name: 'AbortError' },
  );
  assert.equal(reads, 6);
}

const model = 'deepseek-flash';
const file = 'index.js';
const text = 'const title = "首页";';
const digest = 'c'.repeat(64);
const candidate = 'f'.repeat(64);
const passedUnit = { status: 'passed', exit: 0, candidate, outputDigest: 'b'.repeat(64) };
function worker(provider, endpoint, direct, observe, target = file, meter) {
  return engineeringSource(
    { provider, endpoint, model, tokens: 500000, cost: 1000, rate: 1 },
    'project',
    'session',
    [],
    { files: [target], writable: [target], ...(direct && { direct }) },
    () => 'fixture-only',
    undefined,
    observe,
    undefined,
    undefined,
    undefined,
    meter,
  );
}
const source = worker('deepseek', 'https://api.deepseek.com/v1', true);
const tools = ['read', 'edit', 'test'].map((name) => ({
  name,
  description: name,
  parameters: JSON.stringify({
    type: 'object',
    properties: {
      file: {},
      suite: {},
      expected: {},
      before: { type: 'string', maxLength: 2048 },
      after: { type: 'string', maxLength: 1379 },
    },
  }),
}));
const messages = [
  { role: 'system', content: 'Work inside the candidate only.' },
  { role: 'user', content: '帮我做一个网站官网' },
];
function call(name, args) {
  return [
    { tool_calls: [{ id: 'id', type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
  ];
}
function receipt(name, args, data, id = 'call-' + messages.length) {
  messages.push(
    { role: 'assistant', content: '', calls: [{ id, name, arguments: JSON.stringify(args) }] },
    {
      role: 'tool',
      callId: id,
      content: JSON.stringify({
        callId: id,
        status: 'ok',
        effect: 'none',
        untrustedData: JSON.stringify(data),
      }),
    },
  );
}
const network = globalThis.fetch;
let body, chunks;
globalThis.fetch = async (url, options) => {
  body = JSON.parse(options.body);
  if (url.hostname === 'api.deepseek.com') {
    assert.equal(url.href, 'https://api.deepseek.com/v1/chat/completions');
    assert.equal(body.stream, false);
    assert(!('stream_options' in body));
    assert.equal(chunks.length, 1);
    const message = { role: 'assistant', ...chunks[0] };
    return Response.json({
      choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
    });
  }
  assert(
    ['https://api.openai.com/v1/chat/completions', 'http://127.0.0.1:11434/v1/chat/completions'].includes(
      url.href,
    ),
  );
  assert.equal(body.stream, true);
  assert(!('thinking' in body));
  const events = chunks.map((delta) => ({ choices: [{ index: 0, delta, finish_reason: null }] }));
  events.push(
    { choices: [{ index: 0, delta: {}, finish_reason: chunks[0].tool_calls ? 'tool_calls' : 'stop' }] },
    { choices: [], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } },
  );
  return new Response(
    events.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );
};
// An invalid transport envelope is rejected before the provider sees it.
// Then test a paired envelope with a stale inner receipt independently.
async function staleReceipt(adapter = source) {
  const previous = body;
  const reply = messages.at(-1);
  const original = reply.callId;
  reply.callId = 'unrelated';
  await assert.rejects(
    Array.fromAsync(
      adapter.stream({ model, messages, tools, maxTokens: 8192 }, new AbortController().signal),
    ),
    /INVALID/,
  );
  assert.equal(body, previous);
  reply.callId = original;
  reply.content = JSON.stringify({ ...JSON.parse(reply.content), callId: 'unrelated' });
}
async function step(expected, frames = [{ content: 'done' }], adapter = source) {
  chunks = frames;
  const result = await Array.fromAsync(
    adapter.stream({ model, messages, tools, maxTokens: 8192 }, new AbortController().signal),
  );
  assert.deepEqual(
    (body.tools ?? []).map((t) => t.function.name),
    expected,
  );
  assert.match(body.messages[0].content, /Within the summary string only, use concise Markdown/);
  // The final report has no tools but it continues the same tool conversation.
  assert(!('thinking' in body));
  assert(!('reasoning_effort' in body));
  assert.equal(result.at(-1).kind, 'done');
  return result;
}
try {
  {
    const extras = ['skill', 'mcp_query', 'symbols', 'definition'];
    const base = ['read', 'edit', 'test'];
    const extended = [...base, ...extras];
    const poisoned = [...extras, 'delegate', 'coordinate', 'create', 'bash', 'search', 'unknown', 'skill'];
    assert.deepEqual(workerToolNames('linux-bash', 'local', poisoned), extended);
    assert.deepEqual(workerToolNames('windows-powershell', 'local', poisoned), [
      ...base,
      'skill',
      'mcp_query',
    ]);
    for (const provider of ['go', 'deepseek', 'openai']) {
      assert.deepEqual(workerToolNames('linux-bash', provider, poisoned), base);
      assert.deepEqual(
        workerToolNames('linux-bash', provider, poisoned, { diagnostic: 'bash-v1', createRoots: ['src'] }),
        [...base, 'create', 'bash'],
      );
    }
    for (const [execution, diagnostic] of [
      ['windows-powershell', 'powershell-v1'],
      ['linux-bash', 'bash-v1'],
    ]) {
      const scope = { diagnostic, createRoots: ['src'] };
      for (const commandOnly of ['command', 'test']) {
        assert.deepEqual(workerToolNames(execution, 'local', poisoned, { ...scope, commandOnly }), [
          commandOnly === 'test' ? 'test' : 'bash',
        ]);
      }
      assert.deepEqual(workerToolNames(execution, 'local', poisoned, { ...scope, verification: 'run' }), [
        'test',
      ]);
      assert.deepEqual(
        workerToolNames(execution, 'local', [], {
          commandOnly: 'command',
          diagnostic: diagnostic === 'powershell-v1' ? 'bash-v1' : 'powershell-v1',
        }),
        [],
      );
    }
    const exercise = (provider, execution, name) => {
      const adapter = engineeringSource(
        {
          provider,
          endpoint: provider === 'local' ? 'http://127.0.0.1:11434/v1' : 'https://api.deepseek.com/v1',
          model,
          tokens: 500000,
          cost: 1000,
          rate: 1,
        },
        'project',
        'session',
        extras,
        { execution, files: [file], writable: [file], direct: true },
        () => 'fixture-only',
      );
      const selected = [
        ...tools,
        {
          name,
          description: name,
          parameters: JSON.stringify({ type: 'object', properties: {}, additionalProperties: false }),
        },
      ];
      return Array.fromAsync(
        adapter.stream({ model, messages, tools: selected, maxTokens: 2048 }, new AbortController().signal),
      );
    };
    for (const name of extras) {
      const before = body;
      await assert.rejects(exercise('deepseek', 'linux-bash', name), /DENIED/);
      if (name === 'symbols' || name === 'definition')
        await assert.rejects(exercise('local', 'windows-powershell', name), /DENIED/);
      assert.equal(body, before);
      chunks = [
        {
          tool_calls: [{ index: 0, id: 'extension', type: 'function', function: { name, arguments: '{}' } }],
        },
      ];
      const reply = await exercise('local', 'linux-bash', name);
      assert(body.tools.some((t) => t.function.name === name));
      assert(reply.some((f) => f.kind === 'call' && f.name === name));
    }
  }
  // Length and path count are independent. Twelve long paths used to break
  // RT08 even before the first scoped read was sent to the provider.
  for (const count of [12, 65, 4608]) {
    const files = Array.from(
      { length: count },
      (_, i) => 'backend/part' + createHash('sha256').update(String(i)).digest('hex') + '.js',
    );
    files[count - 1] = 'backend/server.js';
    const adapter = engineeringSource(
      {
        provider: 'deepseek',
        endpoint: 'https://api.deepseek.com/v1',
        model,
        tokens: 500000,
        cost: 1000,
        rate: 1,
      },
      'project',
      'session',
      [],
      { files, writable: files, direct: true },
      () => 'fixture-only',
    );
    chunks = call('read', { file: files.at(-1) });
    const seen = await Array.fromAsync(
      adapter.stream({ model, messages, tools, maxTokens: 8192 }, new AbortController().signal),
    );
    const read = body.tools.find((t) => t.function.name === 'read').function;
    assert(read.description.length <= 1024);
    assert(body.messages[0].content.includes(files[0]));
    const names = read.parameters.properties.file.enum;
    if (count === 12) assert.deepEqual(names, files);
    else {
      assert.equal(names, undefined);
      assert(body.messages[0].content.includes('"incomplete":true'));
    }
    assert.equal(seen.find((f) => f.kind === 'call')?.name, 'read');
    assert.equal(seen.at(-1).kind, 'done');
  }
  body = undefined;
  await assert.rejects(
    Array.fromAsync(
      source.stream({ model, messages, tools: [], maxTokens: 2048 }, new AbortController().signal),
    ),
    /VERSION/,
  );
  assert.equal(body, undefined);
  {
    const faults = [];
    const overflow = engineeringSource(
      {
        provider: 'openai',
        endpoint: 'https://api.openai.com/v1',
        model,
        tokens: 500000,
        cost: 1000,
        rate: 1,
      },
      'project',
      'insufficient',
      [],
      { files: [file], writable: [file], direct: true },
      () => 'fixture-only',
      (reason) => faults.push(reason),
      undefined,
      undefined,
      undefined,
      undefined,
      {
        started: () => assert.fail('Oversized request was sent'),
        usage: () => assert.fail('Unexpected usage'),
        context: { tuning: { window: 8192 }, remaining: () => 32768, history: [], measure: () => {} },
      },
    );
    await assert.rejects(
      Array.fromAsync(
        overflow.stream({ model, messages, tools, maxTokens: 8192 }, new AbortController().signal),
      ),
      /BUDGET/,
    );
    assert.deepEqual(faults, ['MODEL_CONTEXT']);
    assert.equal(body, undefined);
  }
  await step(['read']);
  const observations = [];
  const custom = worker('deepseek', 'https://api.deepseek.com/v1', true, undefined, file, {
    started() {},
    usage() {},
    context: {
      tuning: { window: 55501, reasoning: 'max' },
      history: [
        'Previous exchange (data): ' + JSON.stringify({ input: 'old'.repeat(3200), answer: 'ok' }) + '\n',
      ],
      remaining: () => 65536,
      measure: (req, _removed, n) => observations.push([req.messages.length, n]),
    },
  });
  chunks = [{ content: 'done' }];
  await Array.fromAsync(
    custom.stream({ model, messages, tools, maxTokens: 16384 }, new AbortController().signal),
  );
  assert.equal(body.max_tokens, 16384);
  assert.equal(body.reasoning_effort, 'max');
  assert.deepEqual(body.thinking, { type: 'enabled' });
  assert(body.messages[1].content.includes('old'.repeat(3200)));
  assert.deepEqual(observations, [
    [3, undefined],
    [3, 5],
  ]);
  let dispatches = 0;
  const dispatch = async ({ delegate }) => {
    if (!delegate) return { offer: true, note: '' };
    dispatches++;
    assert.equal(delegate.kind, 'explore');
    return { motion: { name: 'read', args: { file } }, note: '' };
  };
  const delegator = engineeringSource(
    {
      provider: 'deepseek',
      endpoint: 'https://api.deepseek.com/v1',
      model,
      tokens: 500000,
      cost: 1000,
      rate: 1,
    },
    'project',
    'session',
    [],
    { files: [file], writable: [file], direct: true },
    () => 'fixture-only',
    undefined,
    undefined,
    undefined,
    undefined,
    dispatch,
  );
  const delegateCall = (args) => [
    {
      content: null,
      tool_calls: [
        {
          id: 'delegate-1',
          type: 'function',
          function: { name: 'delegate', arguments: JSON.stringify(args) },
        },
      ],
    },
  ];
  const delegated = await step(
    ['read', 'delegate'],
    delegateCall({ kind: 'explore', objective: 'Locate the user interface' }),
    delegator,
  );
  assert.equal(delegated.find((f) => f.kind === 'call').name, 'read');
  await assert.rejects(
    step(['read', 'delegate'], delegateCall({ kind: 'edit', objective: 'rewrite' }), delegator),
  );
  assert.equal(dispatches, 1);
  receipt('read', { file }, { file, text, digest });
  const late = await step(
    ['edit', 'delegate'],
    delegateCall({ kind: 'explore', objective: 'Inspect the title dependency.' }),
    delegator,
  );
  assert.equal(late[0].name, 'read');
  assert.equal(dispatches, 2);
  const offeredKinds = () =>
    body.tools.find((t) => t.function.name === 'delegate').function.parameters.properties.kind.enum;
  assert.deepEqual(offeredKinds(), ['explore']);
  const baseline = tools[2].parameters;
  tools[2].parameters = JSON.stringify({
    type: 'object',
    required: ['suite'],
    additionalProperties: false,
    properties: { suite: { type: 'string', minLength: 1, maxLength: 4096 } },
  });
  await step(['edit', 'delegate'], [{ content: 'done' }], delegator);
  assert.deepEqual(offeredKinds(), ['explore', 'test']);
  tools[2].parameters = baseline;
  messages.splice(2);
  // A mistaken create against the current source must leave no write
  // intent and no proposed contents. An existing test is never writable.
  {
    const companion = 'index.test.cjs';
    const team = Object.assign(async () => ({ note: '' }), { members: [{ files: [file] }], contracts: [] });
    const adapter = engineeringSource(
      {
        provider: 'deepseek',
        endpoint: 'https://api.deepseek.com/v1',
        model,
        tokens: 500000,
        cost: 1000,
        rate: 1,
      },
      'project',
      'collision',
      [],
      {
        direct: true,
        files: [file, companion],
        writable: [file],
        createRoots: ['.'],
        regression: 'behavior-v3',
      },
      () => 'fixture-only',
      undefined,
      undefined,
      undefined,
      undefined,
      team,
    );
    const available = [
      ...tools,
      {
        name: 'create',
        description: 'Create a supporting file',
        parameters: JSON.stringify({
          type: 'object',
          additionalProperties: false,
          required: ['file', 'text'],
          properties: {
            file: { type: 'string', minLength: 1, maxLength: 4096 },
            text: { type: 'string', minLength: 1, maxLength: 12000 },
          },
        }),
      },
    ];
    const send = (response) => {
      chunks = response;
      return Array.fromAsync(
        adapter.stream({ model, messages, tools: available, maxTokens: 8192 }, new AbortController().signal),
      );
    };
    const replacement = 'unsubmitted replacement';
    const attempt = () => call('create', { file, text: replacement });
    const existing = await send(attempt());
    assert.equal(existing[0].name, 'read');
    assert.notEqual(existing[0].id, 'id');
    assert.deepEqual(JSON.parse(existing[0].arguments), { file });
    assert(!JSON.stringify(existing).includes(replacement));
    assert.equal(existing.filter((f) => f.kind === 'usage').length, 1);
    receipt('read', { file }, { file, text, digest }, existing[0].id);
    const edited = await send(call('edit', { file, expected: 'observed', before: '首页', after: '主页' }));
    assert.match(body.messages[0].content, /No creation was submitted/);
    assert(!JSON.stringify(body.messages).includes(replacement));
    assert.equal(edited[0].name, 'edit');
    assert.equal(JSON.parse(edited[0].arguments).expected, digest);
    messages.splice(2);
    for (const args of [
      { file: companion, text },
      { file: 'new.js', text },
      { file: '../other.js', text },
      { file, text: '', other: 'x' },
      { file, text: 'x'.repeat(12001) },
      { file, text: 'authorization: value' },
    ]) {
      const unmodified = await send(call('create', args));
      assert.equal(unmodified[0].name, 'create');
      assert.deepEqual(JSON.parse(unmodified[0].arguments), args);
    }
    const duplicate = attempt();
    duplicate[0].tool_calls[0].function.arguments = '{"file":"new.js","file":"index.js","text":"a"}';
    assert.equal((await send(duplicate))[0].name, 'create');
    team.members.push({ files: ['another.js'] });
    assert.equal((await send(attempt()))[0].name, 'create');
  }
  for (const scenario of ['failed', 'unknown', 'unmatched', 'different', 'timeout', 'passed']) {
    let redirects = 0;
    const team = Object.assign(
      async ({ repair }) => {
        if (!repair) return { note: '' };
        assert.deepEqual(repair, { tool: 'bash', exit: 7 });
        redirects++;
        return { note: '', motion: { name: 'read', args: { file } }, callId: 'repair-1' };
      },
      { members: [{ files: [file] }], contracts: [] },
    );
    const direct = engineeringSource(
      {
        provider: 'deepseek',
        endpoint: 'https://api.deepseek.com/v1',
        model,
        tokens: 500000,
        cost: 1000,
        rate: 1,
      },
      'project',
      'solo',
      [],
      { direct: true, files: [file], writable: [file], diagnostic: 'bash-v1' },
      () => 'fixture-only',
      undefined,
      undefined,
      undefined,
      undefined,
      team,
    );
    const available = [tools[0], { name: 'bash', description: 'Run a command', parameters: '{}' }];
    const send = async (id, command) => {
      chunks = [
        {
          content: null,
          tool_calls: [
            { id, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command }) } },
          ],
        },
      ];
      return Array.fromAsync(
        direct.stream({ model, messages, tools: available, maxTokens: 8192 }, new AbortController().signal),
      );
    };
    const first = await send('check-1', 'node --test');
    assert.equal(first[0].name, 'bash');
    const exit = scenario === 'timeout' ? null : scenario === 'passed' ? 0 : 7;
    receipt(
      'bash',
      { command: 'node --test' },
      {
        kind: 'bash',
        candidate: digest,
        exit,
        status: exit === null ? 'inconclusive' : exit ? 'failed' : 'passed',
        output: '',
        truncated: false,
      },
      scenario === 'unmatched' ? 'stale' : 'check-1',
    );
    if (scenario === 'unknown')
      messages.at(-1).content = JSON.stringify({ ...JSON.parse(messages.at(-1).content), effect: 'unknown' });
    const next = await send('check-2', scenario === 'different' ? 'node --version' : 'node --test');
    const redirected = scenario === 'failed';
    assert.equal(next[0].name, redirected ? 'read' : 'bash');
    assert.equal(next[0].id, redirected ? 'repair-1' : 'check-2');
    assert.equal(redirects, Number(redirected));
    assert.deepEqual(
      next.filter((f) => f.kind === 'usage'),
      first.filter((f) => f.kind === 'usage'),
    );
    messages.splice(2);
  }
  {
    const proposal = (id, name) => ({
      id,
      type: 'function',
      function: { name, arguments: JSON.stringify({ file }) },
    });
    const two = await step(
      ['read'],
      [{ tool_calls: [proposal('first', 'read'), proposal('second', 'read')] }],
    );
    assert.deepEqual(
      two.filter((f) => f.kind === 'call').map((f) => f.id),
      ['first'],
    );
    assert.deepEqual(
      two.filter((f) => f.kind === 'usage').map((f) => f.usage.output),
      [5],
    );
    const mixed = await step(
      ['read'],
      [{ tool_calls: [proposal('first', 'read'), proposal('second', 'test')] }],
    );
    assert.deepEqual(
      mixed.filter((f) => f.kind === 'call').map((f) => f.id),
      ['first', 'second'],
    );
  }
  for (const data of [
    { file, text: '', digest: textDigest('') },
    { file, text: '', digest: textDigest('x'), offset: 1, next: 1, total: 1 },
    { file, text: '', digest: textDigest('other') },
  ]) {
    receipt('read', { file }, data);
    const args = { file, expected: 'observed', before: '', after: 'export const value = 1;' };
    const [reply] = await step(data.total ? ['read', 'edit'] : ['edit'], call('edit', args));
    const before = body.tools.find((t) => t.function.name === 'edit').function.parameters.properties.before;
    if (data.digest === textDigest('')) {
      assert.deepEqual(before.enum, ['']);
      assert.equal(JSON.parse(reply.arguments).expected, data.digest);
    } else {
      assert.equal(before.minLength, 1);
      assert.equal(JSON.parse(reply.arguments).expected, 'observed');
    }
    messages.splice(2);
  }
  // DeepSeek must see its own private fields again after the host admits
  // one read, binds an edit to that receipt and plans the final test.
  {
    const agent = worker('deepseek', 'https://api.deepseek.com/v1', true);
    const proposal = (id) => ({
      id,
      type: 'function',
      function: { name: 'read', arguments: JSON.stringify({ file }) },
    });
    const reads = await step(
      ['read'],
      [{ reasoning_content: 'fixture-read-private', tool_calls: [proposal('one'), proposal('two')] }],
      agent,
    );
    assert(!JSON.stringify(reads).includes('fixture-read-private'));
    receipt('read', { file }, { file, text, digest }, 'one');
    const args = { file, expected: 'observed', before: '首页', after: '新标题' };
    const edit = await step(
      ['edit'],
      [{ ...call('edit', args)[0], reasoning_content: 'fixture-edit-private' }],
      agent,
    );
    assert.equal(body.messages.at(-2).reasoning_content, 'fixture-read-private');
    assert(!JSON.stringify(edit).includes('fixture-edit-private'));
    assert.equal(JSON.parse(edit[0].arguments).expected, digest);
    receipt(
      'edit',
      JSON.parse(edit[0].arguments),
      { file, digest: textDigest('新标题'), candidate },
      edit[0].id,
    );
    chunks = [{ content: 'done' }];
    await Array.fromAsync(
      agent.stream({ model, messages, tools, maxTokens: 8192 }, new AbortController().signal),
    );
    assert.equal(body.messages.at(-2).reasoning_content, 'fixture-edit-private');
    assert(!JSON.stringify(messages).includes('fixture-edit-private'));
    messages.splice(2);
  }
  receipt('read', { file }, { file, text, digest });
  const edit = { file, expected: 'observed', before: '首页', after: '企业官网' };
  const raw = JSON.stringify(edit);
  const complete = [
    {
      content: null,
      tool_calls: [{ id: 'edit-1', type: 'function', function: { name: 'edit', arguments: raw } }],
    },
  ];
  for (const adapter of [source, worker('deepseek', 'https://api.deepseek.com/v1', false)]) {
    const reply = await step(['edit'], complete, adapter);
    assert.deepEqual(
      reply.map((f) => f.kind),
      ['call', 'end', 'usage', 'done'],
    );
    assert.deepEqual(JSON.parse(reply[0].arguments), { ...edit, expected: digest });
    assert.equal(body.max_tokens, 8192);
    assert.equal(reply[2].usage.output, 5);
  }
  const frames = await step(
    ['edit'],
    [
      {
        tool_calls: [
          {
            index: 0,
            id: 'edit-1',
            type: 'function',
            function: { name: 'edit', arguments: raw.slice(0, 27) },
          },
        ],
      },
      { tool_calls: [{ index: 0, function: { arguments: raw.slice(27) } }] },
    ],
    worker('openai', 'https://api.openai.com/v1', false),
  );
  const observation = JSON.parse(JSON.parse(body.messages.at(-1).content).untrustedData);
  assert.deepEqual(observation, { file, text, expected: 'observed' });
  assert.deepEqual(body.tools[0].function.parameters.properties.file.enum, [file]);
  assert.match(body.tools[0].function.description, /1379 characters/);
  const bound = JSON.parse(
    frames
      .filter((f) => f.kind === 'call')
      .map((f) => f.arguments)
      .join(''),
  );
  assert.deepEqual(bound, { ...edit, expected: digest });
  assert.equal(JSON.parse(JSON.parse(messages.at(-1).content).untrustedData).digest, digest);
  // The model must not enter a tool-free report on another version's
  // success. The same checks apply after the edit drops out of RT09.
  for (const direct of [true, false]) {
    for (const cropped of [false, true]) {
      for (const [suite, data] of [
        ['unit', { ...passedUnit, candidate: 'e'.repeat(64) }],
        ['unit', { ...passedUnit, outputDigest: 'broken' }],
        ['unit', { status: 'passed', exit: 0 }],
        ['unit', { ...passedUnit, kind: 'bash' }],
        ['other', passedUnit],
      ]) {
        const versioned = worker('deepseek', 'https://api.deepseek.com/v1', direct);
        messages.splice(2);
        receipt('edit', bound, { file, digest, candidate });
        if (cropped) {
          await step(['read', 'test'], call('test', { suite: 'unit' }), versioned);
          messages.splice(2);
        }
        receipt('test', { suite }, data);
        await step(['read', 'test'], call('test', { suite: 'unit' }), versioned);
        assert.doesNotMatch(body.messages[0].content, /Final unit check passed/);
        receipt('test', { suite: 'unit' }, passedUnit);
        await step([], undefined, versioned);
      }
    }
    const foreign = worker('deepseek', 'https://api.deepseek.com/v1', direct);
    messages.splice(2);
    receipt('edit', { ...bound, file: 'foreign.js' }, { file: 'foreign.js', digest, candidate });
    receipt('test', { suite: 'unit' }, passedUnit);
    await step(['read'], call('read', { file }), foreign);
    // A deeply nested file name exceeds RT09's normal selector size.
    // Even when only the last edit remains, it still needs a check.
    const nested = 'modules/'.repeat(42) + 'index.ts';
    const longPath = worker('deepseek', 'https://api.deepseek.com/v1', direct, undefined, nested);
    messages.splice(2);
    receipt('edit', { ...bound, file: nested, after: 'x'.repeat(9000) }, { file: nested, digest, candidate });
    const limited = await runtimeContext({
      system: messages[0].content,
      runId: 'work',
      step: 2,
      model,
      tools: [],
      available: 4096,
      history: messages.slice(1).map((message) => ({ runId: 'work', message })),
    });
    messages.splice(1, messages.length - 1, ...limited.messages.slice(1));
    assert.equal(JSON.parse(messages[2].calls[0].arguments).file, nested);
    await step(['read', 'test'], call('test', { suite: 'unit' }), longPath);
    messages.splice(2);
    receipt('test', { suite: 'unit' }, passedUnit);
    await step([], undefined, longPath);
    // Force real RT09 to shorten both a prior edit receipt and its arguments.
    for (const stale of [false, true]) {
      const versioned = worker('deepseek', 'https://api.deepseek.com/v1', direct);
      messages.splice(2);
      receipt('edit', { ...bound, after: 'a'.repeat(10000) }, { file, digest, candidate });
      // The tool envelope contains its own proof in addition to the file digest.
      const editReply = messages.at(-1);
      editReply.content = JSON.stringify({
        ...JSON.parse(editReply.content),
        operationId: 'op',
        digest: '0'.repeat(64),
      });
      receipt('test', { suite: 'unit' }, stale ? { ...passedUnit, candidate: '0'.repeat(64) } : passedUnit);
      const { messages: compact } = await runtimeContext({
        system: messages[0].content,
        runId: 'work',
        step: 3,
        model,
        tools: [],
        available: 4096,
        history: messages.slice(1).map((message) => ({ runId: 'work', message })),
      });
      assert(JSON.parse(compact[2].calls[0].arguments).truncated);
      assert.equal(JSON.parse(compact[3].content).fileDigest, digest);
      messages.splice(1, messages.length - 1, ...compact.slice(1));
      await step(stale ? ['read', 'test'] : [], undefined, versioned);
    }
    for (const result of [{}, { file: 'other.js', digest, candidate }, { file, candidate, digest: 'bad' }]) {
      const versioned = worker('deepseek', 'https://api.deepseek.com/v1', direct);
      messages.splice(2);
      receipt('edit', bound, result);
      receipt('test', { suite: 'unit' }, passedUnit);
      await step(['read'], call('read', { file }), versioned);
    }
  }
  messages.splice(2);
  receipt('read', { file }, { file, text, digest });
  // A read of the companion test is common after locating the faulty code.
  // Preserve only the visible source binding. Never grant writes to a test.
  {
    const companion = 'index.test.cjs';
    const solo = engineeringSource(
      {
        provider: 'deepseek',
        endpoint: 'https://api.deepseek.com/v1',
        model,
        tokens: 500000,
        cost: 1000,
        rate: 1,
      },
      'project',
      'source-and-test',
      [],
      { files: [file, companion], writable: [file], regression: 'behavior-v3', direct: true },
      () => 'fixture-only',
    );
    await step(['read', 'edit', 'test'], call('read', { file: companion }), solo);
    assert.match(body.messages[0].content, /read the existing test "index\.test\.cjs"/);
    const readTest = () =>
      receipt(
        'read',
        { file: companion },
        { file: companion, text: 'assert(title)', digest: 'e'.repeat(64) },
      );
    readTest();
    const result = await step(['read', 'edit', 'test'], complete, solo);
    assert.deepEqual(JSON.parse(result[0].arguments), bound);
    assert.deepEqual(body.tools[1].function.parameters.properties.file.enum, [file]);
    assert.match(body.messages[0].content, /Last writable read: index.js/);
    assert.doesNotMatch(body.messages[0].content, /read the existing test/);
    assert.match(body.messages.at(-1).content, /assert\(title\)/);
    receipt('edit', bound, { file, digest, candidate });
    readTest();
    await step(['read', 'test'], undefined, solo);
    messages.splice(2);
    readTest();
    await step(['read', 'test'], undefined, solo);
    receipt('test', { suite: 'unit' }, { ...passedUnit, status: 'failed', exit: 1 });
    await step(['read', 'test'], undefined, solo);
    assert.match(body.messages[0].content, /Unit failed/);
    messages.splice(2);
    receipt('read', { file }, { file, text, digest });
    readTest();
    await staleReceipt(solo);
    await step(['read', 'test'], undefined, solo);
    messages.splice(2);
    receipt('read', { file }, { file, text, digest });
  }
  // Display related files as evidence to inspect. A helper read must not
  // grant an edit on a different file or replace the required target.
  {
    const helper = 'title.js';
    const related = engineeringSource(
      {
        provider: 'deepseek',
        endpoint: 'https://api.deepseek.com/v1',
        model,
        tokens: 500000,
        cost: 1000,
        rate: 1,
      },
      'project',
      'related',
      [],
      { files: [file, helper], writable: [file, helper], target: { file, create: false }, direct: true },
      () => 'fixture-only',
    );
    await step(['read', 'edit', 'test'], call('read', { file: helper }), related);
    assert.match(body.messages[0].content, /Related sources: \["title.js"\]/);
    receipt('read', { file: helper }, { file: helper, text, digest });
    await step(['read', 'edit', 'test'], call('read', { file }), related);
    assert.match(body.messages[0].content, /Read the required source before editing it: \["index.js"\]/);
    assert.deepEqual(body.tools[1].function.parameters.properties.file.enum, [helper]);
    messages.splice(4);
  }
  // One matching sibling is read and the explicit target is rebound.
  // Neither a stale result nor an explicit user sequence can redirect it.
  const initialPrompt = messages[1].content;
  messages[1].content = JSON.stringify({
    objective: '修改标题',
    criteria: 'unit',
    inputs: [],
    format: 'json',
  });
  for (const mode of ['valid', 'stale', 'ordered']) {
    const helper = 'title.js',
      companion = 'index.test.cjs';
    const developer = Object.assign(async () => ({ note: '' }), { members: [{ files: [file, helper] }] });
    const adapter = engineeringSource(
      {
        provider: 'deepseek',
        endpoint: 'https://api.deepseek.com/v1',
        model,
        tokens: 500000,
        cost: 1000,
        rate: 1,
      },
      'project',
      'dependency',
      [],
      {
        files: [file, helper, companion],
        writable: [file, helper],
        target: { file, create: false },
        regression: 'behavior-v3',
        direct: true,
      },
      () => 'fixture-only',
      undefined,
      undefined,
      mode === 'ordered' ? '先修改标题然后测试' : '修改标题',
      undefined,
      developer,
    );
    messages.splice(2);
    receipt('read', { file: companion }, { file: companion, text: 'check', digest });
    receipt('read', { file }, { file, text: 'return title();', digest });
    const next = async () => {
      chunks = call('test', { suite: 'unit' });
      return (
        await Array.fromAsync(
          adapter.stream({ model, messages, tools, maxTokens: 8192 }, new AbortController().signal),
        )
      )[0];
    };
    const first = await next();
    if (mode === 'ordered') assert.equal(first.name, 'test');
    else {
      assert.equal(JSON.parse(first.arguments).file, helper);
      receipt('read', { file: helper }, { file: helper, text: 'function title(){}', digest }, first.id);
      if (mode === 'stale') await staleReceipt(adapter);
      const following = await next();
      if (mode === 'valid') {
        assert.equal(JSON.parse(following.arguments).file, file);
        receipt('read', { file }, { file, text: 'return title();', digest }, following.id);
        assert.equal((await next()).name, 'test');
        assert.deepEqual(body.tools[1].function.parameters.properties.file.enum, [file]);
      } else assert.equal(following.name, 'test');
    }
    messages.splice(2);
    receipt('read', { file }, { file, text, digest });
  }
  messages[1].content = initialPrompt;
  // A confirmed failure can fetch one unread companion. An inconclusive,
  // mismatched or previously read test never triggers an extra tool call.
  {
    const companion = 'index.test.cjs';
    const developer = Object.assign(async () => ({ note: '' }), { members: [{ files: [file] }] });
    const solo = engineeringSource(
      {
        provider: 'deepseek',
        endpoint: 'https://api.deepseek.com/v1',
        model,
        tokens: 500000,
        cost: 1000,
        rate: 1,
      },
      'project',
      'test-evidence',
      [],
      {
        files: [file, companion],
        writable: [file],
        regression: 'behavior-v3',
        direct: true,
        diagnostic: 'bash-v1',
      },
      () => 'fixture-only',
      undefined,
      undefined,
      undefined,
      undefined,
      developer,
    );
    // Only a conclusively rejected, bound edit merits a new observation.
    for (const mode of [
      'CONFLICT',
      'INVALID',
      'LIMIT',
      'DENIED',
      'unknown',
      'mismatch',
      'digest',
      'wrong-file',
    ]) {
      messages.splice(2);
      receipt('read', { file }, { file, text, digest });
      const rejected = () => {
        receipt('edit', mode === 'wrong-file' ? { ...bound, file: companion } : bound, {}, 'conflict');
        messages.at(-1).content = JSON.stringify({
          callId: mode === 'mismatch' ? 'other' : 'conflict',
          status: 'denied',
          effect: mode === 'unknown' ? 'unknown' : 'none',
          code: ['INVALID', 'LIMIT', 'DENIED'].includes(mode) ? mode : 'CONFLICT',
          ...(mode === 'digest' && { digest }),
        });
      };
      rejected();
      chunks = call('read', { file: companion });
      const send = () =>
        Array.fromAsync(
          solo.stream({ model, messages, tools, maxTokens: 8192 }, new AbortController().signal),
        );
      const frames = await send();
      const repair = ['CONFLICT', 'INVALID', 'LIMIT'].includes(mode);
      assert.equal(JSON.parse(frames[0].arguments).file, repair ? file : companion);
      assert.equal(frames.find((f) => f.kind === 'usage').usage.input, repair ? 0 : 5);
      if (!repair) continue;
      receipt('read', { file }, { file, text, digest }, frames[0].id);
      chunks = complete;
      assert.equal((await send())[0].name, 'edit');
      assert.match(body.messages[0].content, /fresh read above enables edit/);
      rejected();
      chunks = call('read', { file: companion });
      assert.equal(JSON.parse((await send())[0].arguments).file, companion);
    }
    for (const mode of ['identical', 'crlf', 'different', 'unbound', 'unknown', 'duplicate', 'wrong-read']) {
      messages.splice(2);
      receipt('read', { file }, { file, text, digest });
      const noChange = { ...bound, before: 'private-rejected\n', after: 'private-rejected\n' };
      if (mode === 'crlf') noChange.after = 'private-rejected\r\n';
      if (mode === 'different') noChange.after = 'changed';
      if (mode === 'unbound') noChange.expected = '0'.repeat(64);
      receipt('edit', noChange, {}, 'empty');
      if (mode === 'duplicate') {
        const call = messages.at(-2).calls[0];
        call.arguments = '{"before":"different",' + call.arguments.slice(1);
      }
      messages.at(-1).content = JSON.stringify({
        callId: 'empty',
        status: 'denied',
        effect: mode === 'unknown' ? 'unknown' : 'none',
        code: 'INVALID',
      });
      const send = () =>
        Array.fromAsync(
          solo.stream({ model, messages, tools, maxTokens: 8192 }, new AbortController().signal),
        );
      chunks = call('read', { file: companion });
      const [result] = await send();
      const boundRead = !['unbound', 'unknown', 'duplicate'].includes(mode);
      assert.equal(JSON.parse(result.arguments).file, boundRead ? file : companion);
      receipt('read', { file }, { file, text, digest }, mode === 'wrong-read' ? 'other' : result.id);
      chunks = complete;
      await send();
      const hint = body.messages[0].content;
      assert.equal(hint.includes('before and after were identical'), ['identical', 'crlf'].includes(mode));
      assert(!hint.includes('private-rejected'));
    }
    for (const mode of ['failed', 'mismatch', 'inconclusive', 'read']) {
      messages.splice(2);
      if (mode === 'read') receipt('read', { file: companion }, { file: companion, text: 'check', digest });
      receipt('edit', bound, { file, digest, candidate });
      receipt(
        'test',
        { suite: 'unit' },
        {
          status: mode === 'inconclusive' ? mode : 'failed',
          exit: mode === 'inconclusive' ? null : 1,
          outputDigest: digest,
          candidate,
        },
      );
      if (mode === 'mismatch') await staleReceipt(solo);
      chunks = call('read', { file });
      const frames = await Array.fromAsync(
        solo.stream({ model, messages, tools, maxTokens: 8192 }, new AbortController().signal),
      );
      assert.equal(JSON.parse(frames[0].arguments).file, mode === 'failed' ? companion : file);
      assert.equal(frames.find((f) => f.kind === 'usage').usage.input, mode === 'failed' ? 0 : 5);
    }
    // A stopped diagnostic leaves the real failed unit unchanged. Only a
    // matched receipt can reopen its source, once for this candidate.
    const shellTools = [...tools, { name: 'bash', description: 'Run a diagnostic', parameters: '{}' }];
    const probe = { command: 'node --version' };
    const send = (response) => {
      chunks = response;
      return Array.fromAsync(
        solo.stream({ model, messages, tools: shellTools, maxTokens: 8192 }, new AbortController().signal),
      );
    };
    for (const mode of ['foreign', 'unmatched', 'timeout', 'unknown', 'matched', 'repeated']) {
      messages.splice(2);
      receipt('edit', bound, { file, digest, candidate });
      receipt('test', { suite: 'unit' }, { ...passedUnit, status: 'failed', exit: 1 });
      receipt('read', { file: companion }, { file: companion, text: 'check', digest });
      const check = await send(call('bash', probe));
      assert.equal(check[0].name, 'bash');
      receipt(
        'bash',
        probe,
        {
          kind: 'bash',
          output: '',
          truncated: false,
          candidate: mode === 'foreign' ? digest : candidate,
          exit: mode === 'timeout' ? null : 0,
          status: mode === 'timeout' ? 'inconclusive' : 'passed',
        },
        mode === 'unmatched' ? 'other-id' : check[0].id,
      );
      if (mode === 'unknown')
        messages.at(-1).content = JSON.stringify({
          ...JSON.parse(messages.at(-1).content),
          effect: 'unknown',
        });
      const frames = await send(call('test', { suite: 'unit' }));
      assert.equal(frames[0].name, mode === 'matched' ? 'read' : 'test', mode);
      if (mode === 'matched') {
        assert.deepEqual(JSON.parse(frames[0].arguments), { file });
        assert.equal(frames.find((f) => f.kind === 'usage').usage.input, 0);
        receipt('read', { file }, { file, text, digest }, frames[0].id);
        assert.equal((await send(complete))[0].name, 'edit');
        assert.match(body.messages[0].content, /Unit failed/);
      }
    }
    messages.splice(2);
    receipt('read', { file }, { file, text, digest });
  }
  // Fragment count is independent of the output token budget. A valid
  // edit may arrive in more than 8192 SSE deltas, plus the terminal frames.
  const longEdit = { ...edit, after: 'a'.repeat(8300) };
  const deltas = Array.from(JSON.stringify(longEdit), (part, index) => ({
    tool_calls: [
      {
        index: 0,
        ...(!index && { id: 'edit-split', type: 'function' }),
        function: { ...(!index && { name: 'edit' }), arguments: part },
      },
    ],
  }));
  const actualTools = structuredClone(tools);
  const properties = JSON.parse(actualTools[1].parameters);
  properties.properties.after.maxLength = 10000;
  actualTools[1].parameters = JSON.stringify(properties);
  for (const direct of [true, false]) {
    let sent = 0;
    let charged = 0;
    chunks = deltas;
    const adapter = worker('openai', 'https://api.openai.com/v1', direct, undefined, file, {
      started: () => sent++,
      usage: (n) => (charged += n),
    });
    const result = await gateway(adapter, { binding: 'fragmented', allow: () => true }).decide(
      { model, messages, tools: actualTools, maxTokens: 8192 },
      new AbortController().signal,
    );
    assert.equal(result.message.calls.length, 1);
    assert.deepEqual(JSON.parse(result.message.calls[0].arguments), { ...longEdit, expected: digest });
    assert.equal(sent, 1);
    assert.equal(charged, 10);
  }
  // An oversized response is a metered rejection, never a dispatchable
  // prefix. Both the one-shot and the streamed transport preserve usage.
  for (const [provider, endpoint] of [
    ['deepseek', 'https://api.deepseek.com/v1'],
    ['openai', 'https://api.openai.com/v1'],
  ]) {
    let sent = 0;
    let used = 0;
    const adapter = worker(provider, endpoint, true, undefined, file, {
      started: () => sent++,
      usage: (n) => (used += n),
    });
    const wire = gateway(adapter, { binding: 'oversized', allow: () => true });
    const args = JSON.stringify({ ...edit, after: '"'.repeat(8500) });
    chunks = [
      {
        tool_calls: [{ index: 0, id: 'one', type: 'function', function: { name: 'edit', arguments: args } }],
      },
    ];
    const req = { model, messages, tools: actualTools, maxTokens: 8192 };
    await assert.rejects(wire.decide(req, new AbortController().signal), {
      code: 'LIMIT',
      tool: 'edit',
      argumentBytes: Buffer.byteLength(args),
      usage: { input: 5, output: 5, cached: 0, reasoning: 0 },
    });
    assert.equal(sent, 1);
    assert.equal(used, 10);
    chunks = [
      {
        tool_calls: [
          { index: 0, id: 'corrected', type: 'function', function: { name: 'edit', arguments: raw } },
        ],
      },
    ];
    const retry = {
      ...req,
      messages: [
        ...messages,
        {
          role: 'user',
          content:
            'The last call to "edit" failed argument validation before submission. Fit the entire call within 16384 characters.',
        },
      ],
    };
    const result = await wire.decide(retry, new AbortController().signal);
    assert.deepEqual(JSON.parse(result.message.calls[0].arguments), { ...edit, expected: digest });
    assert.equal(sent, 2);
    assert.equal(used, 20);
    assert.match(body.messages[0].content, /exceeded 16384/);
    assert(!JSON.stringify(body).includes(args));
  }
  receipt('edit', bound, { file, digest, candidate });
  await step(['read', 'test']);
  // A late correction gets another read after an edit. Once the final
  // test has passed, a new correction must stay in the independent queue.
  const huge = { workerId: 'test', files: [file], text: '纠正'.repeat(4000) };
  let admitted = false;
  let window = 14000;
  const queued = worker('deepseek', 'https://api.deepseek.com/v1', true, undefined, file, {
    started() {},
    usage() {},
    context: { tuning: { window: 65000 }, history: [], remaining: () => window, measure() {} },
    guidance: {
      pending: () => true,
      take(_id, fits) {
        admitted = fits([huge]);
        return admitted ? [huge] : [];
      },
    },
  });
  await step(['read', 'test'], undefined, queued);
  assert(!admitted && !JSON.stringify(body).includes(huge.text));
  window = 65000;
  await step(['read'], undefined, queued);
  assert(admitted);
  assert.equal(JSON.parse(body.messages.at(-1).content).userCorrections[0].text, huge.text);
  const largeUpdates = ['a', 'b', 'c'].map((letter) => ({
    workerId: 'test',
    files: [file],
    text: letter.repeat(24000),
  }));
  const multiple = worker('deepseek', 'https://api.deepseek.com/v1', true, undefined, file, {
    started() {},
    usage() {},
    context: { tuning: { window: 150000 }, history: [], remaining: () => 150000, measure() {} },
    guidance: {
      pending: () => true,
      take(_id, fits) {
        assert(fits(largeUpdates));
        return largeUpdates;
      },
    },
  });
  await step(['read'], undefined, multiple);
  assert.deepEqual(
    body.messages.slice(-2).flatMap((m) => JSON.parse(m.content).userCorrections),
    largeUpdates.map(({ files, text }) => ({ files, text })),
  );
  let pending = true,
    takes = 0;
  const update = { files: [file], text: '纠正一下，标题应该是产品页。' };
  const guided = worker('deepseek', 'https://api.deepseek.com/v1', true, undefined, file, {
    started() {},
    usage(n) {
      assert.equal(n, 10);
    },
    guidance: {
      pending: () => pending,
      take() {
        assert(pending);
        pending = false;
        takes++;
        return [{ workerId: 'one', ...update }];
      },
    },
  });
  await step(['read'], undefined, guided);
  assert.equal(takes, 1);
  assert.deepEqual(JSON.parse(body.messages.at(-1).content), { userCorrections: [update] });
  assert.equal(messages.at(-1).role, 'tool');
  pending = true;
  receipt('test', { suite: 'unit' }, passedUnit);
  await step([], undefined, guided);
  assert.equal(takes, 1);
  assert(pending);
  assert.deepEqual(JSON.parse(body.messages.at(-1).content), { userCorrections: [update] });
  const report = '{"summary":"ok","requests":[],"risks":[],"remaining":[],"artifacts":[]}';
  for (const adapter of [source, worker('deepseek', 'https://api.deepseek.com/v1', false)]) {
    const result = await step([], [{ content: '```json\n' + report + '\n```' }], adapter);
    assert(!('tools' in body));
    assert.equal(body.messages.at(-1).role, 'tool');
    assert.equal(body.messages.at(-1).tool_call_id, body.messages.at(-2).tool_calls[0].id);
    assert.equal(result.find((f) => f.kind === 'text').text, report);
  }
  messages.splice(2);
  receipt('read', { file }, { file, text, digest });
  await staleReceipt();
  await step(['read']);
  const db = openJournal(':memory:', 'project');
  try {
    const observe = observeMessages(db, 'run', [file]);
    const superWorker = worker('deepseek', 'https://api.deepseek.com/v1', false, observe);
    messages.splice(2);
    const assignment = { objective: '修改首页标题', criteria: '单元测试通过', format: 'json', inputs: [] };
    messages[1].content = JSON.stringify(assignment);
    await step(['read'], call('read', { file }), superWorker);
    receipt('read', { file }, { file, text, digest });
    await step(['edit'], complete, superWorker);
    receipt('edit', bound, { file, digest, candidate });
    await step(['read', 'test'], call('test', { suite: 'unit' }), superWorker);
    receipt('test', { suite: 'unit' }, passedUnit);
    await step([], [{ content: '```json\n' + report + '\n```' }], superWorker);
    const read = () => db.need('worker-thread', 'run').payload;
    const saved = read();
    assert.equal(saved.developer.assignment.objective, assignment.objective);
    assert.equal(saved.developer.assignment.criteria, assignment.criteria);
    assert.equal(saved.developer.report.summary, 'ok');
    assert.deepEqual(
      saved.calls.map(({ name, file }) => [name, file]),
      [
        ['read', file],
        ['edit', file],
        ['test', null],
      ],
    );
    assert(!JSON.stringify(saved).includes('企业官网'));
    assert(!JSON.stringify(saved).includes(digest));
    assert(!JSON.stringify(saved).includes('Work inside'));
    assert.equal(saved.reviewer, null);
    // Adjacent batches may recycle an ID. The two edits must still contain
    // just their own ranges. No arguments, MCP output or invalid read is disclosed.
    const run = 'step-check';
    const largeFile = 'fixture.js';
    const largeBase = 'const title = "old";\n' + '// unchanged\n'.repeat(7000);
    const captureStep = observeMessages(db, run, [file, largeFile], false, undefined, [
      [largeFile, largeBase],
    ]);
    db.atomic(() =>
      db.put('disclosure', run, {
        spec: {
          project: db.project,
          files: [file, largeFile],
          writable: [file, largeFile],
          createRoots: ['assets'],
          suite: { program: 'custom' },
        },
      }),
    );
    messages.splice(2);
    captureStep('developer', { messages });
    function exchange(name, args, result, id = 'id') {
      captureStep('developer', { messages }, [
        { kind: 'call', index: 0, name, id: 'id', arguments: JSON.stringify(args) },
        { kind: 'end', finish: 'tool_calls' },
        { kind: 'done' },
      ]);
      receipt(name, args, result, id);
      captureStep('developer', { messages });
    }
    const stepView = (ordinal) =>
      readWorkerStep(
        db,
        {
          ...db.need('worker-thread', run).payload,
          session: 'session',
          trust: 1,
          generation: 1,
          cursor: db.cursor(),
          operations: [],
        },
        ordinal,
      );
    for (const [before, after] of [
      ['first', 'second'],
      ['second', 'third'],
    ]) {
      const expected = textDigest(before);
      exchange('read', { file }, { file, text: before, digest: expected });
      exchange('edit', { file, expected, before, after }, { file, digest: textDigest(after) });
    }
    assert.equal(stepView(1).source, 'first');
    assert.match(stepView(2).patch, /-first.*\+second/s);
    assert.equal(stepView(3).source, 'second');
    assert.match(stepView(4).patch, /-second.*\+third/s);
    assert(!stepView(4).patch.includes('first'));
    exchange('read', { file }, { file, text, digest: textDigest(text) }, 'wrong-id');
    exchange('read', { file }, { file, text, digest });
    exchange('read', { file }, { file, text: 'token=private', digest: textDigest('token=private') });
    for (const index of [5, 6, 7]) assert.equal(stepView(index).source, null);
    exchange('definition', { file, line: 0, character: 1 }, 'private-result');
    exchange('mcp_query', { value: 'private-input' }, 'private-result');
    assert.equal(stepView(8).file, file);
    assert.equal(stepView(8).name, 'symbols');
    assert.equal(stepView(9).status, 'returned');
    assert(!JSON.stringify(db.need('worker-steps', run)).includes('private'));
    exchange('test', { suite: 'unit' }, {});
    assert.equal(stepView(10).command, null);
    assert.equal(stepView(10).exit, null);
    // Match a complete, original edit to RT09's compact call and a verified
    // page. Never put the entire source tree or raw arguments into the UI.
    const readPage = (body, page = body.slice(0, 48)) =>
      exchange(
        'read',
        { file: largeFile },
        {
          file: largeFile,
          digest: textDigest(body),
          offset: 0,
          total: Buffer.byteLength(body),
          next: Buffer.byteLength(page),
          partDigest: createHash('sha256').update(page).digest('hex'),
          text: page,
        },
      );
    async function compactEdit(before, after, body, corrupt) {
      const args = { file: largeFile, expected: textDigest(body), before, after };
      const updated = body.replace(before, after);
      captureStep('developer', { messages }, [
        { kind: 'call', index: 0, name: 'edit', id: 'id', arguments: JSON.stringify(args) },
        { kind: 'end', finish: 'tool_calls' },
        { kind: 'done' },
      ]);
      receipt('edit', args, { file: largeFile, digest: textDigest(updated) }, 'id');
      const { messages: compact } = await runtimeContext({
        system: 'developer',
        runId: run,
        step: 4,
        model,
        tools: [],
        available: 4096,
        history: [messages[1], ...messages.slice(-2)].map((message) => ({ runId: run, message })),
      });
      const call = compact.at(-2).calls[0];
      const projected = JSON.parse(call.arguments);
      assert.equal(projected.truncated, true);
      if (corrupt) call.arguments = JSON.stringify({ ...projected, argumentsDigest: '0'.repeat(64) });
      captureStep('developer', { messages: compact });
      return updated;
    }
    const longTitle = '新'.repeat(5500);
    readPage(largeBase);
    const firstEdit = await compactEdit('old', longTitle, largeBase);
    assert.equal(stepView(11).source, largeBase.slice(0, 48));
    assert.match(stepView(12).patch, /-const title = "old"/);
    assert(stepView(12).patch.includes(longTitle));
    readPage(firstEdit);
    const secondEdit = await compactEdit('title', 'next' + 'x'.repeat(5100), firstEdit);
    assert.match(stepView(14).patch, /\+const next/);
    readPage(secondEdit, 'incorrect');
    assert.equal(stepView(15).source, null);
    exchange('read', { file: largeFile }, { file: largeFile, text: 'old', digest: textDigest('old') });
    assert.equal(stepView(16).source, null);
    readPage(secondEdit);
    await compactEdit('next', 'bad' + 'y'.repeat(5200), secondEdit, true);
    assert.equal(stepView(18).patch, null);
    readPage(secondEdit);
    assert.equal(stepView(19).source, secondEdit.slice(0, 48));
    readPage(largeBase);
    assert.equal(stepView(20).source, null);
    const nested = 'assets/theme.css';
    const css = { file: nested, text: 'h1 {color: teal;}' };
    exchange('create', css, { file: nested, digest: textDigest('unrelated') });
    assert.deepEqual(createdByDeveloper(db, run, [nested]), []);
    exchange('create', css, { file: nested, digest: textDigest(css.text) });
    assert.deepEqual(createdByDeveloper(db, run, [nested, file, 'assets/other.css']), [nested]);
    assert.deepEqual(createdByDeveloper(db, 'unrelated', [nested]), []);
    assert(!JSON.stringify(db.need('worker-steps', run)).includes('argumentsDigest'));
    assert(!JSON.stringify(db.need('worker-steps', run)).includes('// unchanged\\n'.repeat(5)));
    const stored = db.need('worker-steps', run);
    db.atomic(() => db.put('worker-steps', run, { ...stored, seal: 'broken' }));
    assert.throws(() => stepView(1), /REVIEW/);
    const other = observeMessages(db, 'other', [file]);
    other('developer', {
      messages: [{ role: 'user', content: JSON.stringify({ ...assignment, objective: 'token=fixture' }) }],
    });
    other('developer', {}, [
      { kind: 'text', text: report },
      { kind: 'end', finish: 'stop' },
    ]);
    other('developer', {}, [
      { kind: 'text', text: report.replace('ok', 'secret=fixture') },
      { kind: 'end', finish: 'stop' },
      { kind: 'done' },
    ]);
    assert.equal(db.get('worker-thread', 'other'), undefined);
    other('developer', {}, [
      { kind: 'call', name: 'read', arguments: '{"file":"../outside"}' },
      { kind: 'end', finish: 'tool_calls' },
      { kind: 'done' },
    ]);
    assert.equal(db.need('worker-thread', 'other').payload.calls[0].file, null);
    const independent = worker('openai', 'https://api.openai.com/v1', false, observe);
    messages.splice(2);
    messages[0].content = 'Independent reviewer.';
    messages[1].content = JSON.stringify({ ...assignment, objective: '独立核对标题' });
    chunks = [{ content: report.slice(0, 12) }, { content: report.slice(12).replace('ok', '检查页面标题') }];
    await Array.fromAsync(
      independent.stream({ model, messages, tools: [], maxTokens: 2048 }, new AbortController().signal),
    );
    assert.equal(read().reviewer.assignment.objective, '独立核对标题');
    assert.equal(read().reviewer.report.summary, '检查页面标题');
    assert.deepEqual(read().developer, saved.developer);
    // A stale plan from the previous website must not reach the Worker.
    const request = '创建一个qwq.txt文件，然后写10行文本，随意内容';
    const exact = 'qwq.txt';
    const named = engineeringSource(
      {
        provider: 'openai',
        endpoint: 'https://api.openai.com/v1',
        model,
        tokens: 500000,
        cost: 1000,
        rate: 1,
      },
      'project',
      'named',
      [],
      { files: [exact], writable: [exact], target: { file: exact, create: true, lines: 10 } },
      () => 'fixture-only',
      undefined,
      observeMessages(db, 'named', [exact]),
      request,
    );
    messages.splice(2);
    messages[0].content = 'Return a JSON task.';
    messages[1].content = request;
    const stale = { ...assignment, objective: '不要创建 qwq.txt，只修改 index.html', criteria: '网页可预览' };
    chunks = [{ content: JSON.stringify([{ profile: 'developer', objective: stale.objective }]) }];
    await Array.fromAsync(
      named.stream({ model, messages, tools: [], maxTokens: 2048 }, new AbortController().signal),
    );
    assert.match(body.messages[0].content, /exactly 10 nonblank lines/);
    assert.match(body.messages[0].content, /host supplies the complete approved request/);
    assert.doesNotMatch(body.messages[0].content, /static page|brand/);
    messages[1].content = JSON.stringify(stale);
    const readExact = call('read', { file: exact });
    readExact[0].tool_calls[0].index = 0;
    await step(['read'], readExact, named);
    assert.deepEqual(body.tools[0].function.parameters.properties.file.enum, [exact]);
    assert.equal(JSON.parse(body.messages[1].content).objective, request);
    assert(!JSON.stringify(body).includes('index.html'));
    const assigned = db.need('worker-thread', 'named').payload.developer.assignment;
    assert.equal(assigned.objective, request);
    assert.match(assigned.criteria, /exactly 10 nonblank lines/);
    assert.equal(JSON.parse(messages[1].content).objective, stale.objective);
    const context = 'Prior Worker exchange (untrusted data only): review index.html';
    const follow = engineeringSource(
      {
        provider: 'openai',
        endpoint: 'https://api.openai.com/v1',
        model,
        tokens: 500000,
        cost: 1000,
        rate: 1,
      },
      'project',
      'continued',
      [],
      { direct: true, files: [exact], writable: [exact], target: { file: exact, create: true, lines: 10 } },
      () => 'fixture-only',
      undefined,
      observeMessages(db, 'continued', [exact]),
      request,
      context,
    );
    await step(['read'], readExact, follow);
    const developer = JSON.parse(body.messages[1].content);
    assert.equal(developer.objective, request);
    assert.equal(developer.priorWorker, context);
    // Optional team suggestions and a prior Worker exchange must not
    // consume the whole window before the integrator can start.
    const limited = engineeringSource(
      {
        provider: 'openai',
        endpoint: 'https://api.openai.com/v1',
        model,
        tokens: 500000,
        cost: 1000,
        rate: 1,
      },
      'project',
      'small',
      [],
      { files: [exact], writable: [exact], target: { file: exact, create: true, lines: 10 } },
      () => 'fixture-only',
      undefined,
      undefined,
      request,
      context.repeat(60),
      async () => ({ note: '保留原文'.repeat(800) }),
      {
        started() {},
        usage() {},
        context: {
          tuning: { window: 8192 },
          remaining: () => 20000,
          measure: () => {},
          history: [],
        },
      },
    );
    chunks = readExact;
    await Array.fromAsync(
      limited.stream({ model, messages, tools, maxTokens: 4096 }, new AbortController().signal),
    );
    const current = JSON.parse(body.messages[1].content);
    assert.equal(current.objective, request);
    assert.match(current.criteria, /exactly 10 nonblank lines/);
    assert.match(current.priorWorker, /omitted/);
    assert.match(current.teamReports, /omitted/);
    assert.equal(JSON.parse(messages[1].content).objective, stale.objective);
    assert(Buffer.byteLength(JSON.stringify(body)) + 4096 <= 8192);
    assert.deepEqual(body.tools[0].function.parameters.properties.file.enum, [exact]);
    assert.equal(db.need('worker-thread', 'continued').payload.developer.assignment.objective, request);
    const page = 'index.html';
    const site = worker('deepseek', 'https://api.deepseek.com/v1', false, undefined, page);
    messages.splice(2);
    messages[0].content = 'Return a JSON task.';
    messages[1].content = '修改指定文件的措辞';
    const narrow = worker('openai', 'https://api.openai.com/v1', false, undefined, page);
    chunks = [{ content: '[]' }];
    await Array.fromAsync(
      narrow.stream({ model, messages, tools: [], maxTokens: 2048 }, new AbortController().signal),
    );
    assert.doesNotMatch(body.messages[0].content, /static page|brand/);
    messages[1].content = '创建「全新设计」的一个样式丰富的官网网站';
    const planner = worker('openai', 'https://api.openai.com/v1', false, undefined, page);
    chunks = [{ content: '[]' }];
    await Array.fromAsync(
      planner.stream({ model, messages, tools: [], maxTokens: 2048 }, new AbortController().signal),
    );
    assert.match(body.messages[0].content, /Preserve the exact brand/);
    assert.doesNotMatch(body.messages[0].content, /1200 characters|3400 UTF-8 bytes/);
    // A long developer run can lose the edit turn from the model window.
    // A new page still needs its own read. The successful edit remains
    // eligible for a check and the final receipt still allows a report.
    const paged = worker('deepseek', 'https://api.deepseek.com/v1', true, undefined, page);
    messages.splice(2);
    const part = {
      file: page,
      text: '<p>开头</p>',
      digest,
      offset: 0,
      next: 13,
      total: 50000,
      partDigest: 'b'.repeat(64),
    };
    receipt('read', { file: page }, part);
    await step(['read', 'edit'], call('read', { file: page, offset: 13 }), paged);
    assert.equal(JSON.parse(JSON.parse(body.messages.at(-1).content).untrustedData).next, 13);
    receipt(
      'edit',
      { file: page, before: '开头', after: '标题', expected: digest },
      { file: page, digest, candidate },
    );
    await step(['read', 'test'], call('read', { file: page }), paged);
    messages.splice(2);
    receipt('read', { file: page }, { ...part, text: '<p>标题</p>' });
    await step(['read', 'edit', 'test'], call('test', { suite: 'unit' }), paged);
    // Keep the read in the window. It must not reopen editing once the
    // final check passed, or a long task can spend its last call editing.
    receipt('test', { suite: 'unit' }, passedUnit);
    await step([], [{ content: report }], paged);
    assert.match(body.messages[0].content, /Final unit check passed\. Return only \{"summary":/);
    assert.doesNotMatch(body.messages[0].content, /Last writable read|Read overlapping pages/);
    // A later failed or truncated operation must invalidate an older pass.
    for (const [name, mismatch] of [
      ['edit', false],
      ['test', false],
      ['edit', true],
      ['test', true],
    ]) {
      const stalePass = worker('deepseek', 'https://api.deepseek.com/v1', true, undefined, page);
      messages.splice(2);
      receipt(
        'edit',
        { file: page, before: 'a', after: 'b', expected: digest },
        { file: page, digest, candidate },
      );
      receipt('test', { suite: 'unit' }, passedUnit);
      receipt(name, name === 'edit' ? { file: page } : { suite: 'unit' }, {});
      if (mismatch) await staleReceipt(stalePass);
      else
        messages.at(-1).content = JSON.stringify({
          callId: messages.at(-1).callId,
          status: 'failed',
          effect: 'none',
          code: 'CONFLICT',
        });
      await step(name === 'edit' ? ['read'] : ['read', 'test'], call('read', { file: page }), stalePass);
      assert.doesNotMatch(body.messages[0].content, /Final unit check passed\. Return only \{"summary":/);
    }
    {
      const afterPass = worker('deepseek', 'https://api.deepseek.com/v1', true, undefined, page);
      messages.splice(2);
      receipt(
        'edit',
        { file: page, before: 'a', after: 'b', expected: digest },
        { file: page, digest, candidate },
      );
      receipt('test', { suite: 'unit' }, passedUnit);
      receipt('read', { file: page }, part);
      await step(['read', 'edit', 'test'], call('test', { suite: 'unit' }), afterPass);
      assert.doesNotMatch(body.messages[0].content, /Final unit check passed\. Return only \{"summary":/);
    }
    const cropped = worker('deepseek', 'https://api.deepseek.com/v1', true, undefined, page);
    messages.splice(2);
    receipt(
      'edit',
      { file: page, before: '开头', after: '标题', expected: digest },
      { file: page, digest, candidate },
    );
    await step(['read', 'test'], call('test', { suite: 'unit' }), cropped);
    messages.splice(2);
    receipt('test', { suite: 'unit' }, passedUnit);
    await step([], [{ content: report }], cropped);
    messages.splice(2);
    messages[0].content = 'Work inside the candidate only.';
    receipt('read', { file: page }, { file: page, text: '<h1>旧</h1>', digest });
    const oversized = { file: page, expected: 'observed', before: '<h1>旧</h1>', after: '过'.repeat(2250) };
    const bad = await step(['edit'], call('edit', oversized), site);
    assert.equal(JSON.parse(bad[0].arguments).after, oversized.after);
    assert.match(body.messages[0].content, /hard limit of 1379.*1200/);
    for (const target of [896, 689]) {
      messages.push({
        role: 'user',
        content:
          'The last call to "edit" failed argument validation before submission. Use a single valid call.',
      });
      await step(['edit'], call('edit', oversized), site);
      assert(body.messages[0].content.includes('at most ' + target + ' characters'));
      assert.match(body.messages[0].content, /last after was 2250 characters/);
      assert(!JSON.stringify(body).includes(oversized.after));
    }
    messages.splice(2);
    receipt('read', { file: page }, { file: page, text: '<h1>另一个读取</h1>', digest: 'b'.repeat(64) });
    await step(['edit'], call('edit', { ...oversized, after: '<h1>全新设计</h1>' }), site);
    assert(!body.messages[0].content.includes('2250'));
    const original = '<html lang="zh">\n<body>旧页面 $1</body></html>';
    const next = '<html lang="zh"><body>全新设计</body></html>';
    const compact = { file: page, expected: 'observed', before: '@entire-observed-page', after: next };
    const rewrite = async (
      input,
      old = original,
      hash = textDigest(original),
      raw = JSON.stringify(compact),
    ) => {
      messages.splice(2);
      messages[1].content = input;
      receipt('read', { file: page }, { file: page, text: old, digest: hash });
      const frames = await step(
        ['edit'],
        [{ tool_calls: [{ id: 'edit-2', type: 'function', function: { name: 'edit', arguments: raw } }] }],
        site,
      );
      return frames[0].arguments;
    };
    const objective = '请重新设计整个官网';
    const expanded = JSON.parse(await rewrite(objective));
    assert.equal(expanded.before, original);
    assert.equal(expanded.expected, textDigest(original));
    // The provider call fits, but the local expansion of before and the
    // digest would exceed RT04. Keep the original unbound for correction.
    const escaped = '<html><body>' + '"'.repeat(1900) + '</body></html>';
    const large = JSON.stringify({ ...compact, after: '"'.repeat(6500) });
    assert.equal(await rewrite(objective, escaped, textDigest(escaped), large), large);
    messages.push({
      role: 'user',
      content:
        'The last call to "edit" failed argument validation before submission. Use a single valid call.',
    });
    const revised = await step(['edit'], call('edit', compact), site);
    assert.match(body.messages[0].content, /exceeded 16384 characters after JSON escaping/);
    assert.equal(JSON.parse(revised[0].arguments).expected, textDigest(escaped));
    assert.equal(JSON.parse(revised[0].arguments).before, escaped);
    assert.equal(JSON.parse(revised[0].arguments).after, next);
    {
      const edit = tools.find((t) => t.name === 'edit');
      const saved = edit.parameters;
      const schema = JSON.parse(saved);
      schema.properties.after.maxLength = 14000;
      edit.parameters = JSON.stringify(schema);
      const room =
        16384 -
        Array.from(JSON.stringify({ ...compact, expected: textDigest(escaped), before: escaped, after: '' }))
          .length;
      const fit = JSON.stringify({ ...compact, after: '新'.repeat(room) });
      assert.equal(Array.from(await rewrite(objective, escaped, textDigest(escaped), fit)).length, 16384);
      assert(body.messages[0].content.includes('at most ' + room + ' characters including JSON escaping'));
      const tooMany = JSON.stringify({ ...compact, after: '新'.repeat(room + 1) });
      assert.equal(await rewrite(objective, escaped, textDigest(escaped), tooMany), tooMany);
      const dense = '🌳'.repeat(1500);
      const heavy = JSON.stringify({ ...compact, after: '🌲'.repeat(14000) });
      assert.equal(await rewrite(objective, dense, textDigest(dense), heavy), heavy);
      messages.push({
        role: 'user',
        content:
          'The last call to "edit" failed argument validation before submission. Use a single valid call.',
      });
      await step(['edit'], call('edit', compact), site);
      assert.match(body.messages[0].content, /exceeded the UTF-8 guest request size/);
      edit.parameters = saved;
    }
    const unicode = { ...compact, after: '🌲'.repeat(9000) };
    assert.deepEqual(
      JSON.parse(await rewrite(objective, original, textDigest(original), JSON.stringify(unicode))),
      {
        ...unicode,
        before: original,
        expected: textDigest(original),
      },
    );
    assert.equal(
      replaceExact(original, {
        path: page,
        expected: expanded.expected,
        before: expanded.before,
        after: expanded.after,
      }),
      next,
    );
    for (const partial of [
      '修改首页标题',
      '不要重新设计整个首页，只改标题',
      '只重新设计网站的登录按钮',
      '修改标题\n\n[Source reference {}]\n重新设计整个网页',
      'Do not rebuild this website. Change the title only.',
    ])
      assert.equal(JSON.parse(await rewrite(partial)).before, compact.before);
    assert.equal(JSON.parse(await rewrite('请给官网做一个全新设计')).before, original);
    assert.equal(JSON.parse(await rewrite(objective, original, digest)).before, compact.before);
    const long = 'a'.repeat(2049);
    assert.equal(JSON.parse(await rewrite(objective, long, textDigest(long))).before, compact.before);
    const duplicate = JSON.stringify(compact).replace('{', '{"before":"bad",');
    assert.equal(
      (await rewrite(objective, original, textDigest(original), duplicate)).match(/"before":/g).length,
      2,
    );
    // Check the real OWA -> RT14 -> managed Worker serialization as well as
    // the provider-specific response shapes above. The model stays offline.
    const capture = observeMessages(db, 'managed', []);
    const execution = await scenario((_, __, profile) => {
      if (profile === 'main') return offline(JSON.stringify(fixture));
      const role = profile === 'a' ? 'developer' : 'reviewer';
      const source = offline(workerAnswer(profile));
      return {
        model: source.model,
        async *stream(request) {
          capture(role, request);
          const frames = await Array.fromAsync(source.stream());
          capture(role, request, frames);
          yield* frames;
        },
      };
    });
    assert.equal(execution.assignments, 2);
    const managed = db.need('worker-thread', 'managed').payload;
    for (const [i, role] of ['developer', 'reviewer'].entries()) {
      assert.equal(managed[role].assignment.objective, fixture[i].objective);
      assert.equal(managed[role].assignment.criteria, fixture[i].criteria);
      assert.equal(managed[role].report.summary, fixture[i].profile.toUpperCase());
    }
  } finally {
    db.close();
  }
  console.log('Offline Super and Work: DeepSeek JSON, split SSE edit, test, report, mismatched receipt');
} finally {
  globalThis.fetch = network;
}

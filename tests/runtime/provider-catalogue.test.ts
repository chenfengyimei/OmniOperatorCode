import { gateway } from '@omnioperator/rt-gateway';
import {
  adaptiveEffort,
  discoverModels,
  genericEfforts,
  localSession,
  modelEfforts,
  providerFailure,
  providerSession,
  providers,
  validModel,
} from '@omnioperator/rt-providers/catalogue-v1';
import { afterEach, expect, test, vi } from 'vitest';
import { request } from './fixtures.js';

const secret = 'test_credential_only';
const scope = { project: 'project', session: 'session', agent: 'developer' };
const signal = new AbortController().signal;
const gate = (id: 'anthropic' | 'google' | 'openai', stream = true) =>
  gateway(
    providerSession(id, 'fixture', () => secret, scope, stream),
    { binding: 'directory', allow: () => true },
  );
const response = (events: unknown[]) =>
  new Response(
    events
      .map((event) => 'data: ' + (typeof event === 'string' ? event : JSON.stringify(event)) + '\r\n\r\n')
      .join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  );
afterEach(() => vi.unstubAllGlobals());
test('all catalogue routes use configured origins, valid model IDs, fixed protocol and credential isolation', async () => {
  const seen = vi.fn(async (url: URL, init: RequestInit) => {
    const headers = new Headers(init.headers);
    expect(init.redirect).toBe('manual');
    expect(url.href).not.toContain(secret);
    const expected =
      url.hostname === 'api.anthropic.com'
        ? 'x-api-key'
        : url.hostname === 'generativelanguage.googleapis.com'
          ? 'x-goog-api-key'
          : 'authorization';
    const auth = ['x-api-key', 'authorization', 'x-goog-api-key'].filter((key) => headers.has(key));
    if (url.protocol === 'http:') expect(auth).toEqual([]);
    else {
      expect(auth).toEqual([expected]);
      expect(headers.get(expected)).toBe(expected === 'authorization' ? 'Bearer ' + secret : secret);
    }
    if (expected === 'x-api-key') expect(headers.get('anthropic-version')).toBe('2023-06-01');
    return Response.json({
      models: [
        { name: 'models/fixture', supportedGenerationMethods: ['generateContent'] },
        { name: 'embedding', supportedGenerationMethods: ['embedContent'] },
        ...(url.protocol === 'https:' ? [{ id: secret }] : []),
        { name: '../escape' },
        { name: 'https://bad' },
        { name: 'bad model' },
      ],
    });
  });
  vi.stubGlobal('fetch', seen);
  for (const entry of providers) {
    if (!entry.local) {
      expect(entry.base).toMatch(/^https:\/\/[a-z0-9.-]+(\/[a-z0-9_.-]+)*$/);
      expect(entry.defaultModel).toBe(entry.models[0] ?? '');
      expect(entry.models.length).toBeLessThanOrEqual(16);
      expect(new Set(entry.models).size).toBe(entry.models.length);
      for (const id of entry.models) expect(validModel(id, entry.protocol)).toBe(true);
      if (!entry.models.length)
        expect(() => providerSession(entry.id, '', () => secret, scope)).toThrow('DENIED');
    }
    const n = seen.mock.calls.length;
    const result = entry.local
      ? discoverModels(entry.id, undefined, 11434)
      : discoverModels(entry.id, secret);
    if (!entry.discoverable) {
      await expect(result).rejects.toThrow('INVALID');
      expect(seen).toHaveBeenCalledTimes(n);
      continue;
    }
    const found = await result;
    expect(seen).toHaveBeenCalledTimes(n + 1);
    expect(seen.mock.calls[n]?.[0].href).toBe(
      (entry.local ? 'http://127.0.0.1:11434/v1' : entry.base) + '/models',
    );
    expect(found.models).toEqual(entry.protocol === 'gemini' ? ['fixture'] : ['models/fixture', 'embedding']);
  }
  await expect(discoverModels('local', secret, 11434)).rejects.toThrow('DENIED');
  await expect(discoverModels('openai', undefined)).rejects.toThrow('DENIED');
});

test('adaptive effort maps unsupported generic levels to the ordered provider levels', () => {
  expect(modelEfforts('go', 'hy3')).toEqual(genericEfforts);
  expect(adaptiveEffort('low', ['low', 'high', 'max'])).toBe('low');
  expect(adaptiveEffort('medium', ['low', 'high', 'max'])).toBe('high');
  expect(adaptiveEffort('high', ['low', 'high', 'max'])).toBe('max');
  expect(adaptiveEffort('low', ['off', 'medium', 'high'])).toBe('medium');
  expect(adaptiveEffort('max', ['low', 'medium', 'high'])).toBe('high');
  expect(adaptiveEffort('max', ['off'])).toBeUndefined();
  expect(adaptiveEffort('off', ['low'])).toBeUndefined();
  expect(adaptiveEffort('xhigh', ['low', 'high', 'max'])).toBe('max');
  expect(adaptiveEffort('max', ['low', 'high', 'max'])).toBe('max');
  expect(adaptiveEffort('medium', ['low', 'medium', 'high'])).toBe('medium');
});
test('catalogue transports honor the selected engineering timeout and retain standalone defaults', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  const model = 'fixture';
  const base = 'http://127.0.0.1:9876/v1';
  const post = vi.fn(async () =>
    response([
      { choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 8, completion_tokens: 1 } },
      '[DONE]',
    ]),
  );
  vi.stubGlobal('fetch', post);
  try {
    for (const [session, expected] of [
      [localSession(base, model), 30000],
      [providerSession('openai', model, () => secret, scope), 50000],
      [localSession(base, model, undefined, undefined, true, 180000), 180000],
      [providerSession('openai', model, () => secret, scope, true, undefined, undefined, 180000), 180000],
    ] as const) {
      timeout.mockClear();
      const g = gateway(session, { binding: 'directory', allow: () => true });
      await expect(g.decide({ ...request, model }, signal)).resolves.toMatchObject({
        message: { content: 'ok' },
      });
      expect(timeout).toHaveBeenCalledWith(expected);
    }
    expect(post).toHaveBeenCalledTimes(4);
    expect(() => localSession(base, model, undefined, undefined, true, 0)).toThrow();
    expect(() =>
      providerSession('openai', model, () => secret, scope, true, undefined, undefined, 3600001),
    ).toThrow();
  } finally {
    timeout.mockRestore();
  }
});

test('Chat Completions presets pass the runtime gate and only address the configured provider', async () => {
  const post = vi.fn(async (_url: URL, _init: RequestInit) =>
    response([
      { choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 8, completion_tokens: 1 } },
      '[DONE]',
    ]),
  );
  vi.stubGlobal('fetch', post);
  for (const entry of providers) {
    if (entry.local || entry.protocol !== 'openai-completions') continue;
    const model = entry.defaultModel || 'manually-entered-id';
    const source = providerSession(entry.id, model, () => secret, scope);
    const g = gateway(source, { binding: entry.id, allow: () => true });
    const n = post.mock.calls.length;
    await expect(g.decide({ ...request, model }, signal), entry.id).resolves.toMatchObject({
      message: { content: 'ok' },
      usage: { input: 8, output: 1 },
    });
    expect(post).toHaveBeenCalledTimes(n + 1);
    const attempt = post.mock.calls[n];
    if (!attempt) throw Error('Missing request for ' + entry.id);
    const [url, init] = attempt;
    expect(url.href).toBe(entry.base + '/chat/completions');
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('manual');
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toBe('Bearer ' + secret);
    expect(headers.has('x-opencode-session')).toBe(entry.id === 'go');
    expect(String(init.body)).not.toContain(secret);
    const data = JSON.parse(String(init.body));
    expect(data.model).toBe(model);
    expect(data[entry.id === 'openai' ? 'max_completion_tokens' : 'max_tokens']).toBe(request.maxTokens);
  }
});
test('discovery reports incomplete lists without silently paging or persisting them', async () => {
  const rows = Array.from({ length: 513 }, (_, index) => ({ id: 'model-' + index }));
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: rows }))
    .mockResolvedValueOnce(Response.json({ models: [{ name: 'models/gemini' }], nextPageToken: 'next' }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: 'claude' }], has_more: true }));
  vi.stubGlobal('fetch', fetch);
  const result = await discoverModels('openrouter', secret);
  expect(result.models).toHaveLength(512);
  expect(result.truncated).toBe(true);
  await expect(discoverModels('google', secret)).resolves.toEqual({ models: ['gemini'], truncated: true });
  await expect(discoverModels('anthropic', secret)).resolves.toEqual({ models: ['claude'], truncated: true });
  expect(fetch).toHaveBeenCalledTimes(3);
});
test('redirects, oversized chunked bodies, failed authentication and malformed upstream lists do not retry', async () => {
  const replies = [
    [new Response('', { status: 307, headers: { location: 'https://untrusted.invalid' } }), 'DENIED'],
    [new Response('', { status: 401 }), 'DENIED'],
    [new Response('', { status: 429 }), 'UNAVAILABLE'],
    [new Response('', { headers: { 'content-length': '262145' } }), 'BUDGET'],
    [
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(210000));
            controller.enqueue(new Uint8Array(55000));
            controller.close();
          },
        }),
      ),
      'BUDGET',
    ],
    [Response.json({ data: [{ id: 'bad model' }, { id: '/' }, { id: secret }] }), 'INVALID'],
    [Response.json({ data: [] }), 'INVALID'],
  ] as const;
  for (const [reply, code] of replies) {
    const fetch = vi.fn(async () => reply);
    vi.stubGlobal('fetch', fetch);
    await expect(discoverModels('deepseek', secret)).rejects.toThrow(code);
    expect(fetch).toHaveBeenCalledTimes(1);
  }
});
const anthropic = [
  {
    type: 'message_start',
    message: {
      usage: {
        input_tokens: 5,
        cache_read_input_tokens: 2,
        cache_creation_input_tokens: 1,
        output_tokens: 1,
      },
    },
  },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Read' } },
  { type: 'content_block_stop', index: 0 },
  {
    type: 'content_block_start',
    index: 1,
    content_block: { type: 'tool_use', id: 'read-one', name: 'read', input: {} },
  },
  { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"n":' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '2}' } },
  { type: 'content_block_stop', index: 1 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 4 } },
  { type: 'message_stop' },
];
test('Anthropic accepts long Unicode tool fragments within the RT07 character limit', async () => {
  const parts = ['{"after":"' + '🌲'.repeat(6000), '🌊'.repeat(3000) + '"}'];
  vi.stubGlobal('fetch', async () =>
    response([
      ...anthropic.slice(0, 5),
      ...parts.map((partial_json) => ({
        type: 'content_block_delta',
        index: 1,
        delta: { type: 'input_json_delta', partial_json },
      })),
      ...anthropic.slice(7),
    ]),
  );
  const result = await gate('anthropic').decide(request, signal);
  expect(result.message.calls?.[0]?.arguments).toBe(parts.join(''));
});
test('Anthropic Messages converts system, text, fragmented tools and final cache usage into a single decision', async () => {
  const fetch = vi.fn(async (_url: URL, _init: RequestInit) => response(anthropic));
  vi.stubGlobal('fetch', fetch);
  const g = gate('anthropic');
  const input = {
    ...request,
    messages: [{ role: 'system' as const, content: 'system' }, ...request.messages],
  };
  const out = await g.decide(input, signal);
  expect(out).toMatchObject({
    message: { content: 'Read', calls: [{ id: 'read-one', name: 'read', arguments: '{"n":2}' }] },
    usage: { input: 8, output: 4, cached: 2, reasoning: 0 },
  });
  await g.decide(
    {
      ...input,
      messages: [...input.messages, out.message, { role: 'tool', callId: 'read-one', content: 'ok' }],
    },
    signal,
  );
  const second = fetch.mock.calls[1];
  if (!second) throw Error('Missing second request');
  const [url, init] = second;
  expect(url.href).toBe('https://api.anthropic.com/v1/messages');
  expect(init.method).toBe('POST');
  expect(init.headers).toMatchObject({ 'x-api-key': secret, 'anthropic-version': '2023-06-01' });
  const body = JSON.parse(String(init.body));
  expect(body.system).toBe('system');
  expect(body.messages.at(-1)).toMatchObject({
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'read-one', content: 'ok' }],
  });
  expect(body.tools[0].input_schema.type).toBe('object');
});
const gemini = [
  {
    candidates: [{ content: { parts: [{ thought: true, text: 'hidden' }, { text: 'Read' }] } }],
    usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 1 },
  },
  {
    candidates: [
      {
        content: {
          parts: [{ thoughtSignature: 'signature-fixture', functionCall: { name: 'read', args: { n: 2 } } }],
        },
        finishReason: 'STOP',
      },
    ],
    usageMetadata: {
      promptTokenCount: 8,
      candidatesTokenCount: 3,
      thoughtsTokenCount: 1,
      cachedContentTokenCount: 2,
    },
  },
];
test('Gemini uses a stable URL across turns, omits thoughts and returns one final usage and function result', async () => {
  const fetch = vi.fn(async (_url: URL, _init: RequestInit) => response(gemini));
  vi.stubGlobal('fetch', fetch);
  const g = gate('google');
  const out = await g.decide(request, signal);
  expect(out).toMatchObject({
    message: { content: 'Read', calls: [{ name: 'read', arguments: '{"n":2}' }] },
    usage: { input: 8, output: 4, cached: 2, reasoning: 1 },
  });
  const callId = out.message.calls?.[0]?.id;
  if (!callId) throw Error('missing call ID');
  await g.decide(
    { ...request, messages: [...request.messages, out.message, { role: 'tool', callId, content: 'ok' }] },
    signal,
  );
  for (const [url, init] of fetch.mock.calls) {
    expect(url.href).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/fixture:streamGenerateContent?alt=sse',
    );
    expect(init.headers).toMatchObject({ 'x-goog-api-key': secret });
    expect(String(init.body)).not.toContain(secret);
  }
  const body = JSON.parse(String(fetch.mock.calls[1]?.[1].body));
  expect(body.contents.at(-2).parts.at(-1).thoughtSignature).toBe('signature-fixture');
  expect(body.contents.at(-1).parts).toEqual([
    { functionResponse: { name: 'read', response: { result: 'ok' } } },
  ]);
});
test('native non-streaming responses finish once and missing usage stays unknown', async () => {
  const fetch = vi.fn(async (url: URL) =>
    url.pathname.endsWith('/messages')
      ? Response.json({
          type: 'message',
          content: [{ type: 'text', text: 'hello' }],
          stop_reason: 'end_turn',
        })
      : Response.json({ candidates: [{ content: { parts: [{ text: 'hello' }] }, finishReason: 'STOP' }] }),
  );
  vi.stubGlobal('fetch', fetch);
  for (const id of ['anthropic', 'google'] as const)
    expect(await gate(id, false).decide(request, signal)).toEqual({
      message: { role: 'assistant', content: 'hello' },
    });
  expect(fetch.mock.calls[1]?.[0].href).toBe(
    'https://generativelanguage.googleapis.com/v1beta/models/fixture:generateContent',
  );
});
test('truncated tool streams cannot return a dispatchable decision', async () => {
  for (const [id, events] of [
    ['anthropic', anthropic.slice(0, -1)],
    ['google', gemini.slice(0, -1)],
    ['openai', [{ choices: [{ index: 0, delta: { content: 'unfinished' }, finish_reason: 'stop' }] }]],
  ] as const) {
    vi.stubGlobal('fetch', async () => response([...events]));
    await expect(gate(id).decide(request, signal)).rejects.toThrow('INTERRUPTED');
  }
});

test('DeepSeek tool calls fit the same response cap without SSE framing and never retry a partial call', async () => {
  const model = 'deepseek-flash';
  const decide = (stream: boolean, id = model, tools = request.tools) =>
    gateway(
      providerSession('deepseek', id, () => secret, scope, stream),
      {
        binding: 'official',
        allow: () => true,
      },
    ).decide({ ...request, tools, model: id, maxTokens: 8192 }, signal);
  const delta = {
    id: 'chatcmpl-' + 'a'.repeat(36),
    object: 'chat.completion.chunk',
    created: 1797933919,
    model,
    system_fingerprint: 'fp_' + 'b'.repeat(12),
    choices: [{ index: 0, delta: { reasoning_content: 't' }, finish_reason: null, logprobs: null }],
    usage: null,
  };
  const call = { id: 'read-1', type: 'function', function: { name: 'read', arguments: '{}' } };
  const message = { role: 'assistant', content: null, tool_calls: [call] };
  const usage = { prompt_tokens: 100, completion_tokens: 17 };
  const complete = { choices: [{ index: 0, message, finish_reason: 'tool_calls' }], usage };
  const post = vi.fn(async (_url: URL, _init: RequestInit) => Response.json(complete));
  vi.stubGlobal('fetch', post);
  post.mockResolvedValueOnce(response([...Array(8000).fill(delta), '[DONE]']));
  await expect(decide(true)).rejects.toThrow('LIMIT');
  expect(post).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(post.mock.calls[0]?.[1].body)).thinking).toBeUndefined();

  await expect(decide(false)).resolves.toMatchObject({
    message: { calls: [{ id: call.id, ...call.function }] },
    usage: { input: 100, output: 17 },
  });
  const body = JSON.parse(String(post.mock.calls[1]?.[1].body));
  expect(body).toMatchObject({ stream: false, max_tokens: 8192 });
  expect(body).not.toHaveProperty('thinking');
  expect(body).not.toHaveProperty('stream_options');
  await decide(false, 'custom-model');
  expect(JSON.parse(String(post.mock.calls[2]?.[1].body)).thinking).toBeUndefined();
  post.mockResolvedValueOnce(
    Response.json({
      choices: [{ index: 0, message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }],
      usage,
    }),
  );
  await decide(false, model, []);
  expect(JSON.parse(String(post.mock.calls[3]?.[1].body)).thinking).toBeUndefined();

  post.mockResolvedValueOnce(Response.json({ ...complete, padding: 'x'.repeat(2097152) }));
  await expect(decide(false)).rejects.toThrow('LIMIT');
  post.mockResolvedValueOnce(
    Response.json({ choices: [{ index: 0, message, finish_reason: 'length' }], usage }),
  );
  await expect(decide(false)).rejects.toThrow('LIMIT');
  expect(post).toHaveBeenCalledTimes(6);
});

test('DeepSeek keeps the same thinking mode for the tool-free report after a test receipt', async () => {
  const post = vi.fn(async (_url: URL, _init: RequestInit) =>
    Response.json({
      choices: [{ index: 0, message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 1 },
    }),
  );
  vi.stubGlobal('fetch', post);
  const call = { id: 'test-1', name: 'test', arguments: '{"suite":"unit"}' };
  for (const model of ['deepseek-flash', 'deepseek-v4-pro', 'custom-model']) {
    const source = providerSession('deepseek', model, () => secret, scope, false);
    await gateway(source, { binding: 'official', allow: () => true }).decide(
      {
        ...request,
        model,
        tools: [],
        messages: [
          ...request.messages,
          { role: 'assistant', calls: [call], content: '' },
          { role: 'tool', callId: call.id, content: 'passed' },
        ],
      },
      signal,
    );
    const body = JSON.parse(String(post.mock.calls.at(-1)?.[1].body));
    expect(body.thinking).toBeUndefined();
    expect(body.reasoning_effort).toBeUndefined();
    expect(body).not.toHaveProperty('tools');
    expect(body.messages.at(-1)).toEqual({ role: 'tool', tool_call_id: call.id, content: 'passed' });
  }
  expect(post).toHaveBeenCalledTimes(3);
});

test('provider failures expose categories only, distinguishing rejection from uncertain usage', async () => {
  for (const [status, code, reason, rejected] of [
    [401, '', 'MODEL_AUTH', false],
    [403, '', 'MODEL_AUTH', false],
    [402, '', 'MODEL_QUOTA', false],
    [404, '', 'MODEL_NOT_FOUND', false],
    [504, '', 'MODEL_TIMEOUT', false],
    [503, '', 'MODEL_UNAVAILABLE', false],
    [400, '', 'MODEL_REJECTED', false],
    [400, 'insufficient_balance', 'MODEL_QUOTA', false],
    [429, 'insufficient_quota', 'MODEL_QUOTA', true],
    [429, 'rate_limit_exceeded', 'MODEL_RATE_LIMIT', true],
    [429, 'x'.repeat(8193), 'MODEL_RATE_LIMIT', true],
  ] as const) {
    const fetch = vi.fn(async () => Response.json({ error: { code, message: secret } }, { status }));
    vi.stubGlobal('fetch', fetch);
    const error = await gate('openai')
      .decide(request, signal)
      .catch((e: unknown) => e);
    expect(providerFailure(error)).toEqual({ reason, rejected });
    expect(JSON.stringify(error)).not.toContain(secret);
    expect(fetch).toHaveBeenCalledTimes(1);
  }
  vi.stubGlobal('fetch', async () =>
    response([
      { choices: [{ index: 0, delta: { content: 'partial text' }, finish_reason: null }] },
      { error: { type: 'insufficient_quota', message: secret } },
    ]),
  );
  const partial = await gate('openai')
    .decide(request, signal)
    .catch((e: unknown) => e);
  expect(providerFailure(partial)).toEqual({ reason: 'MODEL_QUOTA', rejected: false });
});

test('only explicit supported effort reaches the native JSON fields', async () => {
  const post = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null, { status: 403 }));
  vi.stubGlobal('fetch', post);
  for (const [provider, model, effort, expected] of [
    ['openai', 'gpt-5.4', 'xhigh', { reasoning_effort: 'xhigh' }],
    ['openai', 'gpt-5.4', 'max', { reasoning_effort: 'xhigh' }],
    ['deepseek', 'deepseek-flash', 'medium', { reasoning_effort: 'high' }],
    ['deepseek', 'deepseek-flash', 'high', { reasoning_effort: 'high' }],
    ['deepseek', 'deepseek-flash', 'xhigh', { reasoning_effort: 'max' }],
    ['openrouter', 'deepseek-flash', 'high', { reasoning_effort: 'high' }],
    ['google', 'unnamed', 'max', { generationConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } } }],
    ['google', 'unnamed', 'off', { generationConfig: { thinkingConfig: { thinkingBudget: 0 } } }],
    ['anthropic', 'unnamed', 'off', { thinking: { type: 'disabled' } }],
    ['deepseek', 'deepseek-flash', 'low', { thinking: { type: 'enabled' }, reasoning_effort: 'low' }],
    ['go', 'deepseek-v4.1-flash', 'max', { thinking: { type: 'enabled' }, reasoning_effort: 'max' }],
    ['deepseek', 'deepseek-v4-pro', 'off', { thinking: { type: 'disabled' } }],
    ['anthropic', 'claude-sonnet-4-6', 'medium', { output_config: { effort: 'medium' } }],
    [
      'google',
      'gemini-3-flash-preview',
      'high',
      { generationConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } } },
    ],
  ] as const) {
    for (const choice of [undefined, effort]) {
      const source = providerSession(provider, model, () => secret, scope, true, choice);
      await expect(
        source
          .stream({ ...request, model }, signal)
          [Symbol.asyncIterator]()
          .next(),
      ).rejects.toThrow('DENIED');
      const body = JSON.parse(String(post.mock.calls.at(-1)?.[1].body));
      if (choice) expect(body).toMatchObject(expected);
      else {
        expect(body.thinking).toBeUndefined();
        expect(body.reasoning_effort).toBeUndefined();
        expect(body.output_config).toBeUndefined();
        expect(body.generationConfig?.thinkingConfig).toBeUndefined();
      }
      if (choice === 'off') expect(body.reasoning_effort).toBeUndefined();
    }
  }
  expect(() => providerSession('openai', 'o3', () => secret, scope, true, 'off')).toThrow('INVALID');
  expect(post).toHaveBeenCalledTimes(28);
});

test('reported levels override a known model and cannot inject an invalid name', async () => {
  const post = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null, { status: 403 }));
  vi.stubGlobal('fetch', post);
  const model = 'deepseek-flash';
  const source = providerSession('deepseek', model, () => secret, scope, true, 'medium', ['low', 'medium']);
  await expect(
    source
      .stream({ ...request, model }, signal)
      [Symbol.asyncIterator]()
      .next(),
  ).rejects.toThrow('DENIED');
  expect(JSON.parse(String(post.mock.calls[0]?.[1].body)).reasoning_effort).toBe('medium');
  expect(() => providerSession('deepseek', model, () => secret, scope, true, 'invalid' as never)).toThrow(
    'INVALID',
  );
  expect(post).toHaveBeenCalledTimes(1);
});

test.each([true, false])(
  'DeepSeek tool reasoning is replayed only in the same source, stream=%s',
  async (stream) => {
    const model = 'deepseek-flash';
    const call = { id: 'call-id', type: 'function', function: { name: 'read', arguments: '{}' }, index: 0 };
    const reply = { reasoning_content: 'private-fixture', tool_calls: [call] };
    const post = vi.fn(async (_url: URL, _init: RequestInit) =>
      stream
        ? response([{ choices: [{ index: 0, delta: reply, finish_reason: 'tool_calls' }] }, '[DONE]'])
        : Response.json({ choices: [{ index: 0, message: reply, finish_reason: 'tool_calls' }] }),
    );
    vi.stubGlobal('fetch', post);
    const create = () =>
      gateway(
        providerSession('deepseek', model, () => secret, scope, stream),
        { binding: 'test', allow: () => true },
      );
    const g = create();
    const result = await g.decide({ ...request, model }, signal);
    expect(JSON.stringify(result)).not.toContain('private-fixture');
    const next = {
      ...request,
      model,
      messages: [
        ...request.messages,
        result.message,
        { role: 'tool' as const, callId: call.id, content: 'ok' },
      ],
    };
    await g.decide(next, signal);
    expect(JSON.parse(String(post.mock.calls[1]?.[1].body)).messages.at(-2).reasoning_content).toBe(
      'private-fixture',
    );
    await create().decide(next, signal);
    expect(String(post.mock.calls[2]?.[1].body)).not.toContain('private-fixture');
  },
);

test.each(['anthropic', 'google', 'openai'] as const)(
  'complete oversized %s arguments are rejected with measured usage and no dispatchable content',
  async (id) => {
    const args = { after: '🌳'.repeat(2500) + '"'.repeat(7500) };
    const raw = JSON.stringify(args);
    const reply = {
      anthropic: {
        type: 'message',
        content: [{ type: 'tool_use', id: 'one', name: 'read', input: args }],
        stop_reason: 'tool_use',
        usage: { input_tokens: 23, output_tokens: 1024 },
      },
      google: {
        candidates: [
          { content: { parts: [{ functionCall: { name: 'read', args } }] }, finishReason: 'STOP' },
        ],
        usageMetadata: { promptTokenCount: 23, candidatesTokenCount: 1024 },
      },
      openai: {
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              tool_calls: [{ id: 'one', type: 'function', function: { name: 'read', arguments: raw } }],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 23, completion_tokens: 1024 },
      },
    }[id];
    const send = vi.fn(async () => Response.json(reply));
    vi.stubGlobal('fetch', send);
    const result = gate(id, false).decide({ ...request, maxTokens: 2048 }, signal);
    await expect(result).rejects.toMatchObject({
      code: 'LIMIT',
      tool: 'read',
      length: Array.from(raw).length,
      argumentBytes: Buffer.byteLength(raw),
      usage: { input: 23, output: 1024 },
    });
    await expect(result).rejects.not.toHaveProperty('arguments');
    expect(send).toHaveBeenCalledTimes(1);
  },
);

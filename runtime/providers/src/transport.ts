import {
  ensure,
  type Frame,
  type Message,
  type ModelRequest,
  RuntimeFault,
  validate,
} from '@omnioperator/rt-contracts';
import type { ModelSource } from '@omnioperator/rt-gateway';
import { go, type ProviderProtocol } from './catalogue.js';
import { sessions } from './session.js';
export function providerHeaders(protocol: ProviderProtocol, key?: string): Record<string, string> {
  if (!key) return {};
  if (protocol === 'anthropic-messages') return { 'anthropic-version': '2023-06-01', 'x-api-key': key };
  if (protocol === 'gemini') return { 'x-goog-api-key': key };
  return { authorization: 'Bearer ' + key };
}
type Obj = Record<string, unknown>;

// Keep the runtime's closed fault vocabulary. Only the local host can read
// these categories, never response text, headers or arbitrary provider codes.
class ProviderFault extends RuntimeFault {
  readonly hint: string;
  constructor(code: 'RATE_LIMIT' | 'DENIED' | 'INTERRUPTED' | 'TIMEOUT', hint: string) {
    super(code);
    this.hint = hint;
  }
}
export function providerFailure(error: unknown) {
  if (error instanceof ProviderFault) return { reason: error.hint, rejected: error.code === 'RATE_LIMIT' };
  if (!(error instanceof RuntimeFault)) return;
  const reason = {
    TIMEOUT: 'MODEL_TIMEOUT',
    ABORTED: 'MODEL_ABORTED',
    INTERRUPTED: 'MODEL_INTERRUPTED',
    INVALID: 'MODEL_INVALID',
    DENIED: 'MODEL_BLOCKED',
    LIMIT: 'MODEL_LIMIT',
  }[error.code as string];
  return reason ? { reason, rejected: false } : undefined;
}
function quotaError(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const e = error as Obj;
  return [e['code'], e['type']].some(
    (code) =>
      typeof code === 'string' &&
      /^(insufficient_quota|insufficient_balance|billing_hard_limit_reached|credit_balance_too_low|quota_exceeded)$/i.test(
        code,
      ),
  );
}
async function responseFault(response: Response) {
  const status = response.status;
  if (status === 401 || status === 403) return new ProviderFault('DENIED', 'MODEL_AUTH');
  if (status === 402) return new ProviderFault('DENIED', 'MODEL_QUOTA');
  if (status === 404) return new ProviderFault('DENIED', 'MODEL_NOT_FOUND');
  if (status === 408 || status === 504) return new ProviderFault('TIMEOUT', 'MODEL_TIMEOUT');
  if (status >= 500) return new ProviderFault('INTERRUPTED', 'MODEL_UNAVAILABLE');
  // A 429 may signal exhausted credit. Inspect only a small, bounded JSON
  // error. A slow, missing or malformed body cannot trigger a second request.
  const limited = status === 429;
  const reader = response.body?.getReader();
  if (reader) {
    const timer = setTimeout(() => void reader.cancel().catch(() => {}), 500);
    try {
      const decoder = new TextDecoder();
      let raw = '',
        bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          if (quotaError(object(JSON.parse(raw + decoder.decode()))['error']))
            return new ProviderFault(limited ? 'RATE_LIMIT' : 'DENIED', 'MODEL_QUOTA');
          break;
        }
        bytes += value.byteLength;
        if (bytes > 8192) break;
        raw += decoder.decode(value, { stream: true });
      }
    } catch {
      // Fall back to the HTTP status.
    } finally {
      clearTimeout(timer);
      reader.releaseLock();
    }
  }
  return limited
    ? new ProviderFault('RATE_LIMIT', 'MODEL_RATE_LIMIT')
    : new ProviderFault('DENIED', 'MODEL_REJECTED');
}
function checkError(body: Obj) {
  if (quotaError(body['error'])) throw new ProviderFault('INTERRUPTED', 'MODEL_QUOTA');
  ensure(!body['error']);
}
function object(x: unknown): Obj {
  ensure(x && typeof x === 'object' && !Array.isArray(x));
  return x as Obj;
}
function messages(m: Message) {
  return {
    role: m.role,
    content: m.content,
    ...(m.callId ? { tool_call_id: m.callId } : {}),
    ...(m.calls
      ? {
          tool_calls: m.calls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: c.arguments },
          })),
        }
      : {}),
  };
}
function parse(data: string, stream: boolean) {
  const body = object(JSON.parse(data)),
    choices = body['choices'],
    usage = body['usage'];
  checkError(body);
  ensure(Array.isArray(choices) && choices.length <= 1);
  const out: Frame[] = [];
  if (choices.length) {
    const c = object(choices[0]),
      d = object(c[stream ? 'delta' : 'message']);
    ensure(
      c['index'] === 0 && (!d['role'] || d['role'] === 'assistant') && !d['refusal'] && !d['function_call'],
    );
    const text = d['content'];
    if (text != null) out.push(validate('rt07', { kind: 'text', text }));
    const calls = d['tool_calls'];
    if (calls != null) {
      ensure(Array.isArray(calls) && calls.length <= 32);
      for (const [i, value] of calls.entries()) {
        const call = object(value),
          fn = object(call['function'] ?? {});
        ensure(call['type'] === undefined || call['type'] === 'function');
        out.push(
          validate('rt07', {
            kind: 'call',
            index: stream ? call['index'] : i,
            ...(call['id'] != null ? { id: call['id'] } : {}),
            ...(fn['name'] != null ? { name: fn['name'] } : {}),
            ...(fn['arguments'] != null ? { arguments: fn['arguments'] } : {}),
          }),
        );
      }
    }
    if (c['finish_reason'] != null) out.push(validate('rt07', { kind: 'end', finish: c['finish_reason'] }));
  }
  if (usage != null) {
    const u = object(usage);
    out.push(
      validate('rt07', {
        kind: 'usage',
        usage: {
          input: u['prompt_tokens'],
          output: u['completion_tokens'],
          cached: object(u['prompt_tokens_details'] ?? {})['cached_tokens'] ?? 0,
          reasoning: object(u['completion_tokens_details'] ?? {})['reasoning_tokens'] ?? 0,
        },
      }),
    );
  }
  ensure(choices.length || out.length);
  return out;
}
type EventParser = (data: string) => Frame[];
function sseData(event: string) {
  return event
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).replace(/^ /, ''))
    .join('\n');
}
function anthropicMessages(request: ModelRequest) {
  let system = '';
  const messages: unknown[] = [];
  for (const m of request.messages) {
    if (m.role === 'system') {
      system += (system ? '\n' : '') + m.content;
      continue;
    }
    if (m.role === 'tool') {
      messages.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: m.callId, content: m.content }],
      });
      continue;
    }
    if (m.calls?.length) {
      messages.push({
        role: 'assistant',
        content: [
          ...(m.content ? [{ type: 'text', text: m.content }] : []),
          ...m.calls.map((call) => ({
            type: 'tool_use',
            id: call.id,
            name: call.name,
            input: object(JSON.parse(call.arguments)),
          })),
        ],
      });
      continue;
    }
    messages.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content });
  }
  return { system, messages };
}
function geminiContents(request: ModelRequest) {
  const names = new Map<string, string>();
  const contents = request.messages
    .filter((m) => m.role !== 'system')
    .map((m) => {
      const parts: Obj[] = [];
      if (m.role === 'tool') {
        const name = m.callId && names.get(m.callId);
        ensure(name);
        parts.push({ functionResponse: { name, response: { result: m.content } } });
      } else {
        if (m.content || !m.calls) parts.push({ text: m.content });
        for (const call of m.calls ?? []) {
          names.set(call.id, call.name);
          parts.push({ functionCall: { name: call.name, args: object(JSON.parse(call.arguments)) } });
        }
      }
      return { role: m.role === 'assistant' ? 'model' : 'user', parts };
    });
  const system = request.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n');
  return { contents, system };
}
function toolDefinitions(request: ModelRequest) {
  return request.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: JSON.parse(t.parameters),
  }));
}
function geminiTools(request: ModelRequest) {
  return request.tools.length
    ? [
        {
          functionDeclarations: request.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: JSON.parse(t.parameters),
          })),
        },
      ]
    : undefined;
}
function tokens(value: unknown) {
  ensure(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
  return value;
}
// Track per-response state. RT07 accepts one usage frame after the finish
// reason, and tool indices are dense even when text precedes a tool block.
function anthropicParser(stream: boolean): EventParser {
  let input: number | undefined,
    cached = 0,
    calls = 0,
    started = false,
    ended = false,
    blockIndex = 0;
  let active: { kind: string; id?: unknown; name?: unknown; args: string } | undefined;
  function meter(raw: unknown) {
    if (!raw) return;
    const u = object(raw);
    if (u['input_tokens'] !== undefined) {
      cached = tokens(u['cache_read_input_tokens'] ?? 0);
      input = tokens(u['input_tokens']) + cached + tokens(u['cache_creation_input_tokens'] ?? 0);
    }
  }
  function finish(reason: unknown, raw: unknown): Frame[] {
    ensure(started && !active && !ended);
    ended = true;
    const finish =
      reason === 'tool_use'
        ? 'tool_calls'
        : reason === 'max_tokens'
          ? 'length'
          : reason === 'refusal'
            ? 'content_filter'
            : reason === 'end_turn' || reason === 'stop_sequence'
              ? 'stop'
              : undefined;
    ensure(finish);
    const out: Frame[] = [{ kind: 'end', finish }];
    const output = object(raw ?? {})['output_tokens'];
    if (input !== undefined && output !== undefined)
      out.push(validate('rt07', { kind: 'usage', usage: { input, output, cached, reasoning: 0 } }));
    return out;
  }
  function content(block: Obj): Frame[] {
    const kind = block['type'];
    if (kind === 'text') return [validate('rt07', { kind: 'text', text: block['text'] })];
    if (kind === 'tool_use')
      return [
        validate('rt07', {
          kind: 'call',
          index: calls++,
          id: block['id'],
          name: block['name'],
          arguments: JSON.stringify(object(block['input'])),
        }),
      ];
    ensure(kind === 'thinking' || kind === 'redacted_thinking');
    return [];
  }
  return (data) => {
    const b = object(JSON.parse(data)),
      type = b['type'];
    checkError(b);
    if (!stream) {
      const blocks = b['content'];
      ensure(type === 'message' && Array.isArray(blocks));
      started = true;
      meter(b['usage']);
      return [...blocks.flatMap((v) => content(object(v))), ...finish(b['stop_reason'], b['usage'])];
    }
    if (type === 'ping') return [];
    if (type === 'message_start') {
      ensure(!started);
      started = true;
      meter(object(b['message'])['usage']);
      return [];
    }
    ensure(started);
    if (type === 'message_stop') {
      ensure(ended);
      return [{ kind: 'done' }];
    }
    ensure(!ended);
    if (type === 'message_delta') return finish(object(b['delta'])['stop_reason'], b['usage']);
    ensure(b['index'] === blockIndex);
    if (type === 'content_block_start') {
      ensure(!active);
      const block = object(b['content_block']),
        kind = block['type'];
      ensure(typeof kind === 'string');
      active = { kind, args: '' };
      if (kind === 'tool_use') {
        const initial = object(block['input'] ?? {});
        active = {
          kind,
          id: block['id'],
          name: block['name'],
          args: Object.keys(initial).length ? JSON.stringify(initial) : '',
        };
        return [];
      }
      return content(block);
    }
    ensure(active);
    if (type === 'content_block_stop') {
      const current = active;
      active = undefined;
      blockIndex++;
      if (current.kind !== 'tool_use') return [];
      return [
        validate('rt07', {
          kind: 'call',
          index: calls++,
          id: current.id,
          name: current.name,
          arguments: current.args || '{}',
        }),
      ];
    }
    ensure(type === 'content_block_delta');
    const delta = object(b['delta']);
    if (active.kind === 'text') {
      ensure(delta['type'] === 'text_delta');
      return [validate('rt07', { kind: 'text', text: delta['text'] })];
    }
    if (active.kind === 'tool_use') {
      ensure(delta['type'] === 'input_json_delta' && typeof delta['partial_json'] === 'string');
      active.args += delta['partial_json'];
      ensure(active.args.length <= 16384, 'LIMIT');
    } else ensure(active.kind === 'thinking' || active.kind === 'redacted_thinking');
    return [];
  };
}
function geminiParser(): EventParser {
  let calls = 0,
    finished = false;
  return (data) => {
    const body = object(JSON.parse(data)),
      out: Frame[] = [];
    const candidates = body['candidates'];
    checkError(body);
    ensure(!finished && Array.isArray(candidates) && candidates.length === 1);
    const c = object(candidates[0]);
    ensure((c['index'] ?? 0) === 0);
    const parts = object(c['content'] ?? {})['parts'] ?? [];
    ensure(Array.isArray(parts));
    for (const value of parts) {
      const part = object(value);
      if (part['thought'] === true) continue;
      if (part['text'] !== undefined) out.push(validate('rt07', { kind: 'text', text: part['text'] }));
      else {
        const fn = object(part['functionCall']);
        out.push(
          validate('rt07', {
            kind: 'call',
            index: calls++,
            id: fn['id'] ?? 'gemini-' + crypto.randomUUID(),
            name: fn['name'],
            arguments: JSON.stringify(object(fn['args'] ?? {})),
          }),
        );
      }
    }
    const reason = c['finishReason'];
    if (reason == null) return out;
    finished = true;
    const finish =
      reason === 'STOP'
        ? calls
          ? 'tool_calls'
          : 'stop'
        : reason === 'MAX_TOKENS'
          ? 'length'
          : 'content_filter';
    out.push({ kind: 'end', finish });
    const u = object(body['usageMetadata'] ?? {});
    if (u['promptTokenCount'] !== undefined && u['candidatesTokenCount'] !== undefined) {
      const reasoning = tokens(u['thoughtsTokenCount'] ?? 0);
      out.push(
        validate('rt07', {
          kind: 'usage',
          usage: {
            input: u['promptTokenCount'],
            output: tokens(u['candidatesTokenCount']) + reasoning,
            cached: u['cachedContentTokenCount'] ?? 0,
            reasoning,
          },
        }),
      );
    }
    out.push({ kind: 'done' });
    return out;
  };
}
async function* decode(
  response: Response,
  stream: boolean,
  protocol: ProviderProtocol,
): AsyncGenerator<Frame> {
  ensure(response.body, 'INTERRUPTED');
  const read = response.body.getReader(),
    decoder = new TextDecoder('utf-8', { fatal: true });
  const parser: EventParser =
    protocol === 'anthropic-messages'
      ? anthropicParser(stream)
      : protocol === 'gemini'
        ? geminiParser()
        : (data) => parse(data, stream);
  let buffer = '',
    bytes = 0;
  try {
    while (true) {
      const { value, done } = await read.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }
      bytes += value.byteLength;
      ensure(bytes <= 2097152, 'LIMIT');
      buffer += decoder.decode(value, { stream: true });
      if (!stream) continue;
      for (;;) {
        const match = /\r?\n\r?\n/.exec(buffer);
        if (!match) break;
        const event = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        const data = sseData(event);
        if (!data) continue;
        if (protocol === 'openai-completions' && data === '[DONE]') yield { kind: 'done' };
        else yield* parser(data);
      }
    }
    if (stream) {
      ensure(!buffer.trim(), 'INTERRUPTED');
    } else {
      yield* parser(buffer.trim());
      if (protocol !== 'gemini') yield { kind: 'done' };
    }
  } finally {
    await read.cancel().catch(() => {});
  }
}
export function transport(
  config: {
    base: string;
    model: string;
    credential?: () => string;
    local?: boolean;
    stream?: boolean;
    timeoutMs?: number;
    disableToolThinking?: boolean;
  },
  protocol: ProviderProtocol = 'openai-completions',
): ModelSource {
  const { base, model, credential, stream = true, timeoutMs = 30000, local = false } = config;
  const session = sessions.get(config);
  const url = new URL(base);
  ensure(!url.username && !url.password && !url.search && !url.hash, 'DENIED');
  ensure(
    local
      ? url.protocol === 'http:' && url.hostname === '127.0.0.1' && !credential
      : url.protocol === 'https:',
    'DENIED',
  );
  if (protocol === 'openai-completions') url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions';
  else if (protocol === 'anthropic-messages') {
    const root = url.pathname.replace(/\/$/, '');
    url.pathname = root.endsWith('/v1') ? root + '/messages' : root + '/v1/messages';
  } else {
    ensure(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(model), 'DENIED');
    url.pathname =
      url.pathname.replace(/\/$/, '') +
      '/models/' +
      model +
      ':' +
      (stream ? 'streamGenerateContent' : 'generateContent');
    if (stream) url.searchParams.set('alt', 'sse');
  }
  ensure(Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 3600000);
  return Object.freeze({
    model,
    async *stream(request: ModelRequest, signal: AbortSignal) {
      ensure(request.model === model && !signal.aborted, 'DENIED');
      const timeout = AbortSignal.timeout(timeoutMs);
      let response: Response | undefined;
      try {
        const key = credential?.();
        ensure(local || (typeof key === 'string' && /^[\x21-\x7e]{8,512}$/.test(key)), 'DENIED');
        let body: unknown;
        if (protocol === 'anthropic-messages') {
          const converted = anthropicMessages(request);
          body = {
            model,
            max_tokens: request.maxTokens,
            stream,
            ...(converted.system ? { system: converted.system } : {}),
            messages: converted.messages,
            ...(request.tools.length ? { tools: toolDefinitions(request) } : {}),
          };
        } else if (protocol === 'gemini') {
          const converted = geminiContents(request);
          body = {
            ...(converted.system ? { systemInstruction: { parts: [{ text: converted.system }] } } : {}),
            contents: converted.contents,
            ...(request.tools.length ? { tools: geminiTools(request) } : {}),
            generationConfig: { maxOutputTokens: request.maxTokens },
          };
        } else {
          // The host hides all tools after the final test. Its report still
          // carries tool history without reasoning_content. Keep the same
          // thinking mode until the entire tool conversation is complete.
          const toolTurn = request.tools.length > 0 || request.messages.some((m) => m.role === 'tool');
          body = {
            model,
            stream,
            ...(stream ? { stream_options: { include_usage: true } } : {}),
            ...((session && model === go.model) || (config.disableToolThinking && toolTurn)
              ? { thinking: { type: 'disabled' } }
              : {}),
            ...(url.hostname === 'api.openai.com'
              ? { max_completion_tokens: request.maxTokens }
              : { max_tokens: request.maxTokens }),
            messages: request.messages.map(messages),
            ...(request.tools.length
              ? {
                  tools: request.tools.map((t) => ({
                    type: 'function',
                    function: {
                      name: t.name,
                      description: t.description,
                      parameters: JSON.parse(t.parameters),
                    },
                  })),
                }
              : {}),
          };
        }
        const headers: Record<string, string> = {
          ...(session ? { 'User-Agent': 'OmniOperatorCode/1.0', 'x-opencode-session': session } : {}),
          'content-type': 'application/json',
          ...providerHeaders(protocol, key),
        };
        response = await fetch(url, {
          method: 'POST',
          redirect: 'manual',
          signal: AbortSignal.any([timeout, signal]),
          headers,
          body: JSON.stringify(body),
        });
        if (!response.ok) throw await responseFault(response);
        ensure(
          response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ===
            (stream ? 'text/event-stream' : 'application/json'),
          'INVALID',
        );
        yield* decode(response, stream, protocol);
      } catch (e) {
        if (signal.aborted) throw new RuntimeFault('ABORTED');
        if (timeout.aborted) throw new RuntimeFault('TIMEOUT');
        if (e instanceof RuntimeFault) throw e;
        throw new RuntimeFault('INTERRUPTED');
      } finally {
        await response?.body?.cancel().catch(() => {});
      }
    },
  });
}

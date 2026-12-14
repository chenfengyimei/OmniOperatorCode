import { sessions } from './session.js';
import {
  ensure,
  RuntimeFault,
  validate,
  type Frame,
  type ModelRequest,
  type Message,
} from '@omnioperator/rt-contracts';
import type { ModelSource } from '@omnioperator/rt-gateway';

export interface ChatConfig {
  base: string;
  model: string;
  credential?: () => string;
  local?: boolean;
  stream?: boolean;
  timeoutMs?: number;
}
export const go = {
  base: 'https://opencode.ai/inference/go/openai/v1',
  model: 'deepseek-v4.1-flash',
} as const;
type Obj = Record<string, unknown>;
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
  ensure(Array.isArray(choices) && choices.length <= 1 && !body['error']);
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
async function* decode(response: Response, stream: boolean): AsyncGenerator<Frame> {
  ensure(response.body, 'INTERRUPTED');
  const read = response.body.getReader(),
    decoder = new TextDecoder('utf-8', { fatal: true });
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
        const data = event
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).replace(/^ /, ''))
          .join('\n');
        if (!data) continue;
        if (data === '[DONE]') yield { kind: 'done' };
        else yield* parse(data, true);
      }
    }
    if (stream) ensure(!buffer.trim(), 'INTERRUPTED');
    else {
      yield* parse(buffer, false);
      yield { kind: 'done' };
    }
  } finally {
    await read.cancel().catch(() => {});
  }
}
export function chat(config: ChatConfig): ModelSource {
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
  url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions';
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
        const body = JSON.stringify({
          model,
          stream,
          ...(stream ? { stream_options: { include_usage: true } } : {}),
          // The authenticated Go binding uses a non-thinking transcript.
          // RT04 deliberately does not retain provider reasoning across tool turns.
          ...(session && model === go.model ? { thinking: { type: 'disabled' } } : {}),
          max_tokens: request.maxTokens,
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
        });
        response = await fetch(url, {
          method: 'POST',
          redirect: 'manual',
          signal: AbortSignal.any([timeout, signal]),
          headers: {
            ...(session ? { 'User-Agent': 'OmniOperatorCode/1.0', 'x-opencode-session': session } : {}),
            'content-type': 'application/json',
            ...(key ? { authorization: 'Bearer ' + key } : {}),
          },
          body,
        });
        if (response.status === 429) throw new RuntimeFault('RATE_LIMIT');
        if (!response.ok) throw new RuntimeFault(response.status >= 500 ? 'INTERRUPTED' : 'DENIED');
        ensure(
          response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ===
            (stream ? 'text/event-stream' : 'application/json'),
          'INVALID',
        );
        yield* decode(response, stream);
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

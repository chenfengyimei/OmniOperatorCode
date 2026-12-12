import { chat, go } from '@omnioperator/rt-providers';
import { goSession } from '@omnioperator/rt-providers/go-v1';
import {
  ensure,
  RuntimeFault,
  validate,
  assertSafe,
  type ModelRequest,
  type ModelSource,
} from '@omnioperator/rt-contracts';
import { assemble } from '@omnioperator/rt-model';
import { createModelHost } from '@omnioperator/md-core';
import { messages, responses, object, type Json } from './events.js';

export type Binding = ReturnType<ReturnType<typeof createModelHost>['createBinding']>;
export interface Access {
  project: string;
  agent: string;
  session: string;
  credential: (ref: string) => string;
  allow: (request: ModelRequest) => boolean;
}
function payload(request: ModelRequest, anthropic: boolean) {
  const tools = request.tools.map((t) =>
    anthropic
      ? { name: t.name, description: t.description, input_schema: object(JSON.parse(t.parameters)) }
      : {
          type: 'function',
          name: t.name,
          description: t.description,
          parameters: object(JSON.parse(t.parameters)),
        },
  );
  const input: Json[] = [];
  let system: string | undefined;
  const pending = new Set<string>();
  for (const [index, m] of request.messages.entries()) {
    if (m.role === 'system') {
      ensure(index === 0);
      system = m.content;
      continue;
    }
    if (m.role === 'tool') {
      ensure(m.callId && pending.delete(m.callId));
      if (anthropic) {
        const prev = input.at(-1);
        const block = { type: 'tool_result', tool_use_id: m.callId, content: m.content };
        if (prev?.['role'] === 'user' && Array.isArray(prev['content'])) prev['content'].push(block);
        else input.push({ role: 'user', content: [block] });
      } else input.push({ type: 'function_call_output', call_id: m.callId, output: m.content });
      continue;
    }
    ensure(!pending.size);
    const blocks: Json[] = m.content ? [{ type: 'text', text: m.content }] : [];
    if (!anthropic && m.content) input.push({ role: m.role, content: m.content });
    for (const c of m.calls ?? []) {
      ensure(m.role === 'assistant' && !pending.has(c.id));
      pending.add(c.id);
      if (anthropic)
        blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: object(JSON.parse(c.arguments)) });
      else input.push({ type: 'function_call', call_id: c.id, name: c.name, arguments: c.arguments });
    }
    if (anthropic) input.push({ role: m.role, content: blocks });
  }
  ensure(!pending.size);
  return {
    model: request.model,
    stream: true,
    ...(tools.length ? { tools } : {}),
    ...(anthropic
      ? { system, messages: input, max_tokens: request.maxTokens }
      : { instructions: system, input, max_output_tokens: request.maxTokens, store: false }),
  };
}
async function* sse(body: ReadableStream<Uint8Array>): AsyncGenerator<Json> {
  const reader = body.getReader(),
    decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '',
    size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      ensure(size <= 4194304, 'LIMIT');
      buffer += decoder.decode(chunk.value, { stream: true });
      for (;;) {
        const sep = /\r?\n\r?\n/.exec(buffer);
        if (!sep) break;
        const lines = buffer.slice(0, sep.index).split(/\r?\n/);
        buffer = buffer.slice(sep.index + sep[0].length);
        const data = lines
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n');
        if (data) {
          const value = object(JSON.parse(data)),
            event = lines.find((l) => l.startsWith('event:'));
          ensure(!event || event.slice(6).trim() === value['type']);
          yield value;
        }
      }
    }
    ensure(!(buffer + decoder.decode()).trim(), 'INTERRUPTED');
  } finally {
    await reader.cancel().catch(() => {});
  }
}
export function bindProvider(binding: Binding, access: Access): ModelSource {
  const p = structuredClone(binding.entry.provider),
    m = structuredClone(binding.entry.model);
  const project = access.project,
    agent = access.agent,
    session = access.session;
  const { credential, allow } = access;
  ensure(project === binding.project, 'DENIED');
  const url = new URL(p.endpoint);
  ensure(
    !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      (p.local
        ? url.hostname === '127.0.0.1' && url.protocol === 'http:' && !p.credentialRef
        : url.protocol === 'https:' && !!p.credentialRef),
    'DENIED',
  );
  function key() {
    binding.check();
    const value = credential(p.credentialRef ?? '');
    ensure(/^[\x21-\x7e]{8,512}$/.test(value), 'DENIED');
    return value;
  }
  const source =
    p.protocol !== 'chat'
      ? undefined
      : p.endpoint === go.base && m.model === go.model
        ? goSession({ project, agent, session }, key)
        : chat({
            model: m.model,
            base: p.endpoint,
            local: p.local,
            ...(!p.local ? { credential: key } : {}),
            timeoutMs: 30000,
          });
  const anthropic = p.protocol === 'messages';
  url.pathname = url.pathname.replace(/\/$/, '') + (anthropic ? '/messages' : '/responses');
  return Object.freeze({
    model: m.model,
    async *stream(raw: ModelRequest, signal: AbortSignal) {
      binding.check();
      const req = validate('rt06', raw);
      ensure(!signal.aborted, 'ABORTED');
      ensure(req.model === m.model && req.maxTokens <= m.maxOutput && allow(structuredClone(req)), 'DENIED');
      assertSafe(JSON.stringify(req));
      const timer = AbortSignal.timeout(30000);
      const charge = binding.begin(
        new TextEncoder().encode(JSON.stringify(req)).length + 128,
        req.maxTokens,
        req.tools.length > 0,
      );
      let metered = false,
        cacheWrite = 0;
      const account = (frame: import('@omnioperator/rt-contracts').Frame) => {
        if (frame.kind === 'usage' && frame.usage) {
          ensure(!metered);
          charge({ ...frame.usage, cacheWrite });
          metered = true;
        }
      };
      try {
        if (source) {
          for await (const frame of source.stream(req, signal)) {
            binding.check();
            account(frame);
            yield frame;
          }
          return;
        }
        const headers: Record<string, string> = {
          'content-type': 'application/json',
          accept: 'text/event-stream',
        };
        if (anthropic) headers['anthropic-version'] = '2023-06-01';
        if (!p.local) {
          if (anthropic) headers['x-api-key'] = key();
          else headers['authorization'] = 'Bearer ' + key();
        }
        const response = await fetch(url, {
          method: 'POST',
          headers,
          redirect: 'error',
          signal: AbortSignal.any([signal, timer]),
          body: JSON.stringify(payload(req, anthropic)),
        });
        if (
          !response.ok ||
          !response.body ||
          !response.headers.get('content-type')?.startsWith('text/event-stream')
        ) {
          await response.body?.cancel().catch(() => {});
          throw new RuntimeFault(
            response.status === 429 ? 'RATE_LIMIT' : response.status >= 500 ? 'INTERRUPTED' : 'DENIED',
          );
        }
        const stream = sse(response.body);
        for await (const f of anthropic
          ? messages(stream, (n) => {
              cacheWrite = n;
            })
          : responses(stream)) {
          binding.check();
          account(f);
          yield f;
        }
      } catch (e) {
        if (signal.aborted) throw new RuntimeFault('ABORTED');
        if (e instanceof RuntimeFault) throw e;
        throw new RuntimeFault('INTERRUPTED');
      } finally {
        if (!metered) charge();
      }
    },
  });
}
export { createModelHost, assemble };

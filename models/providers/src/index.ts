import { chat, go } from '@omnioperator/rt-providers';
import { modelHttpFault, rejectedBeforeStream } from '@omnioperator/rt-providers/http-v1';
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
  // RT06 has already checked system placement and complete tool batches.
  for (const m of request.messages) {
    if (m.role === 'system') {
      system = m.content;
      continue;
    }
    if (m.role === 'tool') {
      if (anthropic) {
        const prev = input.at(-1);
        const block = { type: 'tool_result', tool_use_id: m.callId, content: m.content };
        if (prev?.['role'] === 'user' && Array.isArray(prev['content'])) prev['content'].push(block);
        else input.push({ role: 'user', content: [block] });
      } else input.push({ type: 'function_call_output', call_id: m.callId, output: m.content });
      continue;
    }
    const blocks: Json[] = m.content ? [{ type: 'text', text: m.content }] : [];
    if (!anthropic && m.content) input.push({ role: m.role, content: m.content });
    for (const c of m.calls ?? []) {
      if (anthropic)
        blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: object(JSON.parse(c.arguments)) });
      else input.push({ type: 'function_call', call_id: c.id, name: c.name, arguments: c.arguments });
    }
    if (anthropic) input.push({ role: m.role, content: blocks });
  }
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
  function chatSource(key: string) {
    return p.endpoint === go.base && m.model === go.model
      ? goSession({ project, agent, session }, () => key)
      : chat({
          model: m.model,
          base: p.endpoint,
          local: p.local,
          ...(!p.local ? { credential: () => key } : {}),
          timeoutMs: 30000,
        });
  }
  const anthropic = p.protocol === 'messages';
  url.pathname = url.pathname.replace(/\/$/, '') + (anthropic ? '/messages' : '/responses');
  return Object.freeze({
    model: m.model,
    async *stream(raw: ModelRequest, signal: AbortSignal) {
      binding.check();
      const req = validate('rt06', raw);
      ensure(!signal.aborted, 'ABORTED');
      ensure(req.model === m.model && req.maxTokens <= m.maxOutput, 'DENIED');
      const encoded = JSON.stringify(req);
      assertSafe(encoded);
      const authorize = () => {
        ensure(allow(structuredClone(req)) === true, 'DENIED');
        binding.check();
        ensure(!signal.aborted, 'ABORTED');
      };
      authorize();
      // Invalid payloads are local errors, not billable attempts.
      let body: string | undefined;
      try {
        if (p.protocol === 'chat') {
          for (const tool of req.tools) object(JSON.parse(tool.parameters));
        } else body = JSON.stringify(payload(req, anthropic));
      } catch {
        throw new RuntimeFault('INVALID');
      }
      const timer = AbortSignal.timeout(30000);
      const charge = binding.begin(
        new TextEncoder().encode(encoded).length + 128,
        req.maxTokens,
        req.tools.length > 0,
      );
      let metered = false,
        dispatched = false,
        received = false,
        cacheWrite = 0;
      const account = (frame: import('@omnioperator/rt-contracts').Frame) => {
        received = true;
        if (frame.kind === 'usage' && frame.usage) {
          ensure(!metered);
          charge({ ...frame.usage, cacheWrite });
          metered = true;
        }
        binding.check();
        ensure(!signal.aborted, 'ABORTED');
      };
      try {
        // Reservation storage and credential retrieval can invalidate the
        // binding. Never share a resolved key between concurrent requests.
        binding.check();
        ensure(!signal.aborted, 'ABORTED');
        let key = '';
        if (!p.local) {
          key = credential(p.credentialRef ?? '');
          ensure(typeof key === 'string' && /^[\x21-\x7e]{8,512}$/.test(key), 'DENIED');
        }
        authorize();
        if (p.protocol === 'chat') {
          const source = chatSource(key);
          dispatched = true;
          for await (const frame of source.stream(req, signal)) {
            account(frame);
            yield frame;
          }
          binding.check();
          return;
        }
        const headers: Record<string, string> = {
          'content-type': 'application/json',
          accept: 'text/event-stream',
        };
        if (anthropic) headers['anthropic-version'] = '2023-06-01';
        if (!p.local) {
          if (anthropic) headers['x-api-key'] = key;
          else headers['authorization'] = 'Bearer ' + key;
        }
        ensure(body);
        dispatched = true;
        const response = await fetch(url, {
          method: 'POST',
          headers,
          redirect: 'error',
          signal: AbortSignal.any([signal, timer]),
          body,
        });
        if (!response.ok) {
          try {
            throw await modelHttpFault(response);
          } finally {
            await response.body?.cancel().catch(() => {});
          }
        }
        if (
          !response.body ||
          response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'text/event-stream'
        ) {
          await response.body?.cancel().catch(() => {});
          throw new RuntimeFault('INVALID');
        }
        const stream = sse(response.body);
        for await (const f of anthropic
          ? messages(stream, (n) => {
              cacheWrite = n;
            })
          : responses(stream)) {
          account(f);
          yield f;
        }
        binding.check();
      } catch (e) {
        if (!dispatched || (!received && rejectedBeforeStream(e))) {
          metered = true;
          charge({ input: 0, output: 0, cached: 0, reasoning: 0, cacheWrite: 0 });
        }
        if (signal.aborted) throw new RuntimeFault('ABORTED');
        if (!dispatched) throw new RuntimeFault('DENIED');
        if (e instanceof RuntimeFault) throw e;
        throw new RuntimeFault('INTERRUPTED');
      } finally {
        if (!metered) charge();
      }
    },
  });
}
export { createModelHost, assemble };

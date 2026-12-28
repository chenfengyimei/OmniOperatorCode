import { ensure, type Message, type ModelRequest } from '@omnioperator/rt-contracts';
import type { ProviderReplay } from './replay.js';

export function chatMessage(m: Message, reasoning?: string) {
  return {
    role: m.role,
    content: m.content,
    ...(reasoning && { reasoning_content: reasoning }),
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

function argumentsObject(args: string) {
  const value: unknown = JSON.parse(args);
  ensure(value && typeof value === 'object' && !Array.isArray(value));
  return value;
}

// RT06 validates exact membership. Both native protocols need all parallel
// replies together, in declaration order, separate from any later steering.
function* turns(request: ModelRequest) {
  const { messages } = request;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    ensure(m && m.role !== 'tool');
    if (!m.calls) {
      yield { message: m, batch: [] };
      continue;
    }
    const results = new Map<string, string>();
    for (let j = 0; j < m.calls.length; j++) {
      const reply = messages[++i];
      ensure(reply?.callId);
      results.set(reply.callId, reply.content);
    }
    const batch = m.calls.map((call) => {
      const result = results.get(call.id);
      ensure(result !== undefined);
      return { call, result };
    });
    yield { message: m, batch };
  }
}
export function anthropicMessages(request: ModelRequest) {
  let system = '';
  const messages: unknown[] = [];
  for (const { message: m, batch } of turns(request)) {
    if (m.role === 'system') {
      system = m.content;
    } else if (batch.length) {
      messages.push(
        {
          role: 'assistant',
          content: [
            ...(m.content ? [{ type: 'text', text: m.content }] : []),
            ...batch.map(({ call }) => ({
              type: 'tool_use',
              id: call.id,
              name: call.name,
              input: argumentsObject(call.arguments),
            })),
          ],
        },
        {
          role: 'user',
          content: batch.map(({ call, result }) => ({
            type: 'tool_result',
            tool_use_id: call.id,
            content: result,
          })),
        },
      );
    } else messages.push({ role: m.role, content: m.content });
  }
  return { system, messages };
}

export function geminiContents(request: ModelRequest, replay: ReturnType<ProviderReplay['match']>) {
  const contents: unknown[] = [];
  let system = '';
  for (const { message: m, batch } of turns(request)) {
    if (m.role === 'system') {
      system = m.content;
      continue;
    }
    const fields = replay.get(m);
    const parts: unknown[] = [];
    if (m.content) parts.push({ text: m.content });
    const replies = [];
    for (const { call, result } of batch) {
      // An internal ID generated for an anonymous call is local only.
      const identity = fields?.providerIds.has(call.id)
        ? { id: call.id, name: call.name }
        : { name: call.name };
      parts.push({
        thoughtSignature: fields?.signatures.get(call.id),
        functionCall: { ...identity, args: argumentsObject(call.arguments) },
      });
      replies.push({ functionResponse: { ...identity, response: { result } } });
    }
    contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts });
    if (replies.length) contents.push({ role: 'user', parts: replies });
  }
  return { contents, system };
}

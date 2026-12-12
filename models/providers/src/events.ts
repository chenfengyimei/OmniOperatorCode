import { ensure, RuntimeFault, type Frame, type Call } from '@omnioperator/rt-contracts';
export type Json = Record<string, unknown>;
export function object(value: unknown): Json {
  ensure(value && typeof value === 'object' && !Array.isArray(value));
  return value as Json;
}
function string(value: unknown) {
  ensure(typeof value === 'string');
  return value;
}
function nat(value: unknown) {
  ensure(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
  return value;
}
function usage(value: unknown, anthropic: boolean): Frame {
  const u = object(value),
    cached = nat(
      anthropic
        ? (u['cache_read_input_tokens'] ?? 0)
        : (object(u['input_tokens_details'] ?? {})['cached_tokens'] ?? 0),
    );
  const input =
    nat(u['input_tokens']) + (anthropic ? cached + nat(u['cache_creation_input_tokens'] ?? 0) : 0);
  const output = nat(u['output_tokens']),
    reasoning = nat(object(u['output_tokens_details'] ?? {})['reasoning_tokens'] ?? 0);
  ensure(input >= cached && output >= reasoning);
  return { kind: 'usage', usage: { input, output, cached, reasoning } };
}
function finish(calls: Call[], meter?: Frame): Frame[] {
  ensure(new Set(calls.map((c) => c.id)).size === calls.length);
  const frames: Frame[] = calls.map((c, index) => {
    ensure(c.id && c.name && object(JSON.parse(c.arguments)));
    return { kind: 'call', index, ...c };
  });
  frames.push({ kind: 'end', finish: calls.length ? 'tool_calls' : 'stop' });
  if (meter) frames.push(meter);
  frames.push({ kind: 'done' });
  return frames;
}
export async function* messages(
  stream: AsyncIterable<Json>,
  cache: (tokens: number) => void,
): AsyncGenerator<Frame> {
  let active = false,
    done = false,
    reason: unknown,
    totals: Json = {},
    last = -1;
  const open = new Map<number, { type: string; call?: Call }>(),
    calls = new Map<number, Call>();
  for await (const e of stream) {
    const type = e['type'];
    ensure(!done);
    if (type === 'ping') continue;
    if (type === 'error') throw new RuntimeFault('INTERRUPTED');
    if (type === 'message_start') {
      ensure(!active);
      active = true;
      const msg = object(e['message']);
      totals = object(msg['usage'] ?? {});
      continue;
    }
    ensure(active);
    if (type === 'content_block_start') {
      const index = nat(e['index']),
        block = object(e['content_block']),
        kind = string(block['type']);
      ensure(!reason && index === last + 1);
      last = index;
      if (kind === 'tool_use') {
        const call = { id: string(block['id']), name: string(block['name']), arguments: '' };
        calls.set(index, call);
        open.set(index, { type: kind, call });
        if (block['input'] && Object.keys(object(block['input'])).length)
          call.arguments = JSON.stringify(block['input']);
      } else {
        ensure(kind === 'text');
        open.set(index, { type: kind });
        if (block['text']) yield { kind: 'text', text: string(block['text']) };
      }
    } else if (type === 'content_block_delta') {
      const b = open.get(nat(e['index'])),
        d = object(e['delta']);
      ensure(b);
      if (b.call) {
        ensure(d['type'] === 'input_json_delta');
        b.call.arguments += string(d['partial_json']);
      } else {
        ensure(d['type'] === 'text_delta');
        yield { kind: 'text', text: string(d['text']) };
      }
    } else if (type === 'content_block_stop') {
      const i = nat(e['index']),
        b = open.get(i);
      ensure(b);
      if (b.call && !b.call.arguments) b.call.arguments = '{}';
      open.delete(i);
    } else if (type === 'message_delta') {
      ensure(!open.size && !reason);
      reason = object(e['delta'])['stop_reason'];
      totals = { ...totals, ...object(e['usage'] ?? {}) };
    } else if (type === 'message_stop') {
      ensure(
        !open.size &&
          (calls.size ? reason === 'tool_use' : reason === 'end_turn' || reason === 'stop_sequence'),
        'INTERRUPTED',
      );
      done = true;
    } else throw new RuntimeFault('INVALID');
  }
  ensure(done, 'INTERRUPTED');
  cache(nat(totals['cache_creation_input_tokens'] ?? 0));
  yield* finish(
    [...calls.values()],
    totals['input_tokens'] != null && totals['output_tokens'] != null ? usage(totals, true) : undefined,
  );
}

export async function* responses(stream: AsyncIterable<Json>): AsyncGenerator<Frame> {
  const partial = new Map<number, { id: string; call: Call; done: boolean }>();
  let final: Json | undefined,
    text = '',
    responseId: string | undefined;
  for await (const e of stream) {
    const type = e['type'];
    ensure(!final);
    if (type === 'response.created') {
      ensure(!responseId);
      responseId = string(object(e['response'])['id']);
    }
    if (type === 'response.output_text.delta') {
      const delta = string(e['delta']);
      text += delta;
      yield { kind: 'text', text: delta };
    } else if (type === 'response.output_item.added') {
      const item = object(e['item']),
        i = nat(e['output_index']);
      if (item['type'] === 'function_call') {
        ensure(!partial.has(i));
        partial.set(i, {
          id: string(item['id']),
          done: false,
          call: {
            id: string(item['call_id']),
            name: string(item['name']),
            arguments: string(item['arguments'] ?? ''),
          },
        });
      }
    } else if (
      type === 'response.function_call_arguments.delta' ||
      type === 'response.function_call_arguments.done'
    ) {
      const p = partial.get(nat(e['output_index']));
      ensure(p && !p.done && p.id === e['item_id']);
      if (type.endsWith('.done')) {
        const args = string(e['arguments']);
        ensure(!p.call.arguments || p.call.arguments === args);
        p.call.arguments = args;
        p.done = true;
      } else p.call.arguments += string(e['delta']);
    } else if (type === 'response.completed') {
      final = object(e['response']);
      ensure(
        final['status'] === 'completed' && !final['error'] && (!responseId || responseId === final['id']),
      );
    } else if (
      ![
        'response.created',
        'response.in_progress',
        'response.output_item.done',
        'response.content_part.added',
        'response.content_part.done',
        'response.output_text.done',
        'response.queued',
      ].includes(string(type))
    )
      throw new RuntimeFault('INTERRUPTED');
  }
  ensure(final && Array.isArray(final['output']), 'INTERRUPTED');
  const calls: Call[] = [];
  let complete = '';
  for (const [i, raw] of final['output'].entries()) {
    const item = object(raw);
    if (item['type'] === 'function_call') {
      const c = {
        id: string(item['call_id']),
        name: string(item['name']),
        arguments: string(item['arguments']),
      };
      const prev = partial.get(i);
      if (prev) {
        ensure(prev.done && item['id'] === prev.id && JSON.stringify(c) === JSON.stringify(prev.call));
        partial.delete(i);
      }
      calls.push(c);
    } else if (item['type'] === 'message') {
      ensure(Array.isArray(item['content']));
      for (const part of item['content']) {
        const b = object(part);
        ensure(b['type'] === 'output_text');
        complete += string(b['text']);
      }
    } else ensure(item['type'] === 'reasoning');
  }
  ensure(!partial.size && (!text || text === complete) && (complete || calls.length));
  if (!text && complete) yield { kind: 'text', text: complete };
  yield* finish(calls, final['usage'] ? usage(final['usage'], false) : undefined);
}

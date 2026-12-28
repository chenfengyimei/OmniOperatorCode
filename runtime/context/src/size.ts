import { type Message, type ToolSpec, type ModelRequest, validate } from '@omnioperator/rt-contracts';
const bytes = new TextEncoder();

export function messageSize(m: Message) {
  return bytes.encode(JSON.stringify(m)).length + 16 + 64 * (m.calls?.length ?? 0);
}

/** Conservative tokenizer-independent estimate including function envelopes. */
export const estimate = (messages: readonly Message[], tools: readonly ToolSpec[] = []) =>
  32 +
  messages.reduce((sum, m) => sum + messageSize(m), 0) +
  tools.reduce((s, t) => s + bytes.encode(JSON.stringify(t)).length + 48, 0);

/** Validate the fully assembled RT06 envelope, including the model name and tool definitions. */
export function requestSize(raw: ModelRequest) {
  const request = validate('rt06', raw);
  for (const m of request.messages) validate('rt04', m);
  return envelopeSize(request);
}

export function envelopeSize(request: ModelRequest) {
  return Math.max(estimate(request.messages, request.tools), bytes.encode(JSON.stringify(request)).length);
}

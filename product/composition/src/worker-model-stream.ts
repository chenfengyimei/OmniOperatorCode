import { requireThat } from '@omnioperator/product-core';
import type { ModelSource } from '@omnioperator/rt-gateway';

/**
 * A closed Markdown JSON fence is a presentation detail of a model response.
 * It is unwrapped only after the complete stream has been accepted. Calls,
 * partial streams, malformed JSON and oversized reports stay byte-for-byte
 * unchanged so the downstream protocol can reject them with the right fact.
 */
export function reportFrames<T extends { kind: string; text?: string; finish?: string }>(frames: T[]) {
  if (
    frames.at(-1)?.kind !== 'done' ||
    frames.some((f) => f.kind === 'call') ||
    frames.filter((f) => f.kind === 'end').length !== 1 ||
    !frames.some((f) => f.kind === 'end' && f.finish === 'stop')
  )
    return frames;
  const text = frames
    .filter((f) => f.kind === 'text')
    .map((f) => f.text ?? '')
    .join('');
  const body = /^\s*\x60{3}(?:json)?[ \t]*\r?\n([\s\S]+?)\r?\n\x60{3}\s*$/i.exec(text)?.[1];
  if (!body || body.includes('\x60\x60\x60') || body.length > 65536) return frames;
  try {
    JSON.parse(body);
  } catch {
    return frames;
  }
  let emitted = false;
  return frames.map((f) => {
    if (f.kind !== 'text') return f;
    const chunk = { ...f, text: emitted ? '' : body };
    emitted = true;
    return chunk;
  });
}

/**
 * Collect one provider response without changing its frame order. The frame
 * ceiling protects the host from an unbounded transport stream. A terminal
 * length or content-filter frame is reported as a model fault only when the
 * provider also closed the response with a `done` frame.
 */
export async function collectFrames(
  stream: ReturnType<ModelSource['stream']>,
  stopped?: (reason: string) => void,
) {
  const frames: Awaited<ReturnType<ModelSource['stream']>> extends AsyncIterable<infer F> ? F[] : never[] =
    [];
  for await (const frame of stream) {
    requireThat(frames.length < 32768, 'BUDGET');
    frames.push(frame);
  }
  // Diagnose only a closed response for this request. A prefix that merely
  // contains a finish reason is not evidence of a completed model response.
  // RT still receives the original frames and decides whether to accept them.
  if (stopped && frames.at(-1)?.kind === 'done') {
    const end = frames.length - (frames.at(-2)?.kind === 'usage' ? 3 : 2);
    const frame = frames[end];
    if (
      frame?.kind === 'end' &&
      (frame.finish === 'length' || frame.finish === 'content_filter') &&
      frames.every((item, i) => i >= end || item.kind === 'text' || item.kind === 'call')
    )
      stopped(frame.finish === 'length' ? 'MODEL_LIMIT' : 'MODEL_BLOCKED');
  }
  return frames;
}

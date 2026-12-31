import { requireThat } from '@omnioperator/product-core';
import type { ExternalHistory } from '@omnioperator/wb-contracts';

type Row = ExternalHistory['items'][number];
export const eventParts = ['targets', 'actions', 'metadata'] as const;
export type EventPart = (typeof eventParts)[number];
export function isEventPart(value: unknown): value is EventPart {
  return eventParts.some((part) => part === value);
}
export type FitsPage = (page: unknown) => boolean;

// The caller measures the serialized tool reply together with the current
// request. Keep complete records when possible. Never split an ID, a status,
// a task or a Unicode code point to fit a model window.
function largest<T>(length: number, render: (count: number) => T, fits: FitsPage) {
  const full = render(length);
  if (fits(full)) return full;
  let low = 1,
    high = length - 1;
  let best: T | undefined;
  while (low <= high) {
    const count = Math.floor((low + high) / 2);
    const result = render(count);
    if (fits(result)) {
      best = result;
      low = count + 1;
    } else high = count - 1;
  }
  return best;
}

// Each cursor is relative to this approved, role-filtered row. The caller
// must recheck the grant and the delivery before resolving it on a later call.
export function eventRecord(
  item: Row,
  sequence: number,
  single: boolean,
  start: number,
  part: EventPart | undefined,
  fits: FitsPage | undefined,
) {
  const { actions, targets, content, ...metadata } = item;
  if (part) {
    // A long description or branch name may exceed the remaining window
    // even by itself. Keep metadata separate from the content and recipients.
    const values =
      part === 'metadata'
        ? Array.from(JSON.stringify(metadata))
        : part === 'actions'
          ? (actions ?? []).toReversed()
          : targets;
    requireThat(start < values.length, 'INVALID');
    const detail = (count: number) => ({
      id: item.id,
      sequence,
      ...(part === 'metadata'
        ? { metadataJSON: values.slice(start, start + count).join(''), start }
        : { [part]: values.slice(start, start + count) }),
      ...(part === 'actions' && { newestFirst: true }),
      total: values.length,
      ...(start + count < values.length && { more: [{ sequence, part, start: start + count }] }),
    });
    const size = values.length - start;
    return (fits && largest(size, detail, fits)) ?? detail(size);
  }
  const text = Array.from(content);
  requireThat(start < text.length, 'INVALID');
  const size = Math.min(text.length - start, single ? 6400 : 1600);
  const excerpt = (count: number) => ({
    content: text.slice(start, start + count).join(''),
    truncated: item.truncated || start + count < text.length || start > 0,
    nextContent: start + count < text.length ? start + count : null,
  });
  const full = { ...item, sequence, ...excerpt(size) };
  if (!fits || fits(full)) return full;
  if (single && start) {
    // A text continuation already names the exact event. Repeating its
    // directory and task cursors would crowd the content out of every page.
    return largest(size, (count) => ({ id: item.id, sequence, ...excerpt(count) }), fits) ?? full;
  }
  const more: { sequence: number; part: EventPart; start: number }[] = [];
  if (actions?.length) more.push({ sequence, part: 'actions', start: 0 });
  if (targets.length > 1) more.push({ sequence, part: 'targets', start: 1 });
  const routing = {
    id: item.id,
    sequence,
    ...(actions?.length && { actionCount: actions.length }),
    ...(targets.length > 1 && { targetCount: targets.length }),
    targets: targets.slice(0, 1),
    ...(more.length && { more }),
  };
  const summary = largest(size, (count) => ({ ...metadata, ...routing, ...excerpt(count) }), fits);
  if (summary) return summary;
  more.push({ sequence, part: 'metadata', start: 0 });
  const brief = (count: number) => ({
    ...routing,
    more,
    state: item.state,
    receivedAt: item.receivedAt,
    ...excerpt(count),
  });
  // No room for even a minimal event. Let the ordinary tool-free answer
  // handle the original page with an explicit omission marker.
  return largest(size, brief, fits) ?? full;
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Thread, Timeline, Tools } from './channel.js';

// "after" counts from newest. Bookmarks count from oldest so appended turns
// don't shift the reader. They contain no text and never leave the project view.
export type Bookmark = { id: string; ordinal: number; top: number };
type Window = Thread & { offset: number };
type Options = {
  session: string;
  epoch: number;
  tools: Tools;
  events: Timeline['events'];
  title: (name: string) => void;
  bookmarks: Map<string, Bookmark>;
  unavailable: () => void;
};
const limit = 24;

export function useHistory({
  session,
  epoch,
  tools: { request, error, refresh },
  events,
  title,
  bookmarks,
  unavailable,
}: Options) {
  const [thread, view] = useState<Window>();
  const [paging, busy] = useState(false);
  const [more, attention] = useState(false);
  const current = useRef<Window | undefined>(undefined);
  const sequence = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(!bookmarks.has(session));
  const returning = useRef(false);
  const anchor = useRef(bookmarks.get(session));

  function remember() {
    const node = scroller.current;
    const win = current.current;
    if (!node?.clientHeight || !win) return;
    if (follow.current) {
      bookmarks.delete(session);
      anchor.current = undefined;
      return;
    }
    const top = node.getBoundingClientRect().top;
    const rows = node.querySelectorAll<HTMLElement>('[data-turn]');
    for (const [i, element] of rows.entries()) {
      const rect = element.getBoundingClientRect();
      if (rect.bottom <= top) continue;
      const id = element.dataset['turn'];
      if (!id) break;
      const point = { id, top: rect.top - top, ordinal: win.total - win.offset - win.items.length + i };
      anchor.current = point;
      bookmarks.delete(session);
      if (bookmarks.size >= 64) bookmarks.delete(bookmarks.keys().next().value ?? '');
      bookmarks.set(session, point);
      break;
    }
  }

  useEffect(() => {
    if (!epoch || !session) return;
    const turn = ++sequence.current;
    busy(false);
    async function read() {
      // Stage the complete visible window at one watermark. Never append a
      // late page to a new head, even when a different conversation changed.
      const head = await request<Thread>({ action: 'thread', session, after: 0, watermark: 0 });
      if (turn !== sequence.current) return;
      if (head.current.state === 'cleared') throw Error('DENIED');
      const old = current.current;
      if (returning.current) {
        view({ ...head, offset: 0 });
        title(head.current.title);
        return;
      }
      if (old && old.cursor === head.cursor) return;
      const point = anchor.current;
      const delta = old ? head.total - old.total : 0;
      const from = !follow.current && point ? Math.max(0, head.total - 1 - point.ordinal) : 0;
      const offset =
        !follow.current && point
          ? old && delta >= 0
            ? Math.max(0, Math.min(old.offset + delta, from), from - limit + 1)
            : Math.max(0, from - 2)
          : 0;
      const target = Math.min(
        head.total - offset,
        limit,
        Math.max(head.items.length, old?.items.length ?? 0, from - offset + 2),
      );
      const items: Thread['items'] = [];
      let next: number | null = offset;
      while (next !== null && items.length < target) {
        const row: Thread =
          next === 0
            ? head
            : await request<Thread>({ action: 'thread', session, after: next, watermark: head.cursor });
        if (turn !== sequence.current) return;
        if (
          row.cursor !== head.cursor ||
          row.total !== head.total ||
          !row.items.length ||
          (row.next !== null && row.next <= next)
        )
          throw Error('CONFLICT');
        items.push(...row.items);
        next = row.next;
      }
      if (items.length > limit) {
        items.length = limit;
        next = offset + limit;
      }
      if (point && !follow.current && !items.some((r) => r.id === point.id)) {
        bookmarks.delete(session);
        anchor.current = undefined;
        follow.current = true;
        view({ ...head, offset: 0 });
      } else view({ ...head, offset, items, next: head.total === 0 ? null : next });
      title(head.current.title);
      if (delta > 0 && !follow.current) attention(true);
    }
    void read().catch((e) => {
      if (turn !== sequence.current) return;
      returning.current = false;
      if (e instanceof Error && e.message === 'DENIED') {
        bookmarks.delete(session);
        view(undefined);
        unavailable();
      } else if (!(e instanceof Error && e.message === 'CONFLICT' && current.current)) error(e);
    });
    return () => {
      sequence.current++;
    };
  }, [epoch, session, request, title, unavailable, error, bookmarks]);

  useLayoutEffect(() => {
    const node = scroller.current;
    current.current = thread;
    if (!thread || !node) return;
    if (!thread.offset) returning.current = false;
    if (follow.current) node.scrollTop = node.scrollHeight;
    else if (anchor.current) {
      const a = anchor.current;
      const item = Array.from(node.querySelectorAll<HTMLElement>('[data-turn]')).find(
        (e) => e.dataset['turn'] === a.id,
      );
      if (item) node.scrollTop += item.getBoundingClientRect().top - node.getBoundingClientRect().top - a.top;
    }
  }, [thread]);

  useLayoutEffect(() => {
    if (!events.length || !scroller.current) return;
    if (follow.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    else attention(true);
  }, [events]);

  async function page(older: boolean) {
    if (!thread || paging || returning.current) return;
    const after = older ? thread.next : Math.max(0, thread.offset - 4);
    if (after === null || (!older && !thread.offset)) return;
    const turn = ++sequence.current;
    busy(true);
    try {
      const row = await request<Thread>({ action: 'thread', session, after, watermark: thread.cursor });
      if (turn !== sequence.current) return;
      if (
        row.cursor !== thread.cursor ||
        row.total !== thread.total ||
        !row.items.length ||
        (row.next !== null && row.next <= after)
      )
        throw Error('CONFLICT');
      follow.current = false;
      remember();
      const items = older
        ? [...thread.items, ...row.items].slice(-limit)
        : [...row.items.slice(0, thread.offset - after), ...thread.items].slice(0, limit);
      const offset = older ? after + row.items.length - items.length : after;
      const end = offset + items.length;
      view({ ...thread, items, offset, next: end === thread.total ? null : end });
    } catch (e) {
      if (turn === sequence.current) {
        error(e);
        refresh();
      }
    } finally {
      if (turn === sequence.current) busy(false);
    }
  }
  function latest() {
    follow.current = true;
    anchor.current = undefined;
    bookmarks.delete(session);
    attention(false);
    if (thread?.offset || paging) {
      // Invalidate an in-flight historical window before the project refresh.
      // A late scroll from that window must not detach the new head.
      ++sequence.current;
      returning.current = true;
      refresh();
    } else if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }
  function scroll() {
    const d = scroller.current;
    if (!d?.clientHeight || returning.current) return;
    follow.current = !thread?.offset && d.scrollHeight - d.scrollTop - d.clientHeight < 72;
    if (follow.current) attention(false);
    remember();
  }
  return { scroller, scroll, thread, more, page, paging, latest };
}

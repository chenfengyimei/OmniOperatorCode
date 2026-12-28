import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Thread, Timeline, Tools } from './channel.js';
import { conversationName } from './request-text.js';
import { readPoint } from './turn-recovery.js';
import type { Bookmark } from './channel.js';
export type { Bookmark };

// "after" counts from newest. Bookmarks count from oldest so appended turns
// don't shift the reader. A Worker introduction belongs to its original run.
type Window = Thread & { offset: number };
type Options = {
  session: string;
  targetRun: string;
  epoch: number;
  tools: Tools;
  events: Timeline['events'];
  title: (name: string) => void;
  bookmarks: Map<string, Bookmark>;
  bookmarkChanged: (point: Bookmark | undefined) => void;
  introRun: string | undefined;
  unavailable: () => void;
};
const limit = 24;

// The UI keeps a short activity list. A streamed answer occupies one
// position per run, independent of how the provider split its text.
// Completion always comes from the authoritative thread, never this view.
export function mergeTimeline(previous: Timeline['events'], page: Timeline['events'], through: number) {
  const rows = previous.slice();
  let last = rows.at(-1)?.sequence ?? 0;
  for (const event of page) {
    if (event.sequence <= last || event.sequence > through) continue;
    last = event.sequence;
    if (event.run && event.kind === 'run.text' && event.text !== undefined) {
      const i = rows.findIndex(
        (row) => row.run === event.run && row.kind === 'run.text' && row.session === event.session,
      );
      const text = (i < 0 ? '' : (rows.splice(i, 1)[0]?.text ?? '')) + event.text;
      rows.push({ ...event, text: text.slice(0, 32768) });
    } else rows.push(event);
  }
  return rows.slice(-160);
}

export function checkPage(
  row: { cursor: number; total: number; next: number | null; items: unknown[] },
  after: number,
  total: number,
  cursor: number,
) {
  const end = after + row.items.length;
  if (
    !Number.isSafeInteger(total) ||
    total < 0 ||
    !Number.isSafeInteger(cursor) ||
    cursor < 0 ||
    row.cursor !== cursor ||
    row.total !== total ||
    row.items.length > 4 ||
    end > total ||
    (after < total && !row.items.length) ||
    row.next !== (end === total ? null : end)
  )
    throw Error('CONFLICT');
}
function checkTurns(row: Thread, session: string, after: number, head: Thread) {
  if (row.current.id !== session || row.items.some((r) => r.session !== session)) throw Error('DENIED');
  checkPage(row, after, head.total, head.cursor);
}

export function useHistory({
  session,
  targetRun,
  epoch,
  tools: { request, error, refresh, project, lang: en },
  events,
  title,
  bookmarks,
  bookmarkChanged,
  introRun,
  unavailable,
}: Options) {
  const [thread, view] = useState<Window>();
  const [headPage, trackHead] = useState<Thread>();
  const [paging, busy] = useState(false);
  const [more, attention] = useState(false);
  const current = useRef<Window | undefined>(undefined);
  const sequence = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(!bookmarks.has(session));
  const returning = useRef(false);
  const anchor = useRef(bookmarks.get(session));
  const positioned = useRef('');

  const save = useCallback(
    (point?: Bookmark) => {
      const previous = bookmarks.get(session);
      if (previous?.id === point?.id && previous?.ordinal === point?.ordinal && previous?.top === point?.top)
        return;
      bookmarks.delete(session);
      if (point) {
        if (bookmarks.size >= 64) bookmarks.delete(bookmarks.keys().next().value ?? '');
        bookmarks.set(session, point);
      }
      bookmarkChanged(point);
    },
    [session, bookmarks, bookmarkChanged],
  );

  const remember = useCallback(() => {
    const node = scroller.current;
    const win = current.current;
    if (!node?.clientHeight || (!win && (!introRun || session))) return;
    if (follow.current) {
      save();
      anchor.current = undefined;
      return;
    }
    const top = node.getBoundingClientRect().top;
    const rows = node.querySelectorAll<HTMLElement>('[data-turn]');
    for (const [i, element] of rows.entries()) {
      const rect = element.getBoundingClientRect();
      if (rect.bottom <= top) continue;
      // Prefer the next visible heading over the end of a clipped answer.
      // Wrapping that answer on a split view must not push the heading down.
      const next = rows[i + 1];
      if (rect.top < top && next && next.getBoundingClientRect().top - top < node.clientHeight / 3) continue;
      const id = element.dataset['turn'];
      if (!id) break;
      // Queued rows live beside the editor, and removed rows are hidden.
      // A DOM position therefore isn't a journal position.
      const index = win?.items.findIndex((item) => item.id === id) ?? -1;
      if (index < 0 && id !== introRun) continue;
      const point = {
        id,
        top: Math.round(rect.top - top),
        ordinal: win && index >= 0 ? win.total - win.offset - 1 - index : 0,
      };
      anchor.current = point;
      save(point);
      break;
    }
  }, [introRun, save, session]);

  const followTail = useCallback(
    (node: HTMLDivElement) => {
      // An empty conversation has no message tail. Resizing must never
      // scroll the welcome actions off the top of a short window.
      if (node.firstElementChild?.querySelector(':scope > .welcome')) return;
      const active = node.ownerDocument.activeElement;
      // A reply can grow between keyboard focus and the browser's scroll event.
      // Don't move an actionable control above the pane while it still has focus.
      if (active && active !== node && node.contains(active)) {
        const distance = node.scrollHeight - node.clientHeight - node.scrollTop;
        if (
          distance > 0 &&
          active.getBoundingClientRect().top - distance < node.getBoundingClientRect().top
        ) {
          follow.current = false;
          remember();
          attention(true);
          return;
        }
      }
      node.scrollTop = node.scrollHeight;
    },
    [remember],
  );

  useEffect(() => {
    if (!epoch || !session) return;
    const turn = ++sequence.current;
    if (!targetRun) positioned.current = '';
    busy(false);
    async function read() {
      // Stage the complete visible window at one watermark. Never append a
      // late page to a new head, even when a different conversation changed.
      const head = await request<Thread>({ action: 'thread', session, after: 0, watermark: 0 });
      if (turn !== sequence.current) return;
      checkTurns(head, session, 0, head);
      trackHead((old) => (old?.current.id === session && old.cursor === head.cursor ? old : head));
      const old = current.current;
      const jump = !returning.current && !!targetRun && positioned.current !== targetRun;
      if (!returning.current && !jump && old?.current.id === session && old.cursor === head.cursor) return;
      if (jump) {
        // Inbox links may target a much older turn, even in the open chat.
        // A stale locator must never erase the local draft or select a sibling.
        try {
          const index = head.items.findIndex((r) => r.id === targetRun);
          const ordinal =
            index >= 0
              ? head.total - 1 - index
              : (await readPoint(request, project, session, targetRun)).ordinal;
          if (turn !== sequence.current) return;
          if (ordinal >= head.total) throw Error('CONFLICT');
          follow.current = ordinal === head.total - 1;
          attention(!follow.current);
          anchor.current = follow.current ? undefined : { id: targetRun, ordinal, top: 12 };
        } catch (reason) {
          if (turn !== sequence.current) return;
          error(reason);
        }
      }
      const point = anchor.current;
      const delta = old ? head.total - old.total : 0;
      const from = !follow.current && point ? Math.max(0, head.total - 1 - point.ordinal) : 0;
      // Keep the latest two pages together when returning from an active Worker.
      const offset =
        !follow.current && point && from >= 8
          ? !jump && old && delta >= 0
            ? Math.max(0, Math.min(old.offset + delta, from), from - limit + 1)
            : Math.max(0, from - 2)
          : 0;
      const queued = new Set(head.queue?.map((item) => item.id));
      const capacity = limit + queued.size;
      const target = Math.min(
        head.total - offset,
        capacity,
        Math.max(head.items.length, queued.size + 2, (!jump && old?.items.length) || 0, from - offset + 2),
      );
      const items: Thread['items'] = [];
      let next: number | null = offset;
      while (
        next !== null &&
        (items.length < target ||
          (items.length < capacity &&
            (!items.some((r) => r.routed !== 'removed' && !queued.has(r.id)) ||
              (!offset && head.activeWork && !items.some((r) => r.id === head.activeWork)))))
      ) {
        const row: Thread =
          next === 0
            ? head
            : await request<Thread>({ action: 'thread', session, after: next, watermark: head.cursor });
        if (turn !== sequence.current) return;
        checkTurns(row, session, next, head);
        items.push(...row.items);
        next = row.next;
      }
      if (items.length > capacity) {
        items.length = capacity;
        next = offset + capacity;
      }
      if (jump) positioned.current = targetRun;
      if (
        point &&
        point.id !== introRun &&
        !follow.current &&
        items[head.total - offset - 1 - point.ordinal]?.id !== point.id
      ) {
        if (jump) error(Error('CONFLICT'));
        save();
        anchor.current = undefined;
        follow.current = true;
        view({ ...head, offset: 0 });
      } else view({ ...head, offset, items, next: head.total === 0 ? null : next });
      title(conversationName(head.current, en));
      if (delta > 0 && !follow.current) attention(true);
    }
    void read().catch((e) => {
      if (turn !== sequence.current) return;
      returning.current = false;
      if (e instanceof Error && e.message === 'DENIED') {
        save();
        view(undefined);
        unavailable();
      } else if (!(e instanceof Error && e.message === 'CONFLICT' && current.current)) error(e);
    });
    return () => {
      sequence.current++;
    };
  }, [epoch, session, targetRun, project, request, title, unavailable, error, save, introRun, en]);

  const restorePosition = useCallback(
    (node: HTMLDivElement) => {
      if (follow.current) return followTail(node);
      const point = anchor.current;
      if (!point) return;
      const item = Array.from(node.querySelectorAll<HTMLElement>('[data-turn]')).find(
        (e) => e.dataset['turn'] === point.id,
      );
      if (item)
        node.scrollTop += item.getBoundingClientRect().top - node.getBoundingClientRect().top - point.top;
    },
    [followTail],
  );
  useLayoutEffect(() => {
    const node = scroller.current;
    current.current = thread;
    if (!node || (!thread && (session || !introRun || follow.current))) return;
    if (!thread?.offset) returning.current = false;
    restorePosition(node);
  }, [thread, restorePosition, session, introRun]);

  useLayoutEffect(() => {
    if (!events.length || !scroller.current) return;
    if (follow.current) followTail(scroller.current);
    else attention(true);
  }, [events, followTail]);

  async function page(older: boolean) {
    if (!thread || paging || returning.current) return;
    const after = older ? thread.next : Math.max(0, thread.offset - 4);
    if (after === null || (!older && !thread.offset)) return;
    const turn = ++sequence.current;
    busy(true);
    try {
      // The byte limit can yield a one-turn page. Fetch the complete gap
      // before swapping the window, even when moving towards newer turns.
      const adjacent: Thread['items'] = [];
      do {
        const start = after + adjacent.length;
        const row = await request<Thread>({
          action: 'thread',
          session,
          after: start,
          watermark: thread.cursor,
        });
        if (turn !== sequence.current) return;
        checkTurns(row, session, start, thread);
        adjacent.push(...(older ? row.items : row.items.slice(0, thread.offset - start)));
      } while (!older && after + adjacent.length < thread.offset);
      follow.current = false;
      remember();
      const items = older
        ? [...thread.items, ...adjacent].slice(-limit)
        : [...adjacent, ...thread.items].slice(0, limit);
      const offset = older ? after + adjacent.length - items.length : after;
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
    save();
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
  // A verified approval and a streamed answer can grow after thread render.
  useLayoutEffect(() => {
    const node = scroller.current;
    const feed = node?.firstElementChild;
    if (!node || !feed) return;
    let width = node.clientWidth;
    const observer = new ResizeObserver(() => {
      if (!node.clientHeight) return;
      if (follow.current || width !== node.clientWidth) restorePosition(node);
      width = node.clientWidth;
    });
    observer.observe(feed);
    observer.observe(node);
    return () => observer.disconnect();
  }, [restorePosition]);
  return { scroller, scroll, thread, headPage, more, page, paging, latest };
}

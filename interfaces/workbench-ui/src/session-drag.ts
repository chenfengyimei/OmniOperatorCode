import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import type { SessionRow, WorkerRow, Update } from './session-directory.js';

type Item = { kind: 'session'; row: SessionRow } | { kind: 'worker'; row: WorkerRow };
type Drop = { target: string; where: 'before' | 'after' | 'inside'; update: Update };
type Drag = {
  item: Item;
  pointer: number;
  x: number;
  y: number;
  started: boolean;
  target: HTMLElement;
  timer: number;
  releaseTouch?: () => void;
  drop?: Drop | undefined;
};
function next<T extends { id: string }>(items: T[], id: string) {
  const index = items.findIndex((row) => row.id === id);
  return index < 0 ? null : (items[index + 1]?.id ?? null);
}
function destination(
  item: Item,
  target: string,
  lower: boolean,
  sessions: SessionRow[],
  workers: WorkerRow[],
): Drop | undefined {
  if (item.row.id === target) return;
  const session = sessions.find((s) => s.id === target);
  const where = lower ? 'after' : 'before';
  if (item.kind === 'session') {
    if (!session || session.pinned !== item.row.pinned) return;
    const before = lower
      ? next(
          sessions.filter((s) => s.pinned === session.pinned),
          target,
        )
      : target;
    if (before !== item.row.id)
      return { target, where, update: { kind: 'order', session: item.row.id, before } };
    return;
  }
  const worker = item.row.id;
  if (session?.family === 'super' || target === 'loose') {
    return {
      target,
      where: 'inside',
      update: { kind: 'group', worker, group: session?.id ?? null, before: null },
    };
  }
  const other = workers.find((w) => w.id === target);
  if (!other) return;
  const group = other.group;
  const before = lower
    ? next(
        workers.filter((w) => w.group === group),
        target,
      )
    : target;
  if (before !== worker) return { target, where, update: { kind: 'group', worker, group, before } };
  return undefined;
}

// Capture only after movement or a long press. Ordinary clicks, the menu
// and scrolling before the hold threshold keep their native behaviour.
export function useSessionDrag(
  sessions: SessionRow[],
  workers: WorkerRow[],
  edit: (update: Update) => void,
  disabled: boolean,
) {
  const current = useRef<Drag | undefined>(undefined);
  const [active, show] = useState<{ item: Item; drop?: Drop | undefined }>();
  const swallow = useRef(0);
  const stop = useCallback(() => {
    const drag = current.current;
    current.current = undefined;
    if (drag) {
      clearTimeout(drag.timer);
      drag.releaseTouch?.();
    }
    show(undefined);
  }, []);
  useEffect(() => {
    const cancel = () => stop();
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') stop();
    };
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', onEscape);
      if (current.current) clearTimeout(current.current.timer);
      current.current?.releaseTouch?.();
    };
  }, [stop]);
  function start(d: Drag) {
    if (
      current.current !== d ||
      !d.target.isConnected ||
      (!d.target.hasPointerCapture(d.pointer) && d.started)
    )
      return;
    d.started = true;
    d.target.setPointerCapture(d.pointer);
    show({ item: d.item });
  }
  function handlers(item: Item) {
    return {
      'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
      onKeyDown: (e: React.KeyboardEvent) => {
        if (disabled || !e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
        const row = item.row;
        const peers =
          item.kind === 'session'
            ? sessions.filter((s) => s.pinned === item.row.pinned)
            : workers.filter((w) => w.group === item.row.group);
        const down = e.key === 'ArrowDown';
        const peer = peers[peers.findIndex((s) => s.id === row.id) + (down ? 1 : -1)];
        const drop = peer && destination(item, peer.id, down, sessions, workers);
        if (drop) {
          e.preventDefault();
          edit(drop.update);
        }
      },
      onPointerDown: (e: PointerEvent<HTMLElement>) => {
        if (disabled || e.button !== 0 || !e.isPrimary) return;
        stop();
        swallow.current = 0;
        const d: Drag = {
          item,
          pointer: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          target: e.currentTarget,
          started: false,
          timer: 0,
        };
        current.current = d;
        if (e.pointerType === 'touch') {
          // Capture alone cannot stop the browser taking over a vertical pan.
          // Keep normal scrolling until a hold starts a single-finger drag.
          const pan = (event: TouchEvent) => {
            if (d.started && event.touches.length === 1 && event.cancelable) event.preventDefault();
          };
          d.target.addEventListener('touchmove', pan, { passive: false });
          d.releaseTouch = () => d.target.removeEventListener('touchmove', pan);
        }
        d.timer = window.setTimeout(() => {
          if (!d.started) start(d);
        }, 340);
      },
      onPointerMove: (e: PointerEvent<HTMLElement>) => {
        const d = current.current;
        if (!d || e.pointerId !== d.pointer) return;
        if (!d.started && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) {
          if (e.pointerType === 'touch') return stop();
          clearTimeout(d.timer);
          start(d);
        }
        if (!d.started) return;
        e.preventDefault();
        const container = d.target.closest('.sessions');
        const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-tree-id]');
        const box = el?.getBoundingClientRect();
        const edge = container?.getBoundingClientRect();
        if (container && edge)
          container.scrollTop += e.clientY < edge.top + 22 ? -12 : e.clientY > edge.bottom - 22 ? 12 : 0;
        const target = el?.dataset['treeId'];
        d.drop =
          target && box && container?.contains(el ?? null)
            ? destination(item, target, e.clientY > box.top + box.height / 2, sessions, workers)
            : undefined;
        show({ item, drop: d.drop });
      },
      onPointerUp: (e: PointerEvent) => {
        const d = current.current;
        if (!d || d.pointer !== e.pointerId) return;
        if (d.started) {
          swallow.current = performance.now() + 450;
          if (!disabled && d.drop) edit(d.drop.update);
        }
        stop();
      },
      onPointerCancel: stop,
      onLostPointerCapture: stop,
      onPointerLeave: () => {
        if (!current.current?.started) stop();
      },
      onClickCapture: (e: React.MouseEvent) => {
        if (e.detail && swallow.current > performance.now()) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      onContextMenu: (e: React.MouseEvent) => {
        if (current.current?.started) e.preventDefault();
      },
    };
  }
  return {
    handlers,
    dragging: active?.item.kind,
    marker: (id: string) =>
      active?.drop?.target === id ? active.drop.where : active?.item.row.id === id ? 'moving' : undefined,
  };
}

import type { ThreadPage, WebCommand } from '@omnioperator/wb-contracts';
import { type PointerEvent, useEffect, useRef, useState } from 'react';
import { key, NotSent, type Tools } from './channel.js';
import { bindWrite, recoverIntent } from './intent.js';
import { readPoint } from './turn-recovery.js';
import { Icon, Modal } from './ui.js';

type Queue = NonNullable<ThreadPage['queue']>;
type Mode = Extract<WebCommand, { action: 'routeMessage' }>['mode'];
type Move = Extract<WebCommand, { action: 'moveMessage' }>;
const orderOf = (rows: Queue) => rows.map(({ id, revision }) => ({ id, revision }));
export function MessageQueue({
  rows,
  session,
  tools,
  thread,
}: {
  rows: Queue;
  session: string;
  tools: Tools;
  thread: ThreadPage | undefined;
}) {
  const { lang: en, request, refresh, error, project } = tools;
  const [busy, setBusy] = useState('');
  const locked = useRef(false);
  const drag = useRef<
    { pointer: number; item: Queue[number]; order: Move['order']; frame: number } | undefined
  >(undefined);
  const [drop, highlight] = useState<{ id: string; over: string; below: boolean }>();
  const reorder = en
    ? 'Drag to reorder or press the up and down arrow keys'
    : '拖动排序，也可按上下方向键移动';
  function clearDrag() {
    if (drag.current) cancelAnimationFrame(drag.current.frame);
    drag.current = undefined;
    highlight(undefined);
  }
  useEffect(
    () => () => {
      if (drag.current) cancelAnimationFrame(drag.current.frame);
      drag.current = undefined;
    },
    [],
  );
  function start(event: PointerEvent<HTMLButtonElement>, item: Queue[number]) {
    if (locked.current || drag.current || !event.isPrimary || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointer: event.pointerId, item, order: orderOf(rows), frame: 0 };
    highlight({ id: item.id, over: item.id, below: false });
  }
  function target(node: Element, x: number, y: number) {
    const list = node.closest('.message-queue');
    const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-message]');
    return row && list?.contains(row) ? row.dataset['message'] : undefined;
  }
  function track(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || event.pointerId !== current.pointer) return;
    const { currentTarget: node, clientX: x, clientY: y } = event;
    const list = node.closest('.message-queue');
    if (!list) return;
    cancelAnimationFrame(current.frame);
    const tick = () => {
      if (drag.current !== current || !node.isConnected) return;
      const over = target(node, x, y);
      const id = current.item.id;
      const position = (value: string) => current.order.findIndex((item) => item.id === value);
      highlight({ id, over: over ?? id, below: !!over && position(over) > position(id) });
      const rect = list.getBoundingClientRect();
      const delta = y < rect.top + 14 ? -5 : y > rect.bottom - 24 ? 5 : 0;
      if (!over || !delta) return;
      const before = list.scrollTop;
      list.scrollTop += delta;
      if (list.scrollTop !== before) current.frame = requestAnimationFrame(tick);
    };
    tick();
  }
  function release(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || event.pointerId !== current.pointer) return;
    const over = target(event.currentTarget, event.clientX, event.clientY);
    clearDrag();
    if (over && over !== current.item.id) void route(current.item, { over, order: current.order });
  }
  const [detail, view] = useState<{ id: string; text: string }>();
  const selected = rows.find((item) => item.id === detail?.id);
  async function inspect(item: Queue[number]) {
    let body = item.text;
    if (item.truncated || Array.from(body).length === 512) {
      // The queue contains only a short preview. Resolve a long message by
      // its ID, including when the reader is viewing a different history page.
      try {
        let full = thread?.items.find((r) => r.session === session && r.id === item.id)?.input;
        if (!full) {
          const point = await readPoint(request, project, session, item.id);
          const head = await request<ThreadPage>({ action: 'thread', session, after: 0, watermark: 0 });
          const after = head.total - 1 - point.ordinal;
          if (after < 0 || head.current.id !== session) throw Error('CONFLICT');
          const page = after
            ? await request<ThreadPage>({ action: 'thread', session, after, watermark: head.cursor })
            : head;
          const first = page.items[0];
          if (page.cursor !== head.cursor || first?.session !== session || first.id !== item.id)
            throw Error('CONFLICT');
          full = first.input;
        }
        if (!full.startsWith(body)) throw Error('CONFLICT');
        body = full;
      } catch (e) {
        error(e);
        return;
      }
    }
    view({ id: item.id, text: body });
  }
  async function route(item: Queue[number], mode: Mode | Pick<Move, 'order' | 'over'>) {
    if (locked.current || !tools.allow('work')) return;
    const base = { key: key(), session, run: item.id, revision: item.revision };
    const command: Extract<WebCommand, { action: 'routeMessage' }> | Move =
      typeof mode === 'string'
        ? { ...base, action: 'routeMessage', target: item.target, mode }
        : { ...base, action: 'moveMessage', ...mode };
    const binding = bindWrite(project, command);
    locked.current = true;
    setBusy(item.id);
    try {
      const result = await request<{ id: string; revision: number }>(command).catch(async (e: unknown) => {
        if (e instanceof NotSent) throw e;
        const receipt = await recoverIntent(request, command, binding);
        if (receipt?.state !== 'accepted') throw Error(receipt?.reason ?? 'REVIEW');
        return { id: receipt.reference, revision: receipt.revision };
      });
      if (result.id !== item.id || result.revision !== item.revision + 1) throw Error('REVIEW');
    } catch (e) {
      error(e);
    } finally {
      locked.current = false;
      setBusy('');
      refresh();
    }
  }
  return (
    <section className="message-queue" aria-label={en ? 'Queued messages' : '排队消息'}>
      {rows.map((item, index) => {
        const steering = item.mode === 'steer';
        const title = steering
          ? en
            ? 'Waiting for the next step. Click to queue instead.'
            : '等待下一步引导，点击改回排队'
          : en
            ? 'Guide the active Worker at the next step'
            : '在下一步引导当前 Worker';
        return (
          <div
            key={item.id}
            className="queued-message"
            data-message={item.id}
            aria-busy={busy === item.id}
            data-dragging={item.id === drop?.id}
            data-drop={
              drop?.over === item.id && drop.id !== item.id ? (drop.below ? 'after' : 'before') : undefined
            }
          >
            {tools.families && rows.length > 1 ? (
              <button
                type="button"
                className="queue-grip"
                aria-label={reorder + ' · ' + (index + 1) + ' / ' + rows.length}
                title={reorder}
                disabled={!!busy}
                onPointerDown={(e) => start(e, item)}
                onPointerMove={track}
                onPointerUp={release}
                onPointerCancel={clearDrag}
                onLostPointerCapture={clearDrag}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    clearDrag();
                    return;
                  }
                  if (drag.current || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
                  e.preventDefault();
                  const over = rows[index + (e.key === 'ArrowUp' ? -1 : 1)];
                  if (over) void route(item, { over: over.id, order: orderOf(rows) });
                }}
              >
                <Icon name="grip" size={16} />
              </button>
            ) : (
              <Icon name="queue" size={14} />
            )}
            <span title={item.text}>{item.text}</span>
            {item.canSteer ? (
              <button
                type="button"
                className="guide-message"
                aria-pressed={steering}
                title={title}
                disabled={!!busy}
                onClick={() => void route(item, steering ? 'queue' : 'steer')}
              >
                <Icon name={steering ? 'history' : 'guide'} size={14} />
                {steering ? (en ? 'Steering…' : '等待引导') : en ? 'Steer' : '引导'}
              </button>
            ) : (
              <small>{en ? 'Queued' : '已排队'}</small>
            )}
            <button
              type="button"
              disabled={!!busy}
              title={en ? 'Remove from queue' : '移出队列'}
              aria-label={en ? 'Remove from queue' : '移出队列'}
              onClick={() => void route(item, 'remove')}
            >
              <Icon name="trash" size={15} />
            </button>
            <button
              type="button"
              aria-label={en ? 'Message details' : '查看排队消息'}
              title={en ? 'Message details' : '查看排队消息'}
              onClick={() => void inspect(item)}
            >
              <Icon name="more" size={15} />
            </button>
          </div>
        );
      })}
      {selected && (
        <Modal title={en ? 'Message details' : '排队消息'} close={() => view(undefined)}>
          <p className="queue-detail">{detail?.text}</p>
          <p className="muted">
            {selected.mode === 'steer'
              ? en
                ? 'The Worker will receive this at its next available step. Otherwise it stays queued.'
                : 'Worker 会在下一个可调整的步骤接收这条消息。如果本轮已结束，消息会继续排队。'
              : en
                ? 'This message will run in order after the current task.'
                : '当前任务结束后，这条消息会按队列中的顺序执行。'}
          </p>
          {selected.workerId && <small>Worker · {selected.workerId}</small>}
        </Modal>
      )}
    </section>
  );
}

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Request, Thread } from './channel.js';
import { checkPage } from './history.js';
import type { ModelTuning } from './model-config.js';
import { presetLabel, promptSize, windowIndex, windowPresets } from '@omnioperator/workbench-client';
import { format, Icon } from './ui.js';

export function ContextMeter({
  en,
  head,
  text,
  mode,
  reference,
  request,
  tuning,
}: {
  en: boolean;
  head: Thread | undefined;
  text: string;
  mode: import('./channel.js').Run['mode'];
  reference: boolean;
  request: Request;
  tuning: ModelTuning;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [peek, setPeek] = useState(false);
  const [extended, store] = useState<Thread>();
  const limit = tuning.contextWindow ?? tuning.maximum;
  const presets = windowPresets(tuning.maximum);
  const index = windowIndex(limit, presets);
  const length = presetLabel(limit, tuning.maximum);
  const selected = en ? length + ' context' : length + ' 上下文';
  const apply = (next: number) => {
    const value = presets[next];
    if (value !== undefined && (value !== limit || tuning.customWindow)) tuning.setWindow(value);
  };
  const show = open || peek;

  // Lazy, snapshot-bound expansion. The host's last request measurement
  // remains available even when the entire conversation isn't loaded.
  useEffect(() => {
    if (!show || !head || head.next === null || head.items.some((row) => row.state === 'running')) return;
    if (extended?.cursor === head.cursor && extended.current.id === head.current.id) return;
    let live = true;
    const session = head.current.id;
    async function extend(first: Thread) {
      const page = { ...first, items: [...first.items] };
      for (let n = 0; n < 3 && page.next !== null; n++) {
        const after = page.next;
        const more = await request<Thread>({ action: 'thread', session, after, watermark: first.cursor });
        if (!live || more.current.id !== session || more.items.some((row) => row.session !== session)) return;
        checkPage(more, after, first.total, first.cursor);
        page.items.push(...more.items);
        page.next = more.next;
      }
      if (live) store(page);
    }
    void extend(head).catch(() => {});
    return () => {
      live = false;
    };
  }, [head, extended, request, show]);

  const view =
    extended && extended.cursor === head?.cursor && extended.current.id === head.current.id ? extended : head;
  const size = promptSize(text, mode === 'plan', view, limit);
  const last = head?.contextUsage;
  const ratio = size.ratio;
  const percent = ratio > 0 && ratio < 0.01 ? '<1%' : Math.round(ratio * 1000) / 10 + '%';
  const name = en ? 'Context window' : '上下文窗口';
  const label = (en ? 'Estimated context usage · ' : '上下文预计占用 · ') + percent;
  const close = () => {
    trigger.current?.focus({ preventScroll: true });
    setOpen(false);
    setPeek(false);
  };
  useLayoutEffect(() => {
    if (!show || !anchor.current || !bubble.current) return;
    const root = anchor.current,
      box = bubble.current;
    const place = () => {
      const r = root.getBoundingClientRect();
      box.style.left =
        Math.max(
          8,
          Math.min(
            document.documentElement.clientWidth - box.offsetWidth - 8,
            r.left + (r.width - box.offsetWidth) / 2,
          ),
        ) + 'px';
      const above = r.top >= innerHeight - r.bottom;
      box.style.maxHeight = Math.max(72, (above ? r.top : innerHeight - r.bottom) - 14) + 'px';
      box.style.top = above ? 'auto' : r.bottom + 6 + 'px';
      box.style.bottom = above ? innerHeight - r.top + 6 + 'px' : 'auto';
    };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !root.contains(event.target)) {
        setOpen(false);
        setPeek(false);
      }
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (!event.isComposing && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (open) trigger.current?.focus({ preventScroll: true });
        setOpen(false);
        setPeek(false);
      }
    };
    place();
    const resize = new ResizeObserver(place);
    resize.observe(box);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    window.addEventListener('pointerdown', outside);
    window.addEventListener('focusin', outside);
    window.addEventListener('keydown', dismissOnEscape, true);
    return () => {
      resize.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('focusin', outside);
      window.removeEventListener('keydown', dismissOnEscape, true);
    };
  }, [open, show]);
  return (
    <div className="context-meter" ref={anchor}>
      <button
        ref={trigger}
        type="button"
        className="window-trigger"
        aria-label={name + ' · ' + label}
        aria-haspopup={tuning.activeModel ? 'dialog' : undefined}
        aria-expanded={open}
        aria-describedby={peek && !open ? id : undefined}
        aria-controls={open ? id : undefined}
        onMouseEnter={() => setPeek(true)}
        onMouseLeave={() => setPeek(false)}
        onFocus={() => setPeek(true)}
        onBlur={() => setPeek(false)}
        onClick={() => {
          if (open) close();
          else if (tuning.activeModel) {
            setOpen(true);
            setPeek(false);
          }
        }}
      >
        <svg
          width="19"
          height="19"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.3"
          aria-hidden="true"
        >
          <circle cx="10" cy="10" r="7.5" opacity=".42" />
          <circle
            cx="10"
            cy="10"
            r="7.5"
            pathLength="100"
            stroke={ratio >= 0.9 ? 'var(--warn)' : 'var(--brand)'}
            strokeDasharray={ratio * 100 + ' 100'}
            transform="rotate(-90 10 10)"
            strokeLinecap={ratio ? 'round' : 'butt'}
          />
        </svg>
      </button>
      {show && (
        <div
          id={id}
          {...(open ? { role: 'dialog', 'aria-label': name } : { role: 'tooltip' })}
          className={'context-bubble' + (open ? ' window-panel' : '')}
          ref={bubble}
        >
          <div className="window-row window-title">
            <span>{en ? 'Context usage' : '上下文用量'}</span>
            {open && (
              <button type="button" aria-label={en ? 'Close' : '关闭'} onClick={close}>
                <Icon name="close" size={16} />
              </button>
            )}
          </div>
          <div className="window-usage">
            <strong>{percent}</strong>
            <span>
              {en ? 'Est. ' : '预估 '}
              {format(size.total)} / {format(limit)} Token
            </span>
          </div>
          <div className="window-track" aria-hidden="true">
            <span style={{ width: Math.min(1, size.history / limit) * 100 + '%' }} />
            <span style={{ width: Math.min(1, size.draft / limit) * 100 + '%' }} />
          </div>
          <div className="window-row">
            <span className="window-key">
              {en ? 'History' : '近期对话'} · {size.turns}
              {en ? ' turns' : ' 轮'}
            </span>
            <span>{format(size.history)}</span>
          </div>
          <div className="window-row">
            <span className="window-key window-draft">{en ? 'Draft' : '当前输入'}</span>
            <span>{format(size.draft)}</span>
          </div>
          {size.total >= limit && (
            <small className="window-warning">
              {size.draft >= limit
                ? en
                  ? 'Increase the window or shorten your draft.'
                  : '请调大窗口或缩短消息。'
                : en
                  ? 'Older messages will be compressed.'
                  : '发送时会压缩较早的问答。'}
            </small>
          )}
          {(reference || size.partial) && (
            <small>
              {en
                ? 'Unloaded history and pending references excluded.'
                : '未计入未加载的历史或待拼接的引用。'}
            </small>
          )}
          {open && last && (
            <details className="window-last">
              <summary>
                {en ? 'Last request' : '上次请求'}
                <span>
                  {last.input === undefined
                    ? en
                      ? 'Estimate'
                      : '估算'
                    : (en ? 'Input ' : '实际输入 ') + format(last.input)}
                </span>
              </summary>
              <small>
                {en ? 'Estimated · System ' : '估算 · 系统 '}
                {format(last.system)} · {en ? 'Tools ' : '工具 '}
                {format(last.tools)} · {en ? 'Messages ' : '消息 '}
                {format(last.messages)}
              </small>
              <small>
                {en ? 'Reserved output ' : '预留输出 '}
                {format(last.output)} · {en ? 'Window ' : '窗口 '}
                {format(last.window)}
              </small>
              <small>
                {en ? 'History · ' : '历史 · '}
                {last.kept}
                {en ? ' full' : ' 轮完整'} · {last.excerpts}
                {en ? ' excerpts' : ' 轮摘录'} · {last.omitted}
                {en ? ' omitted' : ' 轮未带入'}
              </small>
            </details>
          )}
          {open && (
            <div className="window-limit">
              <output aria-live="polite" htmlFor={id + '-range'}>
                {selected}
              </output>
              <input
                type="range"
                id={id + '-range'}
                disabled={!tuning.enabled}
                min={0}
                max={presets.length - 1}
                step={1}
                value={index}
                autoComplete="off"
                aria-label={en ? 'Adjust window' : '调整上下文长度'}
                aria-valuetext={selected}
                style={{ backgroundSize: (index * 100) / (presets.length - 1) + '% 100%' }}
                onChange={(e) => apply(e.currentTarget.valueAsNumber)}
                onPointerUp={(e) => apply(e.currentTarget.valueAsNumber)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                  }
                  if (e.key === 'Home') apply(0);
                  if (e.key === 'End') apply(presets.length - 1);
                }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

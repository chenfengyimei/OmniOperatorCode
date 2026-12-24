import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Request, Thread } from './channel.js';
import { checkPage } from './history.js';
import type { ModelTuning } from './model-config.js';
import {
  minimumWindow,
  parseWindow,
  presetLabel,
  promptSize,
  windowLabel,
  windowPresets,
} from './prompt-size.js';
import { format } from './ui.js';

export function ContextMeter({
  en,
  head,
  text,
  mode,
  reference,
  provider,
  request,
  tuning,
}: {
  en: boolean;
  head: Thread | undefined;
  text: string;
  mode: import('./channel.js').Run['mode'];
  reference: boolean;
  provider: string | undefined;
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
  const [draft, setDraft] = useState('');
  const limit = tuning.contextWindow ?? tuning.maximum;
  const parsed = parseWindow(draft, tuning.maximum);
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
  const preview = open && parsed ? parsed : limit;
  const size = promptSize(text, mode === 'plan', view, preview);
  const last = head?.contextUsage;
  const ratio = size.ratio;
  const percent = ratio > 0 && ratio < 0.01 ? '<1%' : Math.round(ratio * 100) + '%';
  const name = en ? 'Context window' : '上下文窗口';
  const label = (en ? 'Estimated context usage · ' : '上下文预计占用 · ') + percent;
  const close = () => {
    trigger.current?.focus({ preventScroll: true });
    setOpen(false);
    setPeek(false);
  };
  const apply = () => {
    if (!parsed) return;
    tuning.setWindow(parsed);
    close();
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
        aria-haspopup={tuning.enabled ? 'dialog' : undefined}
        aria-expanded={open}
        aria-describedby={peek && !open ? id : undefined}
        aria-controls={open ? id : undefined}
        onMouseEnter={() => setPeek(true)}
        onMouseLeave={() => setPeek(false)}
        onFocus={() => setPeek(true)}
        onBlur={() => setPeek(false)}
        onClick={() => {
          if (open) close();
          else if (tuning.enabled) {
            setDraft(String(limit));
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
          <div className="window-row">
            <b>{en ? 'Context usage' : '上下文占用'}</b>
            <strong>{percent}</strong>
          </div>
          <div className="window-row">
            <span>
              {preview !== limit ? (en ? 'Preview' : '调整后预估') : en ? 'Estimated text' : '文本预估'}
            </span>
            <b aria-live="polite">
              {format(size.total)} / {format(preview)} Token
            </b>
          </div>
          <div className="window-track">
            <span style={{ width: ratio * 100 + '%' }} />
          </div>
          <div className="window-row">
            <span>
              {en ? 'History' : '近期对话'} · {size.turns}
              {en ? ' turns' : ' 轮'}
            </span>
            <span>{format(size.history)}</span>
          </div>
          <div className="window-row">
            <span>{en ? 'Draft' : '当前输入'}</span>
            <span>{format(size.draft)}</span>
          </div>
          {size.total >= preview && (
            <small className="window-warning">
              {size.draft >= preview
                ? en
                  ? 'The draft alone may exceed this window. Increase it or shorten the message.'
                  : '当前输入可能已超出窗口，请调大窗口或缩短消息。'
                : en
                  ? 'Older exchanges will be shortened. Your original chat stays intact.'
                  : '发送时会压缩较早的问答，会话原文保留。'}
            </small>
          )}
          {last && (
            <>
              <div className="window-row window-last">
                <b>{en ? 'Last request' : '上次请求'}</b>
                <span>
                  {last.input === undefined
                    ? en
                      ? 'Estimate'
                      : '估算'
                    : (en ? 'Input ' : '实际输入 ') + format(last.input)}
                </span>
              </div>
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
            </>
          )}
          {(reference || size.partial) && (
            <small>
              {en
                ? 'Excludes unloaded history and pending references.'
                : '未计入未加载的历史或待拼接的引用。'}
            </small>
          )}
          {open && (
            <>
              <div className="window-row window-limit">
                <b>{en ? 'Compression threshold' : '自动压缩阈值'}</b>
                <span>
                  {tuning.known ? (en ? 'Maximum ' : '上限 ') : en ? 'Conservative limit ' : '保守上限 '}
                  {windowLabel(tuning.maximum)}
                </span>
              </div>
              <div className="window-presets">
                {windowPresets(tuning.maximum).map((n) => (
                  <button
                    key={n}
                    type="button"
                    title={format(n) + ' Token'}
                    aria-pressed={parsed === n}
                    onClick={() => setDraft(String(n))}
                  >
                    {presetLabel(n, tuning.maximum)}
                  </button>
                ))}
              </div>
              <input
                type="range"
                min={minimumWindow}
                max={tuning.maximum}
                step={1}
                value={parsed ?? limit}
                aria-label={en ? 'Adjust window' : '调整上下文长度'}
                autoComplete="off"
                onChange={(e) => setDraft(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    apply();
                  }
                }}
              />
              <label className="window-number">
                <input
                  autoComplete="off"
                  type="text"
                  inputMode="decimal"
                  spellCheck={false}
                  maxLength={16}
                  placeholder="55.5k"
                  value={draft}
                  aria-invalid={!parsed}
                  aria-label={en ? 'Custom token count' : '自定义 Token 数'}
                  onChange={(e) => setDraft(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!e.nativeEvent.isComposing) apply();
                    }
                  }}
                />
                <span>Token</span>
              </label>
              {parsed ? (
                <small>
                  {en
                    ? 'Use an integer or 55.5k. History is shortened first to reserve output and tools.'
                    : '可输入整数或 55.5k。预留回复与工具空间后，优先压缩较早的问答。'}
                </small>
              ) : (
                <small className="window-error" role="alert">
                  {en ? 'Enter a whole token count in ' : '请输入范围内的整数 Token 数 '}
                  {format(minimumWindow)} – {format(tuning.maximum)}
                </small>
              )}
              <div className="window-row window-actions">
                <button
                  type="button"
                  onClick={() => {
                    tuning.setWindow();
                    close();
                  }}
                >
                  {en ? 'Use model default' : '恢复模型默认'}
                </button>
                <button className="primary" type="button" disabled={!parsed} onClick={apply}>
                  {en ? 'Apply' : '应用'}
                </button>
              </div>
            </>
          )}
          {!open && tuning.enabled && (
            <small>{en ? 'Click to adjust the context window.' : '点击调整上下文长度。'}</small>
          )}
          {provider && (
            <small>
              {en
                ? 'Text estimates use UTF-8 bytes and message overhead. Actual token counts and billing depend on the provider.'
                : '按 UTF-8 字节和消息开销保守估算，实际 Token 数和费用以供应商为准。'}
            </small>
          )}
        </div>
      )}
    </div>
  );
}

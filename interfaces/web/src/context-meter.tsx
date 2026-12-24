import { engineeringMode } from './mode-info.ts';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Request, Thread } from './channel.js';
import { checkPage } from './history.js';
import { promptSize } from './prompt-size.js';
import { format } from './ui.js';

export function ContextMeter({
  en,
  head,
  text,
  mode,
  reference,
  provider,
  request,
}: {
  en: boolean;
  head: Thread | undefined;
  text: string;
  mode: import('./channel.js').Run['mode'];
  reference: boolean;
  provider: string | undefined;
  request: Request;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const tooltip = useId();
  const [show, toggle] = useState(false);
  const [extended, store] = useState<Thread>();
  // Read at most three more pages in the same snapshot. Never borrow
  // history from the older page the user is currently reading.
  useEffect(() => {
    if (!head || head.next === null || head.items.some((row) => row.state === 'running')) return;
    let live = true;
    const session = head.current.id;
    async function extend(first: Thread) {
      const page = { ...first, items: [...first.items] };
      for (let n = 0; n < 3 && page.next !== null && promptSize('', false, page).partial; n++) {
        const after = page.next;
        const more = await request<Thread>({ action: 'thread', session, after, watermark: first.cursor });
        if (!live || more.current.id !== session || more.items.some((row) => row.session !== session)) return;
        checkPage(more, after, first.total, first.cursor);
        page.items.push(...more.items);
        page.next = more.next;
      }
      if (live) store(page);
    }
    void extend(head).catch(() => {}); // Keep the partial estimate on a stale cursor.
    return () => {
      live = false;
    };
  }, [head, request]);
  const size = promptSize(
    text,
    mode === 'plan',
    extended && extended.cursor === head?.cursor && extended.current.id === head.current.id ? extended : head,
  );
  const amount = size.ratio > 0 && size.ratio < 0.01 ? '<1%' : Math.round(size.ratio * 100) + '%';
  const label = (en ? 'Estimated context usage · ' : '上下文预计占用 · ') + amount;
  useLayoutEffect(() => {
    if (!show || !anchor.current || !bubble.current) return;
    const root = anchor.current,
      box = bubble.current;
    const place = () => {
      const r = root.getBoundingClientRect();
      box.style.left =
        Math.max(8, Math.min(innerWidth - box.offsetWidth - 8, r.left + (r.width - box.offsetWidth) / 2)) +
        'px';
      box.style.bottom =
        Math.max(8, Math.min(innerHeight - box.offsetHeight - 8, innerHeight - r.top + 6)) + 'px';
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [show]);
  return (
    <span className="context-meter" ref={anchor}>
      <span
        role="img"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: expose the same read-only tooltip to keyboard users.
        tabIndex={0}
        aria-label={label}
        aria-describedby={show ? tooltip : undefined}
        onMouseEnter={() => toggle(true)}
        onMouseLeave={() => toggle(false)}
        onFocus={() => toggle(true)}
        onBlur={() => toggle(false)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && show) {
            e.preventDefault();
            e.stopPropagation();
            toggle(false);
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
          <circle cx="10" cy="10" r="7.5" opacity=".48" />
          <circle
            cx="10"
            cy="10"
            r="7.5"
            pathLength="100"
            stroke={size.ratio >= 0.9 ? 'var(--warn)' : 'var(--brand)'}
            strokeDasharray={size.ratio * 100 + ' 100'}
            transform="rotate(-90 10 10)"
            strokeLinecap={size.ratio ? 'round' : 'butt'}
          />
        </svg>
      </span>
      {show && (
        <span id={tooltip} role="tooltip" className="context-bubble" ref={bubble}>
          <b>{label}</b>
          <span>
            {en ? 'History' : '近期对话'} <b>{size.turns} / 12</b> {en ? 'turns' : '轮'} ·{' '}
            {en ? 'Input' : '当前输入'} {format(text.length)}
          </span>
          <span>
            {en ? 'Text length' : '文本长度'}　{format(size.units)} / 8,192
          </span>
          <span>
            {en ? 'Data size' : '数据大小'}　{format(size.bytes)} / 16,384 {en ? 'bytes' : '字节'}
          </span>
          <small>
            {en
              ? 'Estimated against the workbench request limits. The model’s token count may differ.'
              : '按工作台请求上限估算，模型实际消耗的 Token 可能不同。'}
          </small>
          {(reference || size.partial) && (
            <small>
              {en ? 'Excludes unloaded history or pending references.' : '未计入未加载的历史或待拼接的引用。'}
            </small>
          )}
          {provider && (
            <>
              <small>
                {en
                  ? 'Requests can include your text, selected references and up to 12 previous exchanges, including branch context.'
                  : '请求可能包含当前文本、所选引用和最近至多 12 轮对话（含分支上下文）。'}
              </small>
              <small>
                {provider === 'local'
                  ? en
                    ? 'The local service receives the request on submit. Check its forwarding settings.'
                    : '提交后由本机服务接收，请核对转发设置。'
                  : en
                    ? 'External requests require approval. Check the destination and scope before authorizing.'
                    : '外发需授权，请先核对模型地址和披露范围。'}
              </small>
            </>
          )}
          {engineeringMode(mode) && (
            <small>
              {en ? 'Builds can include project files and isolated tests.' : '构建还涉及项目文件与隔离测试。'}
            </small>
          )}
        </span>
      )}
    </span>
  );
}

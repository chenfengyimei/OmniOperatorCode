import { type ReactNode, useEffect, useRef, useState } from 'react';

const paths = {
  panel: 'M3 4h18v16H3zM9 4v16',
  add: 'M12 5v14M5 12h14',
  down: 'm6 9 6 6 6-6',
  box: 'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5m-9 5v10',
  chat: 'M4 4h16v13H9l-5 4zM8 9h8m-8 4h5',
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6m-3-14-2 16',
  bell: 'M5 10a7 7 0 0114 0q0 5 2 7H3q2-2 2-7m5 10q2 2 4 0',
  graph: 'M9 3h6v5H9zM2 16h6v5H2zm14 0h6v5h-6zm-4-8v4H5v4m7-4h7v4',
  arcs: 'M9 5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M2 18a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0m15 0a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M6 15l4-7m3 0 5 7M8 18h8',
  send: 'M12 20V4m-7 7 7-7 7 7',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  task: 'm2 6 2 2 3-4M10 6h11M3 12h3m4 0h11M3 18h3m4 0h11',
  history: 'M3 11a9 9 0 1 1 1 6M3 5v6h6m3-4v5l4 2',
  close: 'm6 6 12 12m-12 0L18 6',
  shield: 'M12 2 3 6v5q1 8 9 11 8-3 9-11V6zM8 12l3 3 5-6',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  moon: 'M20 15A9 9 0 019 3a9 9 0 1 0 11 12Z',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
  diff: 'M4 4h16v16H4zM8 9h8m-8 6h8m-4-3v6',
  refresh: 'M20 9a8 8 0 1 0 0 6m0-12v6h-6',
  branch:
    'M6 8v8m0-1q12 1 12-7M3 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0m0 14a3 3 0 1 0 6 0 3 3 0 1 0-6 0m12-14a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  lock: 'M5 10h14v11H5zm3 0V7a4 4 0 1 1 8 0v3m-4 5v2',
  folder: 'M3 5h7l2 3h9v12H3z',
  arrow: 'm9 6 6 6-6 6',
  command: 'M8 8H5a3 3 0 1 1 3-3v14a3 3 0 1 1-3-3h14a3 3 0 1 1-3 3V5a3 3 0 1 1 3 3z',
};
export type IconName = keyof typeof paths;
export function Icon({ name, size = 17 }: { name: IconName; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 40 40" fill="none">
      <rect x="1" y="1" width="38" height="38" rx="12" fill="#2459e6" />
      <path d="m8.5 23 6.2-12h8.4l-8.6 17H9.8Z" fill="#fff" />
      <path d="m31.5 17-6.2 12h-8.4l8.6-17h4.7Z" fill="#a9d3ff" />
    </svg>
  );
}
export const format = (n: number) => new Intl.NumberFormat().format(n);
export const short = (s?: string | null) => s?.slice(0, 10) ?? '—';
export const when = (t: number) =>
  new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const states: Record<string, string> = {
  completed: '已完成',
  closed: '已关闭',
  cancelled: '已取消',
  queued: '排队中',
  running: '运行中',
  paused: '暂停',
  approval: '待审批',
  review: '待核查',
  failed: '失败',
  passed: '已通过',
  pending: '待确认',
  accepted: '已受理',
  checking: '核查中',
  declined: '未受理',
  applied: '已写回',
  restored: '已撤销',
  committed: '已提交',
  writing: '写入中',
  rejected: '已拒绝',
  active: '生效中',
  settled: '已结算',
};
export function Status({ state, en = false }: { state: string; en?: boolean }) {
  return (
    <span className="status" data-state={state}>
      {en ? state : (states[state] ?? state)}
    </span>
  );
}
export function Empty({ children, icon = 'box' }: { children: ReactNode; icon?: IconName }) {
  return (
    <div className="empty">
      <Icon name={icon} size={25} />
      <span>{children}</span>
    </div>
  );
}
export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={close}>
      <header>
        <h2>{title}</h2>
        <button type="button" onClick={close} aria-label="Close">
          <Icon name="close" />
        </button>
      </header>
      {children}
    </dialog>
  );
}
export function Text({ value }: { value: string }) {
  const parts = value.split('```');
  let offset = 0;
  return (
    <>
      {parts.map((part, i) => {
        offset += part.length + 3;
        return i % 2 ? (
          <pre key={offset}>
            <code>{part}</code>
          </pre>
        ) : (
          <div key={offset} className="text">
            {part}
          </div>
        );
      })}
    </>
  );
}
export function Detail({ data, depth = 0 }: { data: unknown; depth?: number }) {
  if (data === null || data === undefined) return <span>—</span>;
  if (typeof data !== 'object') return <span className="text">{String(data)}</span>;
  if (depth > 7) return <span>…</span>;
  return (
    <dl className="details">
      {Object.keys(data).length > 128 && (
        <div>
          <dt>…</dt>
          <dd>128 / {Object.keys(data).length}</dd>
        </div>
      )}
      {Object.entries(data)
        .slice(0, 128)
        .map(([k, v]) => (
          <div key={k}>
            <dt>{Array.isArray(data) ? Number(k) + 1 : k}</dt>
            <dd>
              <Detail depth={depth + 1} data={v} />
            </dd>
          </div>
        ))}
    </dl>
  );
}
export function Confirm({
  label,
  title,
  children,
  run,
  disabled = false,
  primary = false,
}: {
  label: string;
  title: string;
  children: ReactNode;
  run: () => Promise<void>;
  disabled?: boolean;
  primary?: boolean;
}) {
  const [show, toggle] = useState(false),
    [busy, set] = useState(false);
  return (
    <>
      <button
        type="button"
        className={primary ? 'primary' : 'outline'}
        disabled={disabled || busy}
        onClick={() => toggle(true)}
      >
        {label}
      </button>
      {show && (
        <Modal title={title} close={() => toggle(false)}>
          {children}
          <footer>
            <button type="button" onClick={() => toggle(false)}>
              取消 / Cancel
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy || disabled}
              onClick={() => {
                if (!busy) {
                  set(true);
                  toggle(false);
                  void run().finally(() => set(false));
                }
              }}
            >
              {label}
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}

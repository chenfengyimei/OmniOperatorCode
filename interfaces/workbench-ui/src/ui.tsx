import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';

const reasons: Record<string, string[]> = {
  DENIED: ['访问被拒绝，请核对本页权限和项目授权', 'Check your page permissions and project trust.'],
  INVALID: ['输入格式不符合当前操作要求', 'Check the input format.'],
  CONFLICT: ['状态已变化，请刷新并核对最新修订', 'State changed. Refresh before continuing.'],
  BUDGET: ['超过请求或执行预算，请缩小范围', 'Request or execution budget exceeded.'],
  APPROVAL: ['尚缺必要的同意或审批，请先核对审批状态', 'Check the required consent and approvals first.'],
  REVIEW: ['结果需要核查，请勿重复操作', 'Review the original operation before continuing.'],
  OPEN_LOCAL: [
    '请使用启动时打开工作台的浏览器，或展开下方说明从本机打开。',
    'Use the browser opened by the launcher or see the other options below.',
  ],
  LOCKED: ['此页面的访问权限已失效。', 'This page no longer has access.'],
  VERSION: ['版本已变更，请重新加载页面', 'Version changed. Reload the page.'],
  UNAVAILABLE: ['连接暂不可用，请检查本机服务', 'Check the local service.'],
  SEND_TIMEOUT: [
    '等待时间太长，这条消息还没发出。内容已保留，稍后可再发。',
    'Timed out before sending. Your message is still here.',
  ],
  SEND_SETTINGS_CHANGED: [
    '会话设置已更新。消息还在输入框里，请确认设置后再发送。',
    'Session settings changed. Check them before sending your saved message.',
  ],
  PREVIOUS_STOPPED: [
    '上一条修改没有完成，这条消息还没发出，内容已保留。',
    'The previous change did not finish. Your message is still here.',
  ],
  PREVIOUS_PENDING: [
    '上一条任务还在等待你的选择。这条消息还没发出，内容已保留。',
    'The previous task is waiting for your decision. Your message is still here.',
  ],
  PROJECT_CHANGED: [
    '项目仍在变化，消息没有发出。内容已保留，稍后可再发。',
    'The project is still changing. Your message was not sent and is still here.',
  ],
  QUEUE_FULL: [
    '项目队列已满，消息已保留。等任务完成或移出一条排队消息后再发送。',
    'The project queue is full. Your draft is saved. Wait for a task to finish or remove a queued message before sending again.',
  ],
  PROJECT_BUSY: [
    '这个项目还有任务没有完成。这条消息还没发出，内容已保留。',
    'Another task in this project is unfinished. Your message is still here.',
  ],
  BUILD_ENVIRONMENT: [
    '项目仍在准备中。这条消息还没发出，内容已保留。',
    'The project isolation environment is not ready. The build message stays in the composer.',
  ],
  BUILD_MODEL: [
    '此项目需要使用默认模型，消息已保留。',
    'The current model does not match the project build declaration. The build message stays in the composer.',
  ],
};
export function describe(reason: unknown, en: boolean) {
  const code = reason instanceof Error ? reason.message : String(reason);
  return (
    reasons[code]?.[en ? 1 : 0] ??
    (en ? 'No confirmed result. Inspect the original request.' : '尚未取得确定结果，请核查原操作。')
  );
}

const paths = {
  board: 'M3 3h7v8H3zM14 3h7v4h-7zM3 15h7v6H3zM14 11h7v10h-7z',
  pulse: 'M2 12h5l3-9 4 18 3-9h5',
  person: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2q0-5 8-5t8 5v2',
  check: 'M21 12a9 9 0 1 1-4-7M8 11l4 4 9-10',
  target: 'M21 12a9 9 0 1 1-9-9m5 9a5 5 0 1 1-5-5m0 5 8-8m-3-1v4h4',
  info: 'M12 11v5m0-9v.2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  panel: 'M6 4h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V7q0-3 3-3ZM9 4v16',
  pin: 'm15 3 6 6-2 1-4 4-1 5-9-9 5-1 4-4 1-2ZM9.5 14.5 3 21',
  unpin: 'M3 3l18 18M5 10l9 9 1-4M10 9l4-4 1-2 6 6-2 1-2 2M9.5 14.5 3 21',
  pencil: 'm15 5 4 4M4 20l4.5-1L21 6.5q1-1-.5-2.5L20 3.5q-1.5-1.5-2.5-.5L5 15.5Z',
  compose: 'M11 4H7q-4 0-4 4v9q0 4 4 4h9q4 0 4-4v-5M9 15l.6-3.6L17.2 4q2-2 3.6-.4t-.4 3.6L13 14.5z',
  bolt: 'M13 2 4 14h7l-1 8 10-12h-8z',
  page: 'M6 3h8l5 5v11q0 2-2 2H6q-2 0-2-2V5q0-2 2-2ZM14 3v6h5',
  add: 'M12 5v14M5 12h14',
  down: 'm6 9 6 6 6-6',
  box: 'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5m-9 5v10',
  chat: 'M7 4h10q4 0 4 4v6q0 4-4 4H9l-5 3v-4q-1-1-1-3V8q0-4 4-4ZM8 9h8m-8 4h5',
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6m-3-14-2 16',
  bell: 'M5 10a7 7 0 0114 0q0 5 2 7H3q2-2 2-7m5 10q2 2 4 0',
  graph: 'M9 3h6v5H9zM2 16h6v5H2zm14 0h6v5h-6zm-4-8v4H5v4m7-4h7v4',
  arcs: 'M9 5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M2 18a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0m15 0a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M6 15l4-7m3 0 5 7M8 18h8',
  grip: 'M4 9h16M4 15h16',
  queue: 'M4 5h15M4 10h10M4 15h4m5-1v5h7m-3-3 3 3-3 3',
  guide: 'M4 5v4q0 4 4 4h12m-5-5 5 5-5 5',
  send: 'M12 20V4m-7 7 7-7 7 7',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  task: 'm2 6 2 2 3-4M10 6h11M3 12h3m4 0h11M3 18h3m4 0h11',
  history: 'M3 11a9 9 0 1 1 1 6M3 5v6h6m3-4v5l4 2',
  close: 'm6 6 12 12m-12 0L18 6',
  shield: 'M12 2 3 6v5q1 8 9 11 8-3 9-11V6zM8 12l3 3 5-6',
  more: 'M4 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0m7 0a1 1 0 1 0 2 0 1 1 0 1 0-2 0m7 0a1 1 0 1 0 2 0 1 1 0 1 0-2 0',
  copy: 'M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2ZM16 5q0-2-2-2H5q-2 0-2 2v9q0 2 2 2',
  archive: 'M3 4h18v4H3zM5 8v12h14V8m-9 4h4',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 15v4q0 2 2 2h12q2 0 2-2v-4',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  restore: 'M5 10a8 8 0 1 1 1 7M5 4v6h6',
  moon: 'M20 15A9 9 0 019 3a9 9 0 1 0 11 12Z',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
  wrap: 'M3 6h18M3 11h13a4 4 0 1 1 0 8h-4m3-3-3 3 3 3M3 17h5',
  fold: 'M6 2l6 6 6-6M6 22l6-6 6 6M4 12h16',
  unfold: 'M6 8l6-6 6 6M6 16l6 6 6-6M4 12h16',
  split: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM12 4v16',
  unified: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 12h18',
  filter: 'M3 6h18M6 12h12M10 18h4',
  tick: 'm4 12 5 5 11-11',
  diff: 'M7 3h10q3 0 3 3v12q0 3-3 3H7q-3 0-3-3V6q0-3 3-3ZM9 9h6m-3-3v6m-3 4h6',
  refresh: 'M20 9a8 8 0 1 0 0 6m0-12v6h-6',
  branch:
    'M6 8v8m0-1q12 1 12-7M3 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0m0 14a3 3 0 1 0 6 0 3 3 0 1 0-6 0m12-14a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  unlock: 'M5 10h14v11H5zm3 0V7a4 4 0 0 1 8 0m-4 7v3',
  lock: 'M5 10h14v11H5zm3 0V7a4 4 0 1 1 8 0v3m-4 5v2',
  image:
    'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 17l5-5 4 4 4-5 5 6M8 7a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3',
  external: 'M14 4h6v6M20 4l-9 9m-1-8H4v15h15v-6',
  folder: 'M3 17V6q0-2 2-2h4l3 3h6q2 0 2 2v1M3 18l2-7h17l-2.3 7.5q-.4 1.5-2.3 1.5H5q-2 0-2-2Z',
  arrow: 'm9 6 6 6-6 6',
  command: 'M8 8H5a3 3 0 1 1 3-3v14a3 3 0 1 1-3-3h14a3 3 0 1 1-3 3V5a3 3 0 1 1 3 3z',
  up: 'm6 15 6-6 6 6',
  settings:
    'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 1 0 0-7ZM10 2h4l.6 2.4 2 .9 2.3-1.1 2 3.4-1.8 1.8.4 2.3 2.3 1.3-1 3.7-2.6.1-1.4 1.7.4 2.4-3.5 1.3-1.7-2h-1l-1.7 2-3.5-1.5.5-2.6-1.5-1.8-2.5-.3-.8-3.9 2.4-1 .4-2.1-1.6-2 2.4-3.1 2.3 1.2 2-.8Z',
  key: 'M14 7a5 5 0 1 0-1.4 3.5L21 19v-3h-3v-3h-3l-1.4-1.4A5 5 0 0 0 14 7Z',
  meter: 'M3 18a10 10 0 1 1 18 0H3ZM12 14l5-6M5 12h1M12 5v1M18 12h1',
  wallet: 'M3 7h18v12H3zM3 7l2-3h14l2 3m-3 6h5v4h-5a2 2 0 1 1 0-4',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM7 7h.1M7 17h.1',
  sliders: 'M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-5 6v4',
  palette:
    'M12 3a9 9 0 0 0 0 18h1.2a1.8 1.8 0 0 0 0-3.6h-.9a1.5 1.5 0 0 1 0-3h4.2A4.5 4.5 0 0 0 21 10.9 8.9 8.9 0 0 0 12 3Z',
  keyboard: 'M3 6h18v12H3zM6 10h.1m3 0h.1m3 0h.1m3 0h.1m3 0h.1M6 14h8m2 0h2',
  globe:
    'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18m-9 9h18M12 3c2.2 2.4 3.3 5.4 3.3 9s-1.1 6.6-3.3 9c-2.2-2.4-3.3-5.4-3.3-9S9.8 5.4 12 3Z',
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
  expired: '已过期',
  rejected: '已拒绝',
  active: '生效中',
  settled: '已结束',
  'waiting-approval': '等待审批',
  'waiting-dependency': '等待协作',
  'waiting-review': '结果待核查',
  blocked: '遇到阻碍',
  verifying: '检查中',
  assigned: '已分配',
  created: '待开始',
  ready: '已就绪',
  planned: '已规划',
  replanning: '重新规划',
  waiting: '等待中',
  pausing: '暂停中',
  cancelling: '取消中',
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
// Native dialog backdrops retarget pointer events to the dialog. A dialog's
// own padding and drags that started inside it are not backdrop clicks.
export function useDismissBackdrop(close: () => void) {
  const down = useRef(false);
  function outside(e: React.MouseEvent<HTMLDialogElement>) {
    if (e.target !== e.currentTarget || e.button !== 0) return false;
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientX < r.left || e.clientX >= r.right || e.clientY < r.top || e.clientY >= r.bottom;
  }
  return {
    onPointerDownCapture(e: React.PointerEvent<HTMLDialogElement>) {
      down.current = e.isPrimary && outside(e);
    },
    onPointerCancel() {
      down.current = false;
    },
    onClick(e: React.MouseEvent<HTMLDialogElement>) {
      const dismiss = down.current && outside(e);
      down.current = false;
      if (!dismiss) return;
      e.stopPropagation();
      close();
    },
  };
}
export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdrop = useDismissBackdrop(close);
  useLayoutEffect(() => {
    const trigger = document.activeElement;
    const field =
      trigger instanceof HTMLTextAreaElement || trigger instanceof HTMLInputElement ? trigger : null;
    const start = field?.selectionStart;
    const end = field?.selectionEnd;
    const direction = field?.selectionDirection;
    const d = ref.current;
    d?.showModal();
    d?.querySelector<HTMLInputElement>('input[data-search]')?.focus();
    return () => {
      d?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
      // The browser can restore focus without restoring an editable caret.
      if (field && document.activeElement === field && start != null && end != null) {
        field.setSelectionRange(start, end, direction ?? 'none');
      }
    };
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={close} {...backdrop}>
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
  focusAfterSubmit,
}: {
  label: string;
  title: string;
  children: ReactNode;
  run: () => Promise<void>;
  disabled?: boolean;
  primary?: boolean;
  focusAfterSubmit?: RefObject<HTMLElement | null>;
}) {
  const [show, toggle] = useState(false),
    [busy, set] = useState(false);
  useLayoutEffect(() => {
    // Escape restores the original trigger. A submitted dialog can disable
    // that trigger, so move focus before the remote reply arrives.
    if (busy) focusAfterSubmit?.current?.focus();
  }, [busy, focusAfterSubmit]);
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

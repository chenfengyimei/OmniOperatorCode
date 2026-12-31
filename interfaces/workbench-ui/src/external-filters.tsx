import type { Source } from './external-source-editor.js';
import { Icon } from './ui.js';
const states: Record<string, [string, string]> = {
  active: ['已启用', 'Active'],
  paused: ['已暂停', 'Paused'],
  received: ['未订阅', 'No subscribers'],
  delivered: ['已投递', 'Delivered'],
  partial: ['部分投递', 'Partial'],
  failed: ['失败', 'Failed'],
  queued: ['排队中', 'Queued'],
  approval: ['等待授权', 'Approval required'],
  running: ['运行中', 'Running'],
  completed: ['已完成', 'Completed'],
  cancelled: ['已取消', 'Cancelled'],
  review: ['待核查', 'Under review'],
  SECRET_REQUIRED: ['待配置密钥', 'Secret required'],
  LISTENER_UNAVAILABLE: ['本机监听不可用', 'Local listener offline'],
  READING: ['正在读取', 'Reading'],
  ACTIVATION_REQUIRED: ['待启用', 'Ready to enable'],
  INTERRUPTED: ['读取中断', 'Interrupted'],
  DENIED: ['无访问权限', 'Access denied'],
  UNAVAILABLE: ['服务不可用', 'Unavailable'],
  CONFLICT: ['状态已变更', 'State changed'],
  BUDGET: ['超出预算', 'Budget exceeded'],
};
export type Category = Source['category'];
export const categoryLabels: Record<Category, [string, string]> = {
  community: ['社区协作', 'Community'],
  chat: ['聊天渠道', 'Chat'],
  website: ['网站与 Webhook', 'Websites'],
  agent: ['Agent 报告', 'Agent reports'],
};
export function categoryOf(s: Source): Category {
  if (s.category) return s.category;
  // Legacy WB 1.44–47 responses have no resolved category.
  const adapter = s.adapter;
  if (adapter === 'github') return 'community';
  if (adapter === 'feishu' || adapter === 'qq') return 'chat';
  if (adapter === 'agent') return 'agent';
  return 'website';
}
export function status(value: string, en: boolean) {
  return states[value]?.[en ? 1 : 0] ?? value;
}

const icons = { community: 'branch', chat: 'chat', website: 'globe', agent: 'arcs' } as const;
export function CategoryMark({ category }: { category: Category }) {
  return (
    <span className={'external-mark external-mark-' + category} aria-hidden="true">
      <Icon name={icons[category]} size={17} />
    </span>
  );
}

export function CategoryTabs({
  value,
  onChange,
  en,
  events = false,
  counts,
}: {
  value: string;
  onChange: (category: Category | 'all') => void;
  en: boolean;
  events?: boolean;
  counts?: Map<string, number>;
}) {
  return (
    <fieldset
      className="external-categories"
      aria-label={events ? (en ? 'Event category' : '事件分类') : en ? 'Source category' : '信息源分类'}
    >
      {(['all', ...Object.keys(categoryLabels)] as (Category | 'all')[]).map((c) => (
        <button type="button" key={c} onClick={() => onChange(c)} aria-pressed={value === c}>
          {c === 'all' ? (en ? 'All' : '全部') : categoryLabels[c][en ? 1 : 0]}
          {counts && <span aria-hidden="true">{counts.get(c) ?? 0}</span>}
        </button>
      ))}
    </fieldset>
  );
}

export function SearchInput({
  value,
  change,
  label,
  placeholder,
}: {
  value: string;
  change: (s: string) => void;
  label: string;
  placeholder: string;
}) {
  return (
    <label className="external-search">
      <Icon name="search" size={15} />
      <input
        autoComplete="off"
        type="search"
        aria-label={label}
        value={value}
        maxLength={256}
        placeholder={placeholder}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  );
}

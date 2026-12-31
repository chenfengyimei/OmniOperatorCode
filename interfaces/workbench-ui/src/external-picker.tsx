import { useRef, useState } from 'react';
import { Icon, Modal } from './ui.js';

type Option = { id: string; label: string; detail?: string };
type Props = {
  en: boolean;
  label: string;
  options: Option[];
  value: string;
  change: (id: string) => void;
  all?: string;
  missing?: string;
};

// Short lists keep native keyboard and touch behavior. A large directory
// mounts just one button until the user explicitly opens the search.
export function ExternalPicker({ en, label, options, value, change, all, missing }: Props) {
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.id === value);
  if (options.length <= 12 && !open)
    return (
      <select autoComplete="off" value={value} onChange={(e) => change(e.target.value)} aria-label={label}>
        {all && <option value="">{all}</option>}
        {value && !selected && <option value={value}>{missing ?? value}</option>}
        {options.map((item) => (
          <option key={item.id} value={item.id}>
            {item.label} · {item.detail ?? item.id.slice(0, 6)}
          </option>
        ))}
      </select>
    );
  const current = selected?.label ?? (value ? (missing ?? value) : all);
  return (
    <>
      <button
        className="external-picker"
        type="button"
        aria-haspopup="dialog"
        aria-label={label}
        title={current}
        onClick={() => setOpen(true)}
      >
        <span>{current}</span>
        <Icon name="down" size={14} />
      </button>
      {open && (
        <Modal title={label} close={() => setOpen(false)}>
          <Choices
            options={options}
            en={en}
            value={value}
            {...(all && { all })}
            change={(id) => {
              change(id);
              setOpen(false);
            }}
          />
        </Modal>
      )}
    </>
  );
}

function Choices({ options, en, value, change, all }: Omit<Props, 'label' | 'missing'>) {
  const [query, search] = useState('');
  const [limit, show] = useState(32);
  const results = useRef<HTMLDivElement>(null);
  const terms = query.trim().toLowerCase().split(/\s+/);
  const matching = options.filter((item) => {
    const text = [item.label, item.detail].join(' ').toLowerCase();
    return terms.every(
      (term) => text.includes(term) || (term.length >= 6 && item.id.toLowerCase().includes(term)),
    );
  });
  const rows: Option[] = all && !query.trim() ? [{ id: '', label: all }, ...matching] : matching;
  const hint = en ? 'Search by name or ID' : '搜索名称或 ID';
  return (
    <div className="external-choice">
      <label className="external-search">
        <Icon name="search" size={16} />
        <input
          data-search=""
          type="search"
          autoComplete="off"
          aria-label={hint}
          placeholder={hint}
          value={query}
          onChange={(e) => {
            search(e.target.value);
            show(32);
            results.current?.scrollTo(0, 0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !rows[0]) return;
            if (e.key === 'Enter' || e.key === 'ArrowDown') {
              e.preventDefault();
              if (e.key === 'Enter') change(rows[0].id);
              else results.current?.querySelector('button')?.focus();
            }
          }}
        />
        <small role="status">{matching.length}</small>
      </label>
      <div className="external-options" ref={results}>
        {!rows.length && <p className="muted">{en ? 'No matches' : '没有匹配项'}</p>}
        {rows.slice(0, limit).map((row, i) => (
          <button
            key={row.id}
            type="button"
            title={row.id}
            aria-pressed={row.id === value}
            onClick={() => change(row.id)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
              e.preventDefault();
              if (e.key === 'ArrowUp' && i === 0)
                e.currentTarget.closest('dialog')?.querySelector('input')?.focus();
              else {
                const buttons = results.current?.querySelectorAll('button');
                buttons?.[i + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
              }
            }}
          >
            <span>
              {row.label}
              {row.id && <small>{row.detail ?? row.id}</small>}
            </span>
            {value === row.id && <Icon name="tick" size={16} />}
          </button>
        ))}
        {rows.length > limit && (
          <button type="button" onClick={() => show(limit + 32)}>
            {en ? 'Show more' : '显示更多'} · {limit} / {rows.length}
          </button>
        )}
      </div>
    </div>
  );
}

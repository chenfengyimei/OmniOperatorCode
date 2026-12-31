import { type ReactNode, useId, useMemo, useState } from 'react';

// Match literal terms only. Keep the original text selectable, including
// whitespace and Unicode, and bound the number of nodes for repeated terms.
function highlights(value: string, pattern: RegExp | undefined) {
  if (!pattern) return value;
  const parts: ReactNode[] = [];
  let offset = 0;
  for (const match of value.matchAll(pattern)) {
    parts.push(value.slice(offset, match.index), <mark key={match.index}>{match[0]}</mark>);
    offset = match.index + match[0].length;
    if (parts.length >= 80) break;
  }
  parts.push(value.slice(offset));
  return parts;
}

function excerpt(text: string, pattern: RegExp | undefined) {
  const points = Array.from(text);
  if (points.length <= 164 && !/(?:[^\n]*\n){5}/.test(text)) return;
  const match = pattern && text.matchAll(pattern).next().value;
  const width = Math.max(164, (match?.[0].length ?? 0) + 64);
  const at = match ? Array.from(text.slice(0, match.index)).length : 0;
  const start = Math.max(0, Math.min(at - 32, points.length - width));
  const preview = points
    .slice(start, start + width)
    .join('')
    .replace(/\s+/gu, ' ')
    .trim();
  return (start ? '… ' : '') + preview + (start + width < points.length ? ' …' : '');
}

export function EventBody({ text, query, en }: { text: string; query: string; en: boolean }) {
  const [expanded, expand] = useState(false);
  const id = useId();
  const pattern = useMemo(() => {
    if (!query) return;
    const terms = query
      .split(/\s+/)
      .filter(Boolean)
      .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return terms.length ? new RegExp(terms.join('|'), 'giu') : undefined;
  }, [query]);
  const summary = useMemo(() => excerpt(text, pattern), [text, pattern]);
  const value = expanded ? text : (summary ?? text);
  const content = useMemo(() => highlights(value, pattern), [value, pattern]);
  return (
    <div className="external-body">
      <p className="text" dir="auto" id={id}>
        {content}
      </p>
      {summary !== undefined && (
        <button type="button" aria-expanded={expanded} aria-controls={id} onClick={() => expand(!expanded)}>
          {expanded ? (en ? 'Collapse text' : '收起正文') : en ? 'Expand text' : '展开正文'}
        </button>
      )}
    </div>
  );
}

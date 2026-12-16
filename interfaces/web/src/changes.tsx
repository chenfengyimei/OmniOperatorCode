import { useMemo, useState } from 'react';
import type { ChangeAnchor } from './channel.js';

export type Change = { file: string; patch: string; from: string; to: string };
type Link = { run: string; base: string; candidate: string };
type Feedback = ((anchor: ChangeAnchor) => void) | undefined;
type Row = { side: 'base' | 'candidate'; line: number; text: string; ending: 'LF' | 'CRLF' | 'EOF' };
const linesPerPage = 80;
const filesPerPage = 8;

// WB16 exposes a single range per file, without the unchanged surroundings.
// Unrecognised ranges stay readable but cannot provide authoritative line references.
function range(patch: string) {
  const parts = patch.split('\n');
  const header = parts.shift();
  const m = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(header ?? '');
  if (!m || !header || parts.pop() !== '') return;
  const before: Row[] = [],
    after: Row[] = [];
  const start = Number(m[1]),
    end = Number(m[3]);
  for (const text of parts) {
    if (text === '\\ No newline at end of file') {
      const last = after.at(-1) ?? before.at(-1);
      if (!last || last.ending === 'EOF') return;
      if (last.ending === 'CRLF') last.text += '\r';
      last.ending = 'EOF';
      continue;
    }
    const added = text.startsWith('+');
    if (!added && (!text.startsWith('-') || after.length)) return;
    const rows = added ? after : before;
    const line = (added ? end : start) + rows.length;
    if (rows.at(-1)?.ending === 'EOF' || line < 1 || !Number.isSafeInteger(line)) return;
    const crlf = text.endsWith('\r');
    rows.push({
      side: added ? 'candidate' : 'base',
      line,
      text: text.slice(1, crlf ? -1 : undefined),
      ending: crlf ? 'CRLF' : 'LF',
    });
  }
  if (before.length !== Number(m[2]) || after.length !== Number(m[4]) || (!before.length && !after.length))
    return;
  return { before, after, header };
}
function visible(text: string, spaces: boolean) {
  const safe = text.replace(/[\p{Cc}\p{Cf}]/gu, (c) =>
    c === '\t' ? c : '⟦U+' + c.codePointAt(0)?.toString(16).padStart(4, '0').toUpperCase() + '⟧',
  );
  return spaces ? safe.replaceAll(' ', '·').replaceAll('\t', '⇥').replaceAll('\u00a0', '⍽') : safe;
}

function Hunk({
  change,
  link,
  attach,
  split,
  spaces,
  en,
}: {
  change: Change;
  link: Link;
  attach: Feedback;
  split: boolean;
  spaces: boolean;
  en: boolean;
}) {
  const h = useMemo(() => range(change.patch), [change.patch]);
  const [page, move] = useState(0);
  if (!h)
    return (
      <>
        <p className="warning">
          {en ? 'Line positions unavailable. Preview only.' : '无法验证行号，仅显示预览。'}
        </p>
        <pre className="patch">
          {visible(change.patch.slice(0, 8192), spaces)}
          {change.patch.length > 8192 ? '…' : ''}
        </pre>
      </>
    );
  const { file, from, to } = change;
  const { before, after } = h;
  const size = split ? Math.max(before.length, after.length) : before.length + after.length;
  const offset = page * linesPerPage;
  const end = Math.min(size, offset + linesPerPage);
  function row({ text, ending, line, side }: Row) {
    const added = side === 'candidate';
    const label =
      (en ? 'Quote ' : '引用') + (added ? (en ? 'candidate' : '候选') : en ? 'base' : '基准') + ' L' + line;
    return (
      <span key={side + line} className={added ? 'plus' : 'minus'}>
        {attach ? (
          <button
            type="button"
            title={label}
            aria-label={label}
            onClick={() => attach({ ...link, file, side, digest: added ? to : from, line, end: line })}
          >
            {line}
          </button>
        ) : (
          <small>{line}</small>
        )}
        {added ? '+' : '-'}
        <bdi dir="ltr">{visible(text, spaces)}</bdi>
        {(spaces || ending !== 'LF') && (
          <i>{ending === 'EOF' ? (en ? 'No final newline' : '末行无换行') : ending}</i>
        )}
      </span>
    );
  }
  return (
    <>
      <div className="bar range-nav">
        <code>{h.header}</code>
        <small>
          −{before.length} / +{after.length}
        </small>
        {size > linesPerPage && (
          <>
            <button
              type="button"
              disabled={!page}
              onClick={() => move(0)}
              aria-label={en ? 'First lines' : '首段'}
            >
              ⇤
            </button>
            <button
              type="button"
              disabled={!page}
              onClick={() => move(page - 1)}
              aria-label={en ? 'Previous lines' : '上一段'}
            >
              ←
            </button>
            <small>
              {offset + 1}–{end} / {size}
            </small>
            <button
              type="button"
              disabled={end === size}
              onClick={() => move(page + 1)}
              aria-label={en ? 'Next lines' : '下一段'}
            >
              →
            </button>
            <button
              type="button"
              disabled={end === size}
              onClick={() => move(Math.floor((size - 1) / linesPerPage))}
              aria-label={en ? 'Last lines' : '末段'}
            >
              ⇥
            </button>
          </>
        )}
      </div>
      {split ? (
        <div className="patch-pair">
          <div>
            <small>{en ? 'Base' : '基准'}</small>
            <pre className="patch">{before.slice(offset, end).map(row)}</pre>
          </div>
          <div>
            <small>{en ? 'Candidate' : '候选'}</small>
            <pre className="patch">{after.slice(offset, end).map(row)}</pre>
          </div>
        </div>
      ) : (
        <pre className="patch">
          {before.slice(offset, end).map(row)}
          {after.slice(Math.max(0, offset - before.length), Math.max(0, end - before.length)).map(row)}
        </pre>
      )}
    </>
  );
}
function FileChange({
  change,
  link,
  attach,
  split,
  spaces,
  en,
  expanded,
}: {
  change: Change;
  link: Link;
  attach: Feedback;
  split: boolean;
  spaces: boolean;
  en: boolean;
  expanded: boolean;
}) {
  const [open, set] = useState(expanded);
  return (
    <details open={open} onToggle={(e) => set(e.currentTarget.open)}>
      <summary className="break">{change.file}</summary>
      {open && (
        <Hunk
          key={String(split)}
          change={change}
          link={link}
          attach={attach}
          split={split}
          spaces={spaces}
          en={en}
        />
      )}
    </details>
  );
}
export function Changes({
  changes,
  link,
  attach,
  en,
}: {
  changes: Change[];
  link: Link;
  attach: Feedback;
  en: boolean;
}) {
  const [split, setSplit] = useState(false),
    [spaces, setSpaces] = useState(false);
  const [query, search] = useState(''),
    [offset, move] = useState(0);
  const filtered = changes.filter((c) => c.file.toLowerCase().includes(query.trim().toLowerCase()));
  if (!changes.length)
    return <p className="muted">{en ? 'No changed files reported.' : '没有回传变更文件。'}</p>;
  return (
    <div className="review-files">
      <div className="bar range-nav">
        <button type="button" aria-pressed={!split} onClick={() => setSplit(false)}>
          {en ? 'Unified' : '统一'}
        </button>
        <button type="button" aria-pressed={split} onClick={() => setSplit(true)}>
          {en ? 'Split' : '并排'}
        </button>
        <button type="button" aria-pressed={spaces} onClick={() => setSpaces(!spaces)}>
          {en ? 'Whitespace' : '显示空白'}
        </button>
      </div>
      {changes.length > filesPerPage && (
        <div className="bar range-nav">
          <input
            autoComplete="off"
            className="filter"
            type="search"
            aria-label="Filter changed files"
            placeholder={en ? 'Filter changed files' : '筛选变更文件'}
            value={query}
            onChange={(e) => {
              move(0);
              search(e.target.value);
            }}
          />
          <button type="button" disabled={!offset} onClick={() => move(offset - filesPerPage)}>
            {en ? 'Previous files' : '上一组文件'}
          </button>
          <small>
            {filtered.length ? offset + 1 : 0}–{Math.min(offset + filesPerPage, filtered.length)} /{' '}
            {filtered.length}
          </small>
          <button
            type="button"
            disabled={offset + filesPerPage >= filtered.length}
            onClick={() => move(offset + filesPerPage)}
          >
            {en ? 'Next files' : '下一组文件'}
          </button>
        </div>
      )}
      {filtered.slice(offset, offset + filesPerPage).map((change, i) => (
        <FileChange
          key={change.file}
          change={change}
          link={link}
          en={en}
          attach={attach}
          split={split}
          spaces={spaces}
          expanded={filtered.length <= 4 || i === 0}
        />
      ))}
    </div>
  );
}

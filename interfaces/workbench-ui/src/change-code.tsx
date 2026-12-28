import { type ReactNode, useMemo, useState } from 'react';
import { type Change, type CodeRow, changedText, layout, type parseChange, visible } from './change-lines.js';
import type { ChangeAnchor } from './channel.js';
import type { ReviewPoint } from './channel.js';

export type Feedback = ((anchor: ChangeAnchor) => boolean) | undefined;
export type Link = Pick<ChangeAnchor, 'run' | 'base' | 'candidate'>;
export type Patch = Change & { hunk: ReturnType<typeof parseChange> };
const linesPerPage = 80;

// Colour a small set of code tokens as plain text. Never parse source as markup.
const tokens =
  /(\/\/.*|\/\*.*?\*\/|<!--.*?-->)|("[^"\n]*"|'[^'\n]*')|(\b(?:as|async|await|break|case|class|const|continue|def|default|else|enum|export|extends|for|from|function|if|import|in|interface|let|new|of|public|readonly|return|static|throw|try|type|typeof|var|while|yield)\b)|(\b(?:true|false|null|undefined|\d+(?:\.\d+)?)\b)|([A-Za-z_$][\w$]*(?=\())|(<\/?[a-zA-Z][\w-]*)/g;

function syntax(raw: string, spaces: boolean, code: boolean) {
  const text = visible(raw, spaces);
  if (!code || raw.length > 3000) return text;
  const parts: ReactNode[] = [];
  let i = 0;
  for (const m of text.matchAll(tokens)) {
    if (m.index > i) parts.push(text.slice(i, m.index));
    const color = m[1]
      ? 'comment'
      : m[2]
        ? 'string'
        : m[3]
          ? 'keyword'
          : m[4]
            ? 'value'
            : m[5]
              ? 'call'
              : 'tag';
    parts.push(
      <em key={m.index} className={'tok-' + color}>
        {m[0]}
      </em>,
    );
    i = m.index + m[0].length;
  }
  parts.push(text.slice(i));
  return parts;
}

export function Hunk({
  reading,
  change,
  link,
  attach,
  split,
  spaces,
  wrap,
  en,
}: {
  change: Pick<Patch, 'file' | 'patch' | 'hunk'> & Partial<Pick<Patch, 'from' | 'to'>>;
  link?: Link;
  reading?: ReviewPoint | undefined;
  attach: Feedback;
  split: boolean;
  spaces: boolean;
  wrap: boolean;
  en: boolean;
}) {
  const { hunk: h, file, from, to } = change;
  const [expanded, unfold] = useState(reading?.expanded ?? false);
  const lines = useMemo(() => (h ? layout(h.rows, split, expanded) : []), [h, split, expanded]);
  const [page, move] = useState(() => {
    if (!reading?.line) return 0;
    const index = lines.findIndex(
      (row) => (reading.side === 'base' ? row.left : row.right)?.line === reading.line,
    );
    return Math.floor(Math.max(0, index) / linesPerPage);
  });
  const code =
    /\.(?:[cm]?[jt]sx?|css|scss|less|html?|xml|svg|vue|svelte|jsonc?|java|c|cc|cpp|h|cs|go|rs|py|php|swift|sh|sql|rb)$/i.test(
      file,
    );
  if (!h)
    return (
      <>
        <p className="warning">
          {en ? 'Line positions unavailable. Preview only.' : '无法验证行号，仅显示预览。'}
        </p>
        <pre className="patch patch-raw">
          {visible(change.patch.slice(0, 8192), spaces)}
          {change.patch.length > 8192 ? '…' : ''}
        </pre>
      </>
    );
  const size = lines.length;
  const offset = page * linesPerPage;
  const end = Math.min(size, offset + linesPerPage);
  const slice = lines.slice(offset, end);
  function row(pair: CodeRow, index: number, column?: 'left' | 'right') {
    const { left, right, common, gap } = pair;
    const value = column ? pair[column] : (right ?? left);
    const other = column === 'left' ? right : column ? left : pair.other;
    if (gap)
      return (
        <button type="button" key={'gap' + index} className="diff-gap" onClick={() => unfold(true)}>
          {en ? 'Show ' + gap + ' unchanged lines' : '展开 ' + gap + ' 行未改动代码'}
        </button>
      );
    if (!value) return <span className="diff-line diff-blank" key={'blank' + index} aria-hidden="true" />;
    const { text, ending, line, side } = value;
    const added = side === 'candidate';
    const digest = added ? to : from;
    const label =
      (en ? 'Quote ' : '引用') + (added ? (en ? 'candidate' : '候选') : en ? 'base' : '基准') + ' L' + line;
    const fragments = !common && other && changedText(text, other.text);
    let position = 0;
    return (
      <span
        key={side + line}
        data-line={line}
        data-side={side}
        className={'diff-line ' + (common ? 'context' : added ? 'plus' : 'minus')}
      >
        {attach && link && digest && !common ? (
          <button
            type="button"
            title={label}
            aria-label={label}
            onClick={() => attach({ ...link, file, side, digest, line, end: line })}
          >
            {line}
          </button>
        ) : (
          <small>{line}</small>
        )}
        <strong aria-hidden="true">{common ? ' ' : added ? '+' : '-'}</strong>
        <bdi dir="ltr">
          {fragments
            ? fragments.map((part, k) => {
                const start = position;
                position += part.length;
                if (!part) return null;
                return k % 2 ? (
                  <mark key={start}>{syntax(part, spaces, code)}</mark>
                ) : (
                  <span key={start}>{syntax(part, spaces, code)}</span>
                );
              })
            : syntax(text, spaces, code)}
          {(spaces || ending !== 'LF') && (
            <i>{ending === 'EOF' ? (en ? 'No final newline' : '末行无换行') : ending}</i>
          )}
        </bdi>
      </span>
    );
  }
  return (
    <>
      {(h.start > 1 || size > linesPerPage || expanded) && (
        <div className="diff-position" title={h.header}>
          {size > linesPerPage ? (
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
          ) : h.start > 1 ? (
            <small>
              {en ? h.start - 1 + ' preceding lines omitted' : '已略过前 ' + (h.start - 1) + ' 行'}
            </small>
          ) : null}
          {expanded && (
            <button
              type="button"
              onClick={() => {
                move(0);
                unfold(false);
              }}
            >
              {en ? 'Fold unchanged lines' : '折叠未改动行'}
            </button>
          )}
        </div>
      )}
      <div
        data-expanded={expanded}
        className={(split ? 'patch-pair' : 'patch-one') + (wrap ? ' diff-wrap' : '')}
      >
        {split ? (
          <>
            <section className="patch" aria-label={en ? 'Base' : '基准'}>
              {slice.map((p, i) => row(p, i, 'left'))}
            </section>
            <section className="patch" aria-label={en ? 'Candidate' : '候选'}>
              {slice.map((p, i) => row(p, i, 'right'))}
            </section>
          </>
        ) : (
          <div className="patch">{slice.map((p, i) => row(p, i))}</div>
        )}
      </div>
    </>
  );
}

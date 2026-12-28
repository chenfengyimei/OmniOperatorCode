import { useLayoutEffect, useRef, useState } from 'react';
import type { Feedback, Link } from './change-code.js';
import type { IndexedChange } from './change-index.js';
import type { ChangeAnchor, Reference, Tools } from './channel.js';
import { useTeam } from './team-activity.js';
import { Icon } from './ui.js';

type Note = NonNullable<ChangeAnchor['additional']>[number];
type Draft = Note & { max: number };
function pointId({ file, side, line, end }: Note) {
  return JSON.stringify([file, side, line, end]);
}
function position(row: Note) {
  return (
    row.file +
    ' · ' +
    (row.side === 'base' ? '−' : '+') +
    'L' +
    row.line +
    (row.end === row.line ? '' : '–' + row.end)
  );
}

export function reviewNotes(anchor: ChangeAnchor) {
  const { file, digest, side, line, end, workerId, note, additional } = anchor;
  return note !== undefined
    ? [{ file, digest, side, line, end, ...(workerId && { workerId }), note }, ...(additional ?? [])]
    : [];
}

// A draft can carry one reference. Multiple selections from the same
// review may be appended, but must never silently replace an annotation.
export function appendReference(
  previous: Reference | undefined,
  next: Reference,
  en: boolean,
  warn: (text: string) => void,
) {
  if (!previous) return next;
  if ('run' in next && next.note !== undefined) {
    if (
      'run' in previous &&
      previous.note !== undefined &&
      previous.run === next.run &&
      previous.base === next.base &&
      previous.candidate === next.candidate
    ) {
      const rows = [...reviewNotes(previous), ...reviewNotes(next)];
      if (rows.length > 32) {
        warn(en ? 'Up to 32 comments per message.' : '单条消息最多添加 32 条批注。');
        return;
      }
      if (new Set(rows.map(pointId)).size !== rows.length) {
        warn(
          en
            ? 'This range already has a comment in the message.'
            : '这段代码已添加到消息，请在输入框中编辑已有批注。',
        );
        return;
      }
      return { ...previous, additional: rows.slice(1) };
    }
  } else if (!('run' in previous) || previous.note === undefined) return next;
  warn(en ? 'Send or remove the existing attachment first.' : '请先发送或移除输入框中已有的引用。');
  return undefined;
}

export function ReviewAttachment({
  anchor,
  en,
  change,
}: {
  anchor: ChangeAnchor;
  en: boolean;
  change: (anchor?: ChangeAnchor) => void;
}) {
  const notes = reviewNotes(anchor);
  const { run, base, candidate } = anchor;
  function update(rows: Note[]) {
    const [first, ...additional] = rows;
    change(first ? { run, base, candidate, ...first, ...(additional.length && { additional }) } : undefined);
  }
  return (
    <details className="attached-feedback">
      <summary>
        <Icon name="chat" size={14} /> {notes.length}
        {en ? ' review comments' : ' 条代码反馈'} · {new Set(notes.map((n) => n.file)).size}
        {en ? ' files' : ' 个文件'}
      </summary>
      {notes.map((row, i) => (
        <div key={pointId(row)}>
          <header>
            <bdi>{position(row)}</bdi>
            {row.workerId && <small>Worker · {row.workerId.slice(0, 8)}</small>}
            <button
              type="button"
              aria-label={(en ? 'Remove comment ' : '移除批注 ') + (i + 1)}
              onClick={() => update(notes.filter((n) => n !== row))}
            >
              <Icon name="close" size={14} />
            </button>
          </header>
          <textarea
            autoComplete="off"
            rows={2}
            maxLength={1024}
            aria-label={(en ? 'Review comment ' : '代码反馈 ') + (i + 1)}
            value={row.note}
            onChange={(e) => update(notes.map((n) => (n === row ? { ...n, note: e.target.value } : n)))}
          />
        </div>
      ))}
    </details>
  );
}

export function useChangeFeedback(
  tools: Tools,
  session: string,
  link: Link,
  files: IndexedChange[],
  attach: Feedback,
) {
  const { lang: en, project, generation, request } = tools;
  const [active, toggle] = useState(false);
  const [rows, set] = useState<Draft[]>([]);
  const [index, select] = useState(0);
  const [limit, warn] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const { team, pending, failed, reload } = useTeam(
    request,
    { project: project.id, trust: project.trust, generation, session, run: link.run, cursor: 0 },
    active && !!tools.teams && !!session,
  );
  const owner = (row: Note) => {
    const found = team?.members.filter((m) => m.files.includes(row.file));
    return found?.length === 1 ? found[0] : undefined;
  };
  function add({ file, side, line, digest }: ChangeAnchor) {
    const prior = rows.findIndex((r) => r.file === file && r.side === side && r.line === line);
    if (prior >= 0) {
      select(prior);
      field.current?.focus();
      return true;
    }
    if (rows.length >= 32) {
      warn(true);
      return false;
    }
    const patch = files.find((f) => f.file === file);
    const last = patch?.info?.[side];
    if (!last || line > last || (side === 'base' ? patch.from : patch.to) !== digest) return false;
    select(rows.length);
    set([...rows, { file, side, line, end: line, digest, note: '', max: Math.min(last, line + 31) }]);
    return true;
  }
  const current = rows[index];
  const location = current && position(current);
  const edited = tools.feedbackDirty;
  useLayoutEffect(() => {
    edited?.(rows.length > 0);
  }, [edited, rows.length]);
  const cursor = current && JSON.stringify([current.file, current.side, current.line]);
  useLayoutEffect(() => {
    if (active && cursor) field.current?.focus();
  }, [active, cursor]);
  function amend(value: Partial<Pick<Draft, 'end' | 'note'>>) {
    set(rows.map((r, i) => (i === index ? { ...r, ...value } : r)));
  }
  function remove() {
    set(rows.filter((_, i) => i !== index));
    select(Math.max(0, index - 1));
    warn(false);
  }
  function transfer() {
    const [first, ...additional] = rows.map(({ max: _, ...row }) => {
      const member = owner(row);
      return { ...row, note: row.note.trim(), ...(member && { workerId: member.workerId }) };
    });
    if (!first || !attach || pending || failed || rows.some((r) => !r.note.trim())) return;
    if (!attach({ ...link, ...first, ...(additional.length && { additional }) })) return;
    set([]);
    select(0);
    toggle(false);
    warn(false);
  }
  const member = current && owner(current);
  const label = en ? 'Batch feedback' : '批量反馈';
  const button =
    tools.annotations && session && (attach || rows.length > 0) ? (
      <button
        type="button"
        className="feedback-mode"
        title={label}
        aria-label={label}
        aria-pressed={active}
        onClick={() => toggle(!active)}
      >
        <Icon name="chat" size={16} />
        <span>{label}</span>
        {rows.length > 0 && <b>{rows.length}</b>}
      </button>
    ) : null;
  const panel = active && (
    <section className="feedback-panel" aria-label={label}>
      <header>
        <b>
          {label}
          {rows.length ? ' · ' + rows.length : ''}
        </b>
        <small>{en ? 'Select changed line numbers' : '点击变更行号添加批注'}</small>
        <button type="button" title={en ? 'Collapse' : '收起批注'} onClick={() => toggle(false)}>
          <Icon name="down" size={15} />
        </button>
      </header>
      {current && (
        <>
          <div className="feedback-position">
            <select
              autoComplete="off"
              aria-label={en ? 'Selected comment' : '选择批注'}
              value={index}
              onChange={(e) => select(Number(e.target.value))}
            >
              {rows.map((r, i) => (
                <option key={position(r)} value={i}>
                  {i + 1}. {position(r)} {r.note ? '' : '…'}
                </option>
              ))}
            </select>
            <label>
              {en ? 'Through' : '至'}{' '}
              <select
                autoComplete="off"
                aria-label={en ? 'Last line' : '批注结束行'}
                value={current.end}
                onChange={(e) => amend({ end: Number(e.target.value) })}
              >
                {Array.from({ length: current.max - current.line + 1 }, (_, i) => current.line + i).map(
                  (line) => (
                    <option key={line} value={line}>
                      L{line}
                    </option>
                  ),
                )}
              </select>
            </label>
            <button type="button" onClick={remove}>
              {en ? 'Delete' : '删除'}
            </button>
          </div>
          <textarea
            autoComplete="off"
            ref={field}
            aria-label={en ? 'Comment' : '批注内容'}
            placeholder={en ? 'What needs changing?' : '说明这里需要怎样修改…'}
            rows={2}
            value={current.note}
            maxLength={1024}
            onChange={(e) => amend({ note: e.target.value })}
          />
          <footer>
            {failed ? (
              <button type="button" onClick={reload}>
                {en ? 'Reload assignees' : '重新加载分工'}
              </button>
            ) : (
              <small title={member?.workerId ?? location}>
                {member
                  ? member.module + ' · ' + member.workerId.slice(0, 8)
                  : en
                    ? 'Original conversation'
                    : '原会话'}
              </small>
            )}
            <button
              type="button"
              className="primary"
              disabled={!attach || pending || failed || rows.some((r) => !r.note.trim())}
              onClick={transfer}
            >
              {en ? 'Add to message' : '加入消息'} ({rows.length})
            </button>
          </footer>
          {limit && (
            <small role="alert">
              {en ? 'Up to 32 comments per message.' : '单条消息最多添加 32 条批注。'}
            </small>
          )}
        </>
      )}
    </section>
  );
  return { button, panel, attach: active && attach ? add : attach };
}

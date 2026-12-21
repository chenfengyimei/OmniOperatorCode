import { conversationName } from './request-text.js';
import { useEffect, useState } from 'react';
import type { Conversation, Page, Tools } from './channel.js';

type Props = { tools: Tools; query: string; items: Conversation[]; open: (id: string) => void };
type Scope = 'title' | 'history';

export function ConversationMatches(props: Props) {
  const [scope, change] = useState<Scope>('title');
  const en = props.tools.lang;
  return (
    <>
      <div className="seg">
        {(['title', 'history'] as const).map((s) => (
          <button type="button" key={s} aria-pressed={scope === s} onClick={() => change(s)}>
            {s === 'title' ? (en ? 'Titles' : '会话标题') : en ? 'Messages' : '对话正文'}
          </button>
        ))}
      </div>
      <Results key={scope + ':' + props.query.trim()} {...props} scope={scope} />
    </>
  );
}

function Results({ tools, query, items, open, scope }: Props & { scope: Scope }) {
  const { request, error, lang: en } = tools;
  const [result, set] = useState<Page<Conversation>>();
  const [cursor, move] = useState({ after: 0, watermark: 0 });
  const [failed, fail] = useState(false);
  const term = query.trim();
  useEffect(() => {
    let current = true;
    if (!term) return;
    const timer = setTimeout(
      () => {
        void request<Page<Conversation>>({ action: 'find', query: term, scope, ...cursor })
          .then((data) => {
            if (current) set(data);
          })
          .catch((e) => {
            if (!current) return;
            if (cursor.after && e instanceof Error && e.message === 'CONFLICT') {
              move({ after: 0, watermark: 0 });
              return;
            }
            fail(true);
            error(e);
          });
      },
      cursor.after ? 0 : 180,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [request, term, cursor, scope, error]);
  const rows = term ? result?.items : items.filter((c) => c.state !== 'cleared');
  function page(after: number) {
    set(undefined);
    move({ after, watermark: result?.cursor ?? 0 });
  }
  return (
    <>
      {result && (
        <small>
          {result.total} {en ? 'conversations' : '个会话'}
        </small>
      )}
      <div className="find-results" aria-live="polite">
        {failed ? (
          <p>{en ? 'Could not search' : '搜索失败'}</p>
        ) : !rows ? (
          <p>{en ? 'Searching…' : '查找中…'}</p>
        ) : rows.length === 0 ? (
          <p>{en ? 'No conversations found' : '没有匹配的会话'}</p>
        ) : (
          rows.map((c) => (
            <button className="nav" type="button" key={c.id} onClick={() => open(c.id)}>
              <span>{conversationName(c, en)}</span>
              {c.state === 'archived' && <small>{en ? 'Archived' : '已归档'}</small>}
            </button>
          ))
        )}
      </div>
      {result && (
        <footer>
          {cursor.after > 0 && (
            <button type="button" onClick={() => page(Math.max(0, cursor.after - 32))}>
              {en ? 'Previous' : '上一页'}
            </button>
          )}
          {result.next !== null && (
            <button type="button" onClick={() => page(result.next ?? 0)}>
              {en ? 'Next' : '下一页'}
            </button>
          )}
        </footer>
      )}
    </>
  );
}

import { useHost } from './host.js';
import { type ReactNode, useEffect, useState } from 'react';
import type { Run } from './channel.js';
import { Icon, when } from './ui.js';

export function CopyMessage({
  text,
  en,
  question = false,
}: {
  text: string;
  en: boolean;
  question?: boolean;
}) {
  const { writeText } = useHost();
  const [result, show] = useState<'copied' | 'failed'>();
  useEffect(() => {
    if (!result) return;
    const id = setTimeout(() => show(undefined), 2500);
    return () => clearTimeout(id);
  }, [result]);
  async function copy() {
    try {
      await writeText(text);
      show('copied');
    } catch {
      show('failed');
    }
  }
  const label = question ? (en ? 'Copy message' : '复制消息') : en ? 'Copy answer' : '复制回答';
  const manual = question
    ? en
      ? 'Copy manually'
      : '请手动复制'
    : en
      ? 'Select the text to copy it manually.'
      : '复制受限，请选中文字手动复制。';
  return (
    <>
      <button type="button" aria-label={label} title={label} onClick={() => void copy()}>
        <Icon name={result === 'copied' ? 'check' : 'copy'} size={15} />
      </button>
      <small role="status">
        {result === 'copied' ? (en ? 'Copied' : '已复制') : result === 'failed' ? manual : ''}
      </small>
    </>
  );
}

// The model lane reports delegation and tool requests separately. Never
// infer that a requested edit was applied or that a review passed.
export const messageClock = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function EventNotice({
  event,
  question,
  open,
  en,
}: {
  event: NonNullable<Run['externalEvent']>;
  question: string;
  open: ((id: string) => void) | undefined;
  en: boolean;
}) {
  const [expanded, expand] = useState(false);
  return (
    <div className="event-notice">
      <div className="event-notice-head">
        <Icon name="bell" size={15} />
        <span>{en ? 'External event' : '外部事件'}</span>
        <strong>
          <bdi>{event.name}</bdi>
        </strong>
        <small>{event.kind}</small>
      </div>
      {!expanded && <p dir="auto">{event.preview}</p>}
      <div className="event-notice-actions">
        {open && (
          <button type="button" onClick={() => open(event.id)}>
            {en ? 'View inbox record' : '查看接收记录'}
          </button>
        )}
        <button type="button" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          {expanded ? (en ? 'Hide model input' : '收起模型输入') : en ? 'View model input' : '查看模型输入'}
        </button>
      </div>
      {expanded && (
        <div className="event-notice-input" dir="auto">
          {question}
        </div>
      )}
    </div>
  );
}

export function MessageTurn({
  id,
  en,
  created,
  sender,
  question,
  reference,
  notice,
  openEvent,
  children,
}: {
  id: string;
  en: boolean;
  created?: number;
  sender?: ReactNode;
  question: string;
  reference?: ReactNode;
  notice?: Run['externalEvent'];
  openEvent?: ((id: string) => void) | undefined;
  children?: ReactNode;
}) {
  return (
    <article className="turn" data-turn={id}>
      {sender && <div className="message-sender">{sender}</div>}
      {question && (
        <div className={notice ? 'question-group event-notice-group' : 'question-group'}>
          {notice ? (
            <EventNotice event={notice} question={question} en={en} open={openEvent} />
          ) : (
            <div className="question">
              {question}
              {reference}
            </div>
          )}
          <div className="question-actions">
            {created !== undefined && (
              <time dateTime={new Date(created).toISOString()} title={when(created)}>
                {messageClock.format(created)}
              </time>
            )}
            <CopyMessage text={question} en={en} question />
          </div>
        </div>
      )}
      {children}
    </article>
  );
}

export function GuidedMessage({ run, en }: { run: Run; en: boolean }) {
  return (
    <div className="guided-message">
      <MessageTurn
        id={run.id}
        en={en}
        created={run.created}
        question={run.input}
        sender={
          <small>
            <Icon name="guide" size={13} />
            {en ? 'Guidance submitted to Worker' : '已向 Worker 提交引导'}
          </small>
        }
      />
    </div>
  );
}

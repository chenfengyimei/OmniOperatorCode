import type { TurnPoint } from '@omnioperator/wb-contracts';
import { useEffect, useMemo, useState } from 'react';
import type { Run, Tools } from './channel.js';
import { Text } from './markdown.js';
import { engineeringMode } from '@omnioperator/workbench-client';
import { continuation, readPoint, reasonText, referenceStart } from './turn-recovery.js';
import { Icon } from './ui.js';

export type Restore = {
  enabled: boolean;
  archived: boolean;
  reopen?: () => void;
  text: string;
  hasReference: boolean;
  supported: boolean;
  active: boolean;
  chooseModel?: () => void;
  insert: (run: Run, text: string) => void;
};

export function ResumeTurn({
  tools,
  run,
  restore,
  streamed,
}: {
  tools: Tools;
  run: Run;
  restore: Restore;
  streamed: string;
}) {
  const { lang: en, project, request } = tools;
  const { session, id, revision, mode, state } = run;
  const [record, set] = useState<TurnPoint | null>();

  // An interrupted provider can leave an unknown charge even when there is
  // no project effect. Read its usage, never copy Worker prose into a draft.
  const build = engineeringMode(mode);
  const read = restore.supported && restore.active && (!build || run.reason === 'MODEL_INTERRUPTED');
  useEffect(() => {
    if (!read || record !== undefined) return;
    const controller = new AbortController();
    void readPoint(request, project, session, id, controller.signal)
      .then((point) => {
        if (point.revision !== revision || point.state !== state || point.mode !== mode)
          throw Error('CONFLICT');
        if (!controller.signal.aborted) set(point);
      })
      .catch(() => {
        if (!controller.signal.aborted) set(null);
      });
    return () => controller.abort();
  }, [read, request, project, session, id, revision, state, mode, record]);
  const point = record?.revision === revision && record.run === id ? record : undefined;
  const partial = build ? '' : (point?.partial ?? (restore.supported ? '' : streamed));
  const split = run.externalEvent ? -1 : referenceStart(run.input);
  const original = run.externalEvent ? '' : split < 0 ? run.input : run.input.slice(0, split);
  const next = useMemo(() => continuation(original, partial, en), [original, partial, en]);
  const cancelled = state === 'cancelled';
  const requiresSuper = mode === 'work' && run.reason === 'SUPER_REQUIRED';
  const unconfirmed = point?.usage === 'unknown' || point?.usage === 'reserved';
  if (cancelled && !partial && !unconfirmed && record !== null) return null;
  const occupied = !!restore.text || restore.hasReference;
  const prepared =
    !!restore.text && !restore.hasReference && (restore.text === next || restore.text === original);
  const disabled = (read && record === undefined) || !restore.enabled || occupied || !original.trim();
  function guidance() {
    if (prepared)
      return en
        ? 'The message is in the composer. Review it or switch models before sending.'
        : '消息已在输入框中。可编辑或切换模型，确认后再发送。';
    if (occupied)
      return en
        ? 'Send or clear the current draft and references first.'
        : '输入框已有草稿或引用，请先发送或移除，避免覆盖。';
    if (next)
      return en
        ? 'Review the original request and the end of the partial reply before sending.'
        : '续写会把原问题和回复末尾填入输入框，确认后再发送。';
    if (partial)
      return en
        ? 'There is no room for the excerpt. You can restore the original request.'
        : '原问题较长，无法同时放入片段。可先恢复原问题。';
    if (point)
      return en
        ? 'No excerpt was saved. Restore your question, edit it or switch models before sending.'
        : '没有可续写的片段。可恢复原问题，编辑或切换模型后再发送。';
    return en
      ? 'Restore the request, edit it or switch models, then send when ready.'
      : '可恢复原问题、补充说明或切换模型，确认后再发送。';
  }
  return (
    <section className="resume-turn" aria-label={en ? 'Recover message' : '恢复消息'}>
      <div className="wrap">
        <Icon name="history" size={16} />
        <strong>
          {cancelled
            ? en
              ? 'Request stopped'
              : '请求已停止'
            : requiresSuper
              ? en
                ? 'Super required'
                : '需要 Super 模式'
              : engineeringMode(mode)
                ? en
                  ? 'Build needs a retry'
                  : '构建未完成，可重试'
                : en
                  ? 'Reply interrupted'
                  : '回复中断'}
        </strong>
        {point?.model && <small>{point.model}</small>}
      </div>
      {!cancelled && <p>{reasonText(run.reason, en)}</p>}
      {partial && (
        <details>
          <summary>
            {en ? 'Partial reply' : '已收到的回复片段'} · {Array.from(partial).length}{' '}
            {en ? 'characters' : '字'}
          </summary>
          <Text value={partial} />
        </details>
      )}
      {unconfirmed && (
        <p>
          {en
            ? 'Usage is unconfirmed. The original reservation remains. A new request may incur a separate charge.'
            : '原请求用量未确认，仍保留预算。再次发送可能另行计费。'}
        </p>
      )}
      {record === null && (
        <div className="wrap">
          <span>
            {en
              ? 'Could not verify the excerpt or usage. Resending may incur charges.'
              : '暂时无法核对回复片段和用量，再次发送可能另行计费。'}
          </span>
          <button type="button" className="outline" onClick={() => set(undefined)}>
            {en ? 'Check again' : '重新核对中断记录'}
          </button>
        </div>
      )}
      {run.externalEvent ? (
        <p className="muted">{en ? 'The event remains in your inbox.' : '事件已保留在接收记录中。'}</p>
      ) : restore.archived ? (
        <div className="wrap">
          <span className="muted">
            {en
              ? 'Archived. Restoring the conversation enables the composer without sending anything.'
              : '会话已归档。恢复后可继续输入，不会自动发送。'}
          </span>
          {tools.allow('chat') && (
            <button type="button" className="primary" disabled={!restore.reopen} onClick={restore.reopen}>
              <Icon name="restore" size={15} />
              {en ? 'Restore conversation' : '恢复会话'}
            </button>
          )}
        </div>
      ) : (
        tools.allow('chat') && (
          <>
            <p className="muted">
              {guidance()}
              {split >= 0 && (en ? ' Reselect any file or diff references.' : ' 文件和差异引用需重新选择。')}
            </p>
            <div className="wrap">
              {next && (
                <button
                  type="button"
                  className="primary"
                  disabled={disabled}
                  onClick={() => restore.insert(run, next)}
                >
                  {en ? 'Continue from here' : '从断点继续'}
                </button>
              )}
              <button
                type="button"
                className={next ? 'outline' : 'primary'}
                disabled={disabled}
                onClick={() => restore.insert(run, original)}
              >
                {en ? 'Restore to composer' : '恢复到输入框'}
              </button>
              {!requiresSuper && restore.chooseModel && (
                <button type="button" className="outline" onClick={restore.chooseModel}>
                  {en ? 'Switch model' : '切换模型'}
                </button>
              )}
            </div>
          </>
        )
      )}
    </section>
  );
}

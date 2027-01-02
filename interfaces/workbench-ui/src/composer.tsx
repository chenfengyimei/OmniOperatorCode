import { useId } from 'react';
import { BudgetRequest } from './budget-request.js';
import { buildPreflightText } from './build-preflight.js';
import { ReviewAttachment } from './change-feedback.js';
import { ContextMeter } from './context-meter.js';
import { MessageQueue } from './message-queue.js';
import { engineeringMode, modeInfo, textModes } from '@omnioperator/workbench-client';
import { effortLabel, providerName } from './model-config.js';
import { EffortMenu, ModelMenu } from './model-picker.js';
import { PermissionPicker } from './permission-picker.js';
import { Preview } from './turn-preview.js';
import { describe, format, Icon } from './ui.js';
import type { ChatProps, ChatHistory } from './conversation-types.js';
import type { DraftEditor } from './composer-draft.js';
import type { ComposerModel } from './composer-model.js';
import type { ComposerMenus } from './composer-menus.js';
import type { ComposerPreview } from './composer-preview.js';
import type { ComposerSend } from './composer-send.js';

const saveLabels = {
  manual: ['草稿保存待核查', 'Draft save unconfirmed'],
  submitted: ['消息已受理，原草稿保存待核查', 'Message accepted. Original draft save unconfirmed.'],
  cleanup: ['消息已受理，草稿清理待核查', 'Message accepted. Draft cleanup unconfirmed.'],
};
const checkLabels = {
  manual: ['核查原保存', 'Check original save'],
  submitted: ['核查原保存并清理已发送的草稿', 'Check save and clear sent draft'],
  cleanup: ['核查草稿清理', 'Check draft cleanup'],
};

type ComposerProps = {
  options: Pick<
    ChatProps,
    | 'tools'
    | 'session'
    | 'snapshot'
    | 'anchor'
    | 'clear'
    | 'active'
    | 'build'
    | 'connectModel'
    | 'direct'
    | 'editFeedback'
    | 'environment'
    | 'files'
    | 'inspect'
    | 'projectResults'
    | 'sendKey'
    | 'workMode'
  >;
  history: ChatHistory;
  reviewRun: string | undefined;
  editor: DraftEditor;
  model: ComposerModel;
  menus: ComposerMenus;
  preparation: ComposerPreview;
  delivery: ComposerSend;
};
export function Composer({
  options: props,
  history,
  reviewRun,
  editor,
  model,
  menus,
  preparation,
  delivery,
}: ComposerProps) {
  const { tools, snapshot, anchor, session, clear } = props;
  const { request, error, lang: en } = tools;
  const { thread, headPage } = history;
  const enIndex = en ? 1 : 0;
  const { unavailable, mode, value, worker, conflict, waitingForDraft, input, pending } = editor;
  const { activeModel, models, tuning, ready } = model;
  const { modelOpen, setModelOpen } = menus;
  const { concurrent, preview, buildState, buildIssue, preflight, buildBlocked, followUp, batch } =
    preparation;
  const { preparingSend, queuedSend, waitForChange, starting, canRescan, send } = delivery;
  const contextId = useId();
  return (
    <div className="composeWrap">
      {!props.direct && editor.canRead && (
        <p className="muted">
          {!snapshot.model
            ? en
              ? 'No model bound. Connect one in the full local workbench.'
              : '尚未绑定模型。请在本机完整工作台中连接模型。'
            : en
              ? 'To change models, permissions or build settings, enter open in the launcher terminal.'
              : '如需切换模型、调整权限或配置构建环境，请在启动终端输入 open 打开完整工作台。'}
        </p>
      )}
      {models.enabled && (models.error === 'READ' || models.pending) && (
        <button
          type="button"
          className="model-help"
          onClick={models.pending ? props.connectModel : models.reload}
        >
          {models.pending
            ? en
              ? 'Check model change'
              : '核查模型更改'
            : en
              ? 'Refresh model connections'
              : '刷新模型连接'}
        </button>
      )}
      {editor.notSent && (
        <p className="build-preflight warning" role="status">
          {editor.notSent === 'SEND_TIMEOUT' && !preparingSend && !buildBlocked
            ? en
              ? 'Ready. Send your message when you’re ready.'
              : '现在可以发送了。刚才的内容还在输入框里。'
            : describe(editor.notSent, en)}
        </p>
      )}
      {mode !== 'build' && queuedSend?.after && waitForChange && (
        <p className="muted" role="status">
          {en ? 'I’ll send this when the previous change is saved.' : '上一条修改保存后会自动发送这条消息。'}
        </p>
      )}
      {props.projectResults && model.needsSetup && value.trim() ? (
        <p className="muted" role="status">
          {en
            ? 'Connect a model below to send this message.'
            : '请先在输入框右下角连接模型，再发送这条消息。'}
        </p>
      ) : !concurrent && preview === null ? (
        <div className="build-preflight warning" role="status">
          <span>
            {preflight.invalid
              ? en
                ? 'The workbench couldn’t process this message. Your draft is still here.'
                : '工作台暂时无法处理这条消息，内容已保留。'
              : en
                ? 'Connection interrupted before sending. Your draft is still here.'
                : '暂时无法发送，草稿已保留。'}
          </span>
          <button type="button" className="outline" onClick={preflight.retry}>
            {en ? 'Try again' : '重新核对'}
          </button>
        </div>
      ) : preparation.inspect && anchor ? (
        <p className="warning" role="status">
          {en
            ? 'Remove the attached reference before read-only analysis.'
            : '请先移除附加引用，只读调查仅接受消息中列出的文件。'}
        </p>
      ) : (
        !concurrent &&
        preview &&
        (preparation.showInspection || (!starting && !canRescan && preview.issue !== 'none')) &&
        (preparation.showInspection || !buildIssue) && (
          <Preview
            view={preflight.layout ?? undefined}
            switchToSuper={
              mode === 'work' && editor.allowedModes.includes('build') && !unavailable && !queuedSend
                ? () => editor.write(value, 'build')
                : undefined
            }
            openBudget={tools.budgets && tools.allow('work') ? tools.openBudget : undefined}
            pending={preflight.pending}
            en={en}
            automatic={
              model.grant?.mode === 'full' && !preflight.layout?.writable.some((file) => /\.txt$/i.test(file))
            }
          />
        )
      )}
      {preview?.kind === 'inspect' && !anchor && (preview.issue === 'scope' || preview.issue === 'stale') && (
        <button
          type="button"
          className="outline"
          disabled={buildState === 'busy' || buildState === 'prepare' || buildState === 'review'}
          onClick={() => void props.build.rescan()}
        >
          {en ? 'Rescan project' : '重新扫描项目'}
        </button>
      )}
      {buildBlocked &&
        (!props.projectResults || (!!value.trim() && ready)) &&
        !preparation.waitingForBuild &&
        buildIssue !== 'checking' &&
        preview !== null &&
        !preparation.showInspection &&
        (!preparation.previewBlocked || !!buildIssue) && (
          <div
            className={preparation.waitingForBuild ? 'build-preflight muted' : 'build-preflight warning'}
            role="status"
          >
            <Icon name="shield" size={15} />
            <span>{preparation.autoHint || buildPreflightText(buildIssue ?? 'checking', en)}</span>
            {buildState === 'empty' && (
              <>
                <span className="spacer" />
                <button type="button" className="outline" onClick={props.environment}>
                  {en ? 'Build settings' : '构建设置'}
                </button>
                <button type="button" className="outline" onClick={() => void props.build.rescan()}>
                  {en ? 'Rescan' : '重新扫描'}
                </button>
              </>
            )}
            {buildState !== 'empty' && (
              <>
                <span className="spacer" />
                <button
                  type="button"
                  aria-label={en ? 'Check again' : '重新核对'}
                  title={en ? 'Check again' : '重新核对'}
                  disabled={preparation.buildCheck.status === 'checking'}
                  onClick={() => {
                    if (props.build.checkReceipt) return void props.build.checkReceipt();
                    if (props.build.enabled) preparation.recheckDefaults();
                    void preparation.checkBuild();
                  }}
                >
                  <Icon name="refresh" size={15} />
                  {props.build.checkReceipt && (en ? 'Check again' : '重新核对')}
                </button>
                {props.build.checkReceipt ? null : buildState === 'model' ? (
                  <button type="button" className="outline" onClick={props.connectModel}>
                    {en ? 'Connect model' : '连接模型'}
                  </button>
                ) : (
                  <button type="button" className="outline" onClick={props.environment}>
                    {props.direct
                      ? en
                        ? 'Configure builds'
                        : '配置构建环境'
                      : en
                        ? 'View environment'
                        : '查看构建环境'}
                  </button>
                )}
              </>
            )}
          </div>
        )}
      {props.active &&
        tools.budgets &&
        !worker &&
        editor.family === 'super' &&
        headPage?.current.id === session &&
        headPage.budgetRequest &&
        headPage.budgetRequest.run === headPage.activeWork && (
          <BudgetRequest
            key={headPage.budgetRequest.run + ':' + headPage.budgetRequest.revision}
            session={session}
            offer={headPage.budgetRequest}
            tools={tools}
          />
        )}
      {preparation.queue.length > 0 && (
        <MessageQueue
          key={session}
          rows={preparation.queue}
          tools={tools}
          session={session}
          thread={thread}
        />
      )}
      {!tools.allow('chat') ? (
        <p className="muted">{en ? 'No chat access for this page' : '当前页面未授予会话操作权限'}</p>
      ) : (
        <form
          autoComplete="off"
          className="composer"
          data-draft-ready={!!session && !waitingForDraft && !pending && !conflict}
          data-saving={editor.savingDraft}
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          {models.permissionPending && (
            <div className="draft-conflict" role="status">
              <p>
                {en
                  ? 'Permission change unconfirmed. Automatic approvals are paused.'
                  : '权限修改尚未确认，自动批准已暂停。'}
              </p>
              <button
                type="button"
                disabled={models.savingPermission}
                onClick={() => void models.savePermission().catch(error)}
              >
                {en ? 'Check permission' : '核查权限'}
              </button>
            </div>
          )}
          {editor.failedRead === session && !pending && (
            <div className="draft-conflict" role="status">
              <p>
                {en
                  ? 'Saved draft unavailable. You can keep typing. Reload the draft before sending.'
                  : '未能读取已保存的草稿。可继续输入，发送前请重新读取。'}
              </p>
              <button type="button" onClick={() => editor.setFailedRead(undefined)}>
                {en ? 'Reload draft' : '重新读取草稿'}
              </button>
            </div>
          )}
          {pending &&
            !editor.inFlight &&
            (!editor.busy || (pending.action === 'save' && editor.phase === 'checking')) && (
              <div className="draft-conflict">
                <p role="status">
                  {pending.action === 'save'
                    ? saveLabels[pending.purpose][enIndex]
                    : en
                      ? 'Awaiting confirmation'
                      : '等待确认受理结果'}{' '}
                </p>
                <button
                  ref={editor.checkButton}
                  type="button"
                  aria-disabled={editor.busy || undefined}
                  aria-busy={editor.busy || undefined}
                  onKeyDown={(e) => {
                    if (e.repeat && e.key === 'Enter') e.preventDefault();
                  }}
                  onClick={() => void editor.reconcile()}
                >
                  {pending.action === 'save'
                    ? checkLabels[pending.purpose][enIndex]
                    : en
                      ? 'Inspect original request'
                      : '按原请求核查'}
                </button>
              </div>
            )}
          {!pending && conflict && (
            <div className="draft-conflict" ref={editor.comparison} tabIndex={-1} role="alert">
              <strong>{en ? 'Draft updated elsewhere' : '另一个客户端已保存新草稿'}</strong>
              <pre>{conflict.text || (en ? 'Empty draft' : '空草稿')}</pre>
              <div className="bar">
                <button type="button" onClick={() => editor.resolve(conflict, false)}>
                  {en ? 'Use saved draft' : '使用已保存的草稿'}
                </button>
                <button type="button" onClick={() => editor.resolve(conflict, true)}>
                  {en ? 'Keep my edits' : '保留本地编辑'}
                </button>
              </div>
            </div>
          )}
          {batch && (
            <ReviewAttachment
              key={batch.run}
              anchor={batch}
              en={en}
              change={(next) => {
                if (unavailable) return;
                if (next) props.editFeedback(next);
                else clear();
              }}
            />
          )}
          {anchor && !batch && (
            <button
              className="chip"
              type="button"
              ref={editor.quote}
              aria-description={en ? 'Remove reference' : '移除引用'}
              onClick={() => {
                clear();
                input.current?.focus();
              }}
            >
              {'run' in anchor &&
                (anchor.side === 'base' ? (en ? 'Base · ' : '基准 · ') : en ? 'Candidate · ' : '候选 · ')}
              {anchor.file} · L{anchor.line}
              {anchor.end > anchor.line ? '–' + anchor.end : ''}
              <Icon name="close" />
            </button>
          )}
          {editor.expired && (
            <p className="warning" role="status">
              {en
                ? 'Reference expired. Rescan and select the lines again, or remove the reference.'
                : '引用已失效。请重新扫描并选行，或移除引用。'}
            </p>
          )}
          {preparation.annotationsInvalid && (
            <p className="warning" role="status">
              {en ? 'Fill in or remove empty comments.' : '请填写或删除空白批注。'}
            </p>
          )}
          {(!editor.draftFits || preparation.tooLong) && (
            <p className={preparation.tooLong ? 'warning' : 'muted'} role="status">
              {preparation.tooLong
                ? (en ? 'Shorten by ' : '请缩短 ') +
                  format(
                    preparation.length > preparation.turnLimit
                      ? preparation.length - preparation.turnLimit
                      : preparation.extraBytes,
                  ) +
                  (preparation.length > preparation.turnLimit
                    ? en
                      ? ' characters before sending.'
                      : ' 个字符，原文已保留。'
                    : en
                      ? ' UTF-8 bytes before sending.'
                      : ' 个 UTF-8 字节，原文已保留。')
                : en
                  ? 'This server saves drafts up to 4,096 characters.'
                  : '当前服务最多保存 4,096 个字符的草稿。'}
            </p>
          )}
          <textarea
            autoComplete="off"
            ref={input}
            aria-label={en ? 'Message' : '消息'}
            placeholder={
              batch
                ? en
                  ? 'Optional instructions for this review…'
                  : '可补充总体要求，直接发送即可…'
                : worker
                  ? worker.role === 'reviewer'
                    ? en
                      ? 'Message the reviewer…'
                      : '给评审发送消息…'
                    : en
                      ? 'Message the Worker…'
                      : '给 Worker 发送消息…'
                  : preparation.starter && engineeringMode(mode)
                    ? en
                      ? 'Describe a new project, like a personal website or a Python script…'
                      : '描述新项目，例如做一个个人主页，或写一个 Python 脚本…'
                    : mode === 'work'
                      ? en
                        ? 'Describe the change to make here…'
                        : '描述任务，当前会话会直接修改并检查…'
                      : mode === 'build'
                        ? en
                          ? 'Describe your goal for Main to plan and delegate…'
                          : '描述任务，例如帮我做一个个人主页…'
                        : en
                          ? 'Ask a question or discuss a plan…'
                          : '提问或讨论方案，Chat 不会调用工具…'
            }
            title={
              props.sendKey === 'modifier'
                ? en
                  ? '⌘ / Ctrl + Enter to send'
                  : '⌘ / Ctrl + Enter 发送'
                : en
                  ? 'Shift + Enter for a new line'
                  : 'Shift + Enter 换行'
            }
            rows={2}
            value={value}
            aria-invalid={preparation.tooLong}
            onChange={(e) => {
              editor.write(e.target.value, mode);
            }}
            onFocus={() => {
              // A blur can interrupt composition without compositionend.
              // A new focus starts a new editing interval.
              editor.ime.current = false;
              editor.setComposing(false);
            }}
            onCompositionStart={() => {
              editor.ime.current = true;
              editor.setComposing(true);
            }}
            onCompositionEnd={() => {
              editor.ime.current = false;
              editor.setComposing(false);
            }}
            readOnly={editor.phase === 'sending'}
            disabled={unavailable && editor.phase !== 'sending'}
            onKeyDown={(e) => {
              if (props.direct && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                if (editor.autosave && !e.repeat && !e.nativeEvent.isComposing) editor.saveDraft();
                return;
              }
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                (props.sendKey === 'enter' || e.metaKey || e.ctrlKey) &&
                !editor.ime.current &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229
              ) {
                e.preventDefault();
                // A held Enter can outlive the focused lookup button.
                if (!e.repeat) void send();
              }
            }}
          />
          <div className="bar composer-actions">
            <button
              type="button"
              ref={menus.contextButton}
              aria-label={en ? 'Add a reference or review changes' : '添加引用或查看改动'}
              aria-haspopup="menu"
              title={en ? 'Add a reference or review changes' : '添加引用或查看改动'}
              aria-expanded={menus.contextOpen}
              aria-controls={menus.contextOpen ? contextId : undefined}
              className={menus.contextOpen ? 'context-trigger active' : 'context-trigger'}
              onClick={() => menus.setContextOpen((open) => !open)}
            >
              <Icon name="add" size={20} />
            </button>
            {menus.contextOpen && (
              <div
                ref={menus.contextMenu}
                id={contextId}
                className="composer-context-menu"
                role="menu"
                aria-label={en ? 'References & changes' : '引用与改动'}
              >
                <strong>{en ? 'References & changes' : '引用与改动'}</strong>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    menus.setContextOpen(false);
                    props.files();
                  }}
                >
                  <Icon name="folder" />
                  <span>
                    <b>{en ? 'Reference source' : '引用源码'}</b>
                    <small>
                      {en
                        ? 'Select authorized lines from the current project'
                        : '从当前项目选择已授权的源码行'}
                    </small>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!reviewRun}
                  onClick={() => {
                    if (!reviewRun) return;
                    menus.setContextOpen(false);
                    props.inspect(reviewRun);
                  }}
                >
                  <Icon name="diff" />
                  <span>
                    <b>{en ? 'Open current changes' : '查看当前差异'}</b>
                    <small>
                      {reviewRun
                        ? en
                          ? 'Open the latest candidate and evidence'
                          : '打开最近候选与复验证据'
                        : en
                          ? 'Available after a candidate is created'
                          : '生成候选后可用'}
                    </small>
                  </span>
                </button>
                <div className="composer-context-note" role="note">
                  <Icon name="info" size={15} />
                  {en
                    ? 'Conversation history, mode and draft stay attached to this session. No files are sent until you submit.'
                    : '会话历史、模式和草稿会继续保留在当前会话中。提交前不会发送文件。'}
                </div>
              </div>
            )}
            <fieldset className="seg" aria-label={en ? 'Conversation mode' : '会话模式'}>
              {!editor.loadingModes &&
                editor.allowedModes.map((m) => (
                  <button
                    type="button"
                    disabled={unavailable || (m === 'work' && !props.workMode)}
                    onClick={() => editor.write(value, m)}
                    aria-pressed={mode === m}
                    title={
                      m === 'work' && !props.workMode
                        ? en
                          ? 'Update the local gateway to use Work.'
                          : '请更新本机网关后使用 Work。'
                        : modeInfo[m][enIndex]
                    }
                    key={m}
                  >
                    {textModes[m]}
                  </button>
                ))}
            </fieldset>
            <PermissionPicker
              key={JSON.stringify([
                session,
                model.connection,
                activeModel?.model,
                models.data?.revision,
                model.saved?.revision,
              ])}
              en={en}
              selected={model.displayGrant?.mode ?? (!session ? model.newPermission : 'ask')}
              choose={model.changePermission}
              trigger={menus.permissionButton}
              menu={menus.permissionMenu}
              open={menus.permissionOpen}
              toggle={menus.setPermissionOpen}
              newChat={!session}
              saving={models.savingPermission}
              disabled={
                !props.direct ||
                !ready ||
                unavailable ||
                !models.remember ||
                model.savingPermission ||
                (!!session && !model.saved)
              }
              local={activeModel?.provider === 'local'}
              destination={
                activeModel
                  ? (model.selectedModel?.name ?? providerName(activeModel.provider, en, models.catalogue)) +
                    ' · ' +
                    activeModel.model
                  : ''
              }
            />
            <span className="spacer" />
            <ContextMeter
              key={'window-' + tuning.scope}
              tuning={tuning}
              en={en}
              head={props.active ? headPage : undefined}
              text={value}
              mode={mode}
              reference={!!anchor}
              request={request}
            />
            {!props.direct && session && (
              <button
                type="button"
                className="save-draft"
                disabled={
                  unavailable || editor.savingDraft || !!conflict || waitingForDraft || !editor.draftFits
                }
                onClick={editor.saveDraft}
              >
                {en ? 'Save draft' : '保存草稿'}
              </button>
            )}
            <div className="model-picker">
              <button
                type="button"
                ref={menus.modelButton}
                className="model-picker-trigger"
                aria-label={en ? 'Choose model for this conversation' : '选择本会话模型'}
                aria-haspopup="dialog"
                aria-expanded={modelOpen === 'model'}
                aria-controls={modelOpen === 'model' ? menus.pickerId : undefined}
                disabled={model.pickerDisabled}
                title={
                  activeModel
                    ? (model.selectedModel?.name ??
                        providerName(activeModel.provider, en, models.catalogue)) +
                      ' · ' +
                      activeModel.model
                    : en
                      ? 'Connect model'
                      : '连接模型'
                }
                onClick={() => {
                  if (model.hasModelMenu) setModelOpen(modelOpen === 'model' ? undefined : 'model');
                  else props.connectModel();
                }}
              >
                <span>
                  {model.needsSetup
                    ? activeModel
                      ? en
                        ? 'Reconnect'
                        : '重新连接'
                      : en
                        ? 'Connect model'
                        : '连接模型'
                    : (activeModel?.model ?? (en ? 'Choose model' : '选择模型'))}
                </span>
                {models.enabled && (!activeModel || model.needsSetup || !models.display?.fallbackWindow) && (
                  <Icon name="down" size={13} />
                )}
              </button>
              {activeModel && !model.needsSetup && models.display?.fallbackWindow && (
                <button
                  type="button"
                  className="effort-value"
                  ref={menus.effortButton}
                  aria-label={
                    (en ? 'Reasoning effort · ' : '推理强度 · ') + effortLabel(tuning.reasoning, en)
                  }
                  title={en ? 'Reasoning effort' : '推理强度'}
                  aria-haspopup="menu"
                  aria-expanded={modelOpen === 'effort'}
                  aria-controls={modelOpen === 'effort' ? menus.pickerId : undefined}
                  disabled={model.pickerDisabled || !tuning.enabled}
                  onClick={() => setModelOpen(modelOpen === 'effort' ? undefined : 'effort')}
                >
                  {effortLabel(tuning.reasoning, en)}
                  <Icon name={modelOpen === 'effort' ? 'up' : 'down'} size={13} />
                </button>
              )}
              {modelOpen === 'model' && (
                <ModelMenu
                  menu={menus.picker}
                  id={menus.pickerId}
                  en={en}
                  models={models}
                  selected={tuning.selected}
                  choose={(next) => {
                    model.changeModel(next);
                    setModelOpen(undefined);
                    menus.modelButton.current?.focus({ preventScroll: true });
                  }}
                  settings={() => {
                    setModelOpen(undefined);
                    menus.modelButton.current?.focus({ preventScroll: true });
                    props.connectModel();
                  }}
                />
              )}
              {modelOpen === 'effort' && (
                <EffortMenu
                  menu={menus.picker}
                  id={menus.pickerId}
                  en={en}
                  tuning={tuning}
                  choose={(level) => {
                    tuning.setReasoning(level);
                    setModelOpen(undefined);
                    menus.effortButton.current?.focus({ preventScroll: true });
                  }}
                />
              )}
            </div>
            <button
              type="submit"
              className="primary send"
              aria-busy={!!queuedSend}
              data-preparing={preparingSend}
              title={
                queuedSend
                  ? en
                    ? 'Sending…'
                    : '正在发送…'
                  : followUp
                    ? followUp.mode === 'steer'
                      ? en
                        ? 'Steer current task'
                        : '引导当前任务'
                      : en
                        ? 'Add to queue'
                        : '加入队列'
                    : concurrent
                      ? en
                        ? 'Send to Main'
                        : '交给 Main 调度'
                      : undefined
              }
              aria-label={en ? 'Send' : '发送'}
              disabled={!delivery.canSend || !!queuedSend}
            >
              {queuedSend ? (
                <span role="status" aria-label={en ? 'Sending' : '正在发送'}>
                  …
                </span>
              ) : (
                <Icon name="send" size={17} />
              )}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

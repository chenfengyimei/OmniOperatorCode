import { type RefObject, useId, useState } from 'react';
import type { PermissionMode } from './chat-approval.js';
import { Icon, Modal } from './ui.js';

export { descriptions as permissionDescriptions, labels as permissionLabels };

const modes = ['ask', 'assist', 'full'] as const;
const labels = {
  ask: ['请求批准权限', 'Ask for approval'],
  assist: ['帮我批准权限', 'Auto-approve chat'],
  full: ['完全权限', 'Full access'],
} as const;
const concise = {
  ask: ['请求批准', 'Ask first'],
  assist: ['帮我批准', 'Auto-approve'],
  full: labels.full,
};
const descriptions = {
  ask: [
    '每次发送给模型前先询问。开发任务确认一次，通过检查后自动保存到当前项目。',
    'Ask before sending data or running isolated builds.',
  ],
  assist: [
    '自动批准 Chat 的普通消息。文件引用、Super 和 Work 仍需确认。',
    'Approve ordinary Chat requests. Ask for references, Super and Work.',
  ],
  full: [
    '自动批准模型外发、文件引用和隔离构建。只读分析也会发送选中文件。新开发任务通过检查后自动保存到当前项目，撤销和 Git 操作仍需确认。',
    'Approve requests, references and builds. Read-only analysis sends the selected files too. Save new changes to this project automatically after checks pass. Confirm undo and Git separately.',
  ],
};
const localDescriptions = {
  ask: [
    '只读分析和开发任务开始前询问。开发任务通过检查后自动保存到当前项目。',
    'Ask before each read-only analysis or isolated build.',
  ],
  assist: [
    '本机 Chat 无需审批，Super 和 Work 仍需确认。',
    'Local Chat needs no approval. Ask before Super and Work.',
  ],
  full: [
    '只读分析自动把选中文件发给本机模型。自动批准隔离构建。新开发任务通过检查后自动保存到当前项目，撤销和 Git 操作仍需确认。',
    'Send selected files to the local model for read-only analysis and approve isolated builds. Save new changes to this project automatically after checks pass. Confirm undo and Git separately.',
  ],
};
const glyphs = { ask: 'shield', assist: 'check', full: 'unlock' } as const;
export function PermissionPicker({
  en,
  selected,
  choose,
  trigger,
  menu,
  open,
  toggle,
  disabled,
  newChat,
  saving,
  destination,
  local,
}: {
  en: boolean;
  selected: PermissionMode;
  choose: (mode: PermissionMode) => void;
  trigger: RefObject<HTMLButtonElement | null>;
  menu: RefObject<HTMLDivElement | null>;
  open: boolean;
  toggle: (open: boolean) => void;
  disabled: boolean;
  newChat: boolean;
  saving: boolean;
  destination: string;
  local: boolean;
}) {
  const menuId = useId();
  const [confirm, ask] = useState<'assist' | 'full'>();
  const i = en ? 1 : 0;
  const description = (mode: PermissionMode) => (local ? localDescriptions : descriptions)[mode][i];
  function pick(mode: PermissionMode) {
    toggle(false);
    trigger.current?.focus({ preventScroll: true });
    if (mode === selected) return;
    if (mode === 'ask') choose(mode);
    else ask(mode);
  }
  return (
    <>
      <button
        type="button"
        className="permission-trigger"
        data-mode={selected}
        aria-busy={saving}
        ref={trigger}
        aria-label={(en ? 'Permission mode · ' : '权限模式 · ') + labels[selected][i]}
        title={labels[selected][i]}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => toggle(!open)}
      >
        <Icon name={glyphs[selected]} size={16} />
        <span>{saving ? (en ? 'Saving…' : '保存中…') : concise[selected][i]}</span>
        <Icon name="down" size={13} />
      </button>
      {open && (
        <div
          className="composer-context-menu permission-menu"
          id={menuId}
          ref={menu}
          role="menu"
          aria-label={en ? 'Permissions' : '权限模式'}
        >
          <strong>{en ? 'Permissions for this chat' : '本会话权限'}</strong>
          {modes.map((mode) => (
            <button
              type="button"
              key={mode}
              role="menuitemradio"
              data-mode={mode}
              aria-checked={selected === mode}
              aria-label={labels[mode][i]}
              onClick={() => pick(mode)}
            >
              <Icon name={glyphs[mode]} size={17} />
              <span>
                <b>{labels[mode][i]}</b>
                <small>{description(mode)}</small>
              </span>
              {mode === selected && <Icon name="check" size={15} />}
            </button>
          ))}
        </div>
      )}
      {confirm && (
        <Modal
          title={(en ? 'Enable ' : '启用') + labels[confirm][i] + (en ? '?' : '？')}
          close={() => ask(undefined)}
        >
          <p className="break">
            <b>{destination}</b>
          </p>
          <p>{description(confirm)}</p>
          <p>
            {en
              ? 'Requests may include your message and prior exchanges within the context window. Charges may apply.'
              : '可能发送消息正文和上下文窗口内的历史对话，供应商可能收取费用。'}
          </p>
          {confirm === 'full' && (
            <p className="warning">
              {en
                ? 'Builds may expose project files to the model and run configured tests in isolation.'
                : '构建可能向模型提供项目文件，在隔离环境中改动候选文件并运行已配置的测试。'}
            </p>
          )}
          <p>
            {en
              ? (newChat ? 'Saved on this device with your first message. ' : 'Saved on this device. ') +
                'Applies to new messages in this chat after a refresh or restart. Changing models resets the mode. Pending approvals still need your review.'
              : (newChat ? '首条消息受理后保存在本机。' : '保存在本机。') +
                '刷新或重启后，对本会话的新消息仍生效。切换模型后恢复逐次审批，已有待办仍需确认。'}
          </p>
          <footer>
            <button type="button" onClick={() => ask(undefined)}>
              {en ? 'Cancel' : '取消'}
            </button>
            <button
              type="button"
              className="primary"
              disabled={disabled}
              onClick={() => {
                choose(confirm);
                ask(undefined);
              }}
            >
              {en ? 'Enable for this chat' : '确认启用'}
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}

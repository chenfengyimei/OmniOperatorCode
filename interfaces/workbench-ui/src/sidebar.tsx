import { useHost } from './host.js';
import { useEffect, useId, useRef, useState } from 'react';
import type { Conversation, Tools } from './channel.js';
import type { useBranchCreation, useChatCommands } from './receipt.js';
import { conversationName } from './request-text.js';
import { SessionMenu } from './session-menu.js';
import { Icon, type IconName, Modal } from './ui.js';

type Action = {
  icon: IconName;
  name: string;
  disabled?: boolean;
  run: () => void;
};

export function RailMenu({
  en,
  label,
  items,
  attention = false,
}: {
  en: boolean;
  label: string;
  items: Action[];
  attention?: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, toggle] = useState(false);
  const id = useId();
  return (
    <>
      <button
        type="button"
        className="rail-more"
        ref={trigger}
        aria-label={label}
        data-review={attention || undefined}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => toggle(!open)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            toggle(true);
          }
        }}
      >
        <Icon name="more" size={16} />
      </button>
      {open && (
        <SessionMenu trigger={trigger} toggle={toggle} en={en} id={id} label={label}>
          {items.map(({ icon, name, disabled, run }) => (
            <button
              type="button"
              key={icon}
              role="menuitem"
              disabled={disabled}
              onClick={() => {
                toggle(false);
                trigger.current?.focus({ preventScroll: true });
                run();
              }}
            >
              <Icon name={icon} size={16} />
              {name}
            </button>
          ))}
        </SessionMenu>
      )}
    </>
  );
}

type RowActions = {
  row: Conversation;
  tools: Tools;
  branch: ReturnType<typeof useBranchCreation>;
  commands: ReturnType<typeof useChatCommands>;
  followChat: (operation: Promise<string | undefined>) => Promise<void>;
  current: boolean;
  blocked: boolean;
  sessionOptions: boolean;
  merge?: () => void;
  mergeDisabled?: boolean;
};

export function SessionOptions({
  row,
  tools,
  branch,
  commands,
  followChat,
  current,
  blocked,
  sessionOptions,
  merge,
  mergeDisabled,
}: RowActions) {
  const { writeText } = useHost();
  const en = tools.lang;
  const title = conversationName(row, en);
  const [editing, edit] = useState<{ original: Conversation; value: string }>();
  const [copy, showCopy] = useState<'copied' | 'manual'>();
  useEffect(() => {
    if (copy !== 'copied') return;
    const timer = window.setTimeout(() => showCopy(undefined), 1800);
    return () => window.clearTimeout(timer);
  }, [copy]);
  const pending = branch.entries.get(row.id);
  const archived = row.state === 'archived';
  const disabled =
    !tools.allow('chat') || blocked || !!pending || commands.busy('change', row.id, row.revision);
  const rename = en ? 'Rename conversation' : '重命名会话';
  const actions: Action[] = [];
  if (sessionOptions)
    actions.push(
      {
        icon: row.pinned ? 'unpin' : 'pin',
        name: row.pinned ? (en ? 'Unpin conversation' : '取消置顶') : en ? 'Pin conversation' : '置顶会话',
        disabled,
        run: () => void commands.pin(row),
      },
      {
        icon: 'pencil',
        name: en ? 'Rename' : '重命名',
        disabled,
        run: () => edit({ original: row, value: title }),
      },
    );
  actions.push(
    {
      icon: 'copy',
      name: en ? 'Copy session ID' : '复制 Session ID',
      run: async () => {
        try {
          await writeText(row.id);
          showCopy('copied');
        } catch {
          showCopy('manual');
        }
      },
    },
    pending?.state === 'unknown'
      ? {
          icon: 'history',
          name: en ? 'Check original branch' : '核查原分支',
          run: () => void followChat(branch.inspect(row.id)),
        }
      : {
          icon: 'branch',
          name: en ? 'Branch conversation' : '分叉会话',
          disabled,
          run: () => void followChat(branch.create(row)),
        },
    ...(merge
      ? [
          {
            icon: 'graph' as const,
            name: en ? 'Merge Super conversations' : '合并 Super 会话',
            disabled: disabled || !!mergeDisabled,
            run: merge,
          },
        ]
      : []),
    {
      icon: archived ? 'restore' : 'archive',
      name: archived ? (en ? 'Restore conversation' : '恢复会话') : en ? 'Archive conversation' : '归档会话',
      disabled: disabled || commands.hasControl(row.id),
      run: () => {
        const result = commands.change(row, archived ? 'resume' : 'archive');
        if (current && !archived) void followChat(result.then((accepted) => (accepted ? '' : undefined)));
      },
    },
  );
  const stale = editing && editing.original.revision !== row.revision;
  const name = editing?.value.trim();
  const canSave = !!name && name !== title && !disabled && !stale;
  return (
    <>
      <RailMenu
        en={en}
        label={
          (pending?.state === 'unknown'
            ? en
              ? 'Check original branch · '
              : '核查原分支 · '
            : en
              ? 'More actions · '
              : '更多操作 · ') + title
        }
        items={actions}
        attention={pending?.state === 'unknown'}
      />
      {editing && (
        <Modal title={rename} close={() => edit(undefined)}>
          <form
            className="session-rename"
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault();
              if (!canSave) return;
              edit(undefined);
              void commands.rename(editing.original, name);
            }}
          >
            <input
              autoComplete="off"
              data-search
              aria-label={en ? 'Conversation name' : '会话名称'}
              value={editing.value}
              required
              maxLength={120}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => edit({ ...editing, value: e.target.value })}
            />
            {stale && (
              <p role="alert">
                {en
                  ? 'This conversation changed. Reopen the menu to rename it.'
                  : '会话已更新，请重新打开菜单后再改名。'}
              </p>
            )}
            <footer>
              <button type="button" onClick={() => edit(undefined)}>
                {en ? 'Cancel' : '取消'}
              </button>
              <button type="submit" className="primary" disabled={!canSave}>
                {en ? 'Save' : '保存'}
              </button>
            </footer>
          </form>
        </Modal>
      )}
      {copy === 'copied' && (
        <span role="status" className="session-copied">
          <Icon name="tick" size={15} />
          {en ? 'Session ID copied' : '已复制 Session ID'}
        </span>
      )}
      {copy === 'manual' && (
        <Modal
          title={en ? 'Select and copy the session ID' : '请选择并复制 Session ID'}
          close={() => showCopy(undefined)}
        >
          <input
            autoComplete="off"
            readOnly
            data-search
            aria-label="Session ID"
            value={row.id}
            onFocus={(e) => e.currentTarget.select()}
          />
        </Modal>
      )}
    </>
  );
}

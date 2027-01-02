import type { Preferences } from '@omnioperator/wb-contracts';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { activeMode, modeInfo, modes, textModes } from '@omnioperator/workbench-client';
import { permissionDescriptions, permissionLabels } from './permission-picker.js';
import { AvatarMark, ProfileSettings, type usePersonalProfile } from './personal-profile.js';
import { BudgetSettings, UsageSettings } from './settings-budget.js';
import { Field, type SettingsProps, type SettingsSection } from './settings-shared.js';
import { minimumWindow, parseCustomWindow, presetLabel } from '@omnioperator/workbench-client';
import { EnvironmentSettings } from './settings-build.js';
import { describe, Icon, type IconName, useDismissBackdrop } from './ui.js';
import { ProviderSettings } from './settings-providers.js';

export type { SettingsSection } from './settings-shared.js';

type Personal = ReturnType<typeof usePersonalProfile>;

export function ProfileMenu({
  profile,
  en,
  openSettings,
}: {
  en: boolean;
  profile: Personal['value'];
  openSettings: (section?: SettingsSection) => void;
}) {
  const [open, setOpen] = useState(false);
  const dock = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback((restore = false) => {
    setOpen(false);
    if (restore) trigger.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!open) return;
    const closeMenu = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(true);
      }
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !dock.current?.contains(event.target)) close();
    };
    window.addEventListener('keydown', closeMenu);
    window.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('keydown', closeMenu);
      window.removeEventListener('pointerdown', outside);
    };
  }, [open, close]);
  return (
    <div className="profile-dock" ref={dock}>
      {open && (
        <div className="profile-menu" role="menu" aria-label={en ? 'Local profile menu' : '本机个人菜单'}>
          <div className="profile-menu-head">
            <AvatarMark profile={profile} size={38} />
            <span>
              <b>{profile.nickname}</b>
              <small>{en ? 'Local profile' : '本机资料'}</small>
            </span>
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              close(true);
              openSettings('profile');
            }}
          >
            <Icon name="person" />
            {en ? 'Personal information' : '个人信息'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              close(true);
              openSettings('chat');
            }}
          >
            <Icon name="settings" />
            {en ? 'Settings' : '设置'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              close(true);
              openSettings('providers');
            }}
          >
            <Icon name="key" />
            {en ? 'Models & providers' : '模型与供应商'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              close(true);
              openSettings('budget');
            }}
          >
            <Icon name="meter" />
            {en ? 'Budget center' : '预算中心'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              close(true);
              openSettings('usage');
            }}
          >
            <Icon name="wallet" />
            {en ? 'Usage & costs' : '用量与费用'}
          </button>
        </div>
      )}
      <button
        type="button"
        className="profile-trigger"
        ref={trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <AvatarMark profile={profile} />
        <span>
          <b>{profile.nickname}</b>
          <small>{en ? 'Local profile' : '本机资料'}</small>
        </span>
        <Icon name={open ? 'down' : 'up'} size={15} />
      </button>
    </div>
  );
}

const sections: [SettingsSection, IconName, string, string][] = [
  ['profile', 'person', '个人信息', 'Personal information'],
  ['providers', 'key', '模型与供应商', 'Models & providers'],
  ['chat', 'chat', '会话与权限', 'Chat & permissions'],
  ['project', 'sliders', '当前项目', 'Current project'],
  ['environment', 'shield', '构建环境', 'Build environment'],
  ['budget', 'meter', '预算中心', 'Budget center'],
  ['usage', 'wallet', '用量与费用', 'Usage & costs'],
  ['appearance', 'palette', '外观与无障碍', 'Appearance & accessibility'],
  ['shortcuts', 'keyboard', '快捷键', 'Shortcuts'],
  ['about', 'info', '关于与更新', 'About & updates'],
];

type Section = SettingsSection;

function ProjectSettings({
  project,
  en,
  folders,
  snapshotModel,
  open,
}: Pick<SettingsProps, 'project' | 'en' | 'folders' | 'snapshotModel'> & {
  open: (section: Section) => void;
}) {
  return (
    <div className="settings-section">
      <div className="settings-card settings-links">
        <div>
          <Icon name="folder" />
          <span>
            <b>{project.name}</b>
            <small>
              {en
                ? 'Trusted folders are restored when you reopen the workbench.'
                : '重启自动恢复仍受信任的工作目录。'}
            </small>
          </span>
          <button type="button" className="outline" onClick={folders}>
            {en ? 'Manage folders' : '管理工作目录'}
          </button>
        </div>
        <div>
          <Icon name="key" />
          <span>
            <b>{en ? 'Global default' : '全局默认模型'}</b>
            <small>{snapshotModel?.model ?? (en ? 'No default model' : '尚未连接模型')}</small>
          </span>
          <button type="button" className="outline" onClick={() => open('providers')}>
            {en ? 'Manage models' : '管理模型'}
          </button>
        </div>
        <div>
          <Icon name="box" />
          <span>
            <b>{en ? 'Build environment' : '构建环境'}</b>
            <small>
              {en
                ? 'Share the engine and choose files per project.'
                : '引擎可跨项目复用，文件范围按项目单独确认。'}
            </small>
          </span>
          <button type="button" className="outline" onClick={() => open('environment')}>
            {en ? 'Configure' : '配置构建环境'}
          </button>
        </div>
        <div>
          <Icon name="meter" />
          <span>
            <b>{en ? 'Budget center' : '预算中心'}</b>
            <small>{en ? 'Worker concurrency, tokens and costs' : '并发调度、Token 和费用上限'}</small>
          </span>
          <button type="button" className="outline" onClick={() => open('budget')}>
            {en ? 'Edit budget' : '调整预算'}
          </button>
        </div>
      </div>
    </div>
  );
}

function ContextSetting({ en, tuning }: Pick<SettingsProps, 'en' | 'tuning'>) {
  const [draft, setDraft] = useState<string>();
  const current = tuning.customWindow;
  const preset = presetLabel(tuning.sliderWindow, tuning.maximum);
  const input = draft ?? String(current);
  const parsed = parseCustomWindow(input, tuning.maximum);
  const invalid = parsed === undefined;
  const fmt = (value: number) => value.toLocaleString('en-US');
  function commit() {
    if (draft === undefined || invalid) return;
    if (parsed !== current) tuning.setCustomWindow(parsed);
    setDraft(undefined);
  }
  return (
    <div className="settings-card settings-fields">
      <h3>{en ? 'Context window for this chat' : '本会话上下文长度'}</h3>
      <Field
        label={tuning.activeModel?.model ?? ''}
        hint={
          en
            ? `0 follows the chat slider (${preset}). For a custom limit, enter a number or 55.5k.`
            : `0 跟随会话滑条（${preset}）。自定义可填整数或 55.5k。`
        }
      >
        <div className="context-setting">
          <input
            aria-label={en ? 'Custom token count' : '自定义 Token 数'}
            autoComplete="off"
            type="text"
            inputMode="decimal"
            maxLength={16}
            spellCheck={false}
            value={input}
            aria-invalid={invalid}
            placeholder="0"
            onChange={(e) => setDraft(e.currentTarget.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Escape') e.currentTarget.blur();
              if (e.key === 'Enter') {
                e.preventDefault();
                if (!invalid) e.currentTarget.blur();
              }
            }}
          />
          <span>/ {fmt(tuning.maximum)} Token</span>
        </div>
        {invalid && (
          <small role="alert">
            {en ? 'Enter 0 or a whole token count within ' : '请输入 0 或范围内的整数 Token 数 '}
            {fmt(minimumWindow)} – {fmt(tuning.maximum)}
          </small>
        )}
      </Field>
    </div>
  );
}
function ConversationSettings({
  en,
  preferences: p,
  tuning,
  build,
}: Pick<SettingsProps, 'en' | 'preferences' | 'tuning'> & { build: () => void }) {
  const i = en ? 1 : 0;
  return (
    <div className="settings-section">
      <div className="settings-card settings-fields">
        <h3>{en ? 'Default mode for new chats' : '新会话默认模式'}</h3>
        <div className="mode-help-grid">
          {modes.map((mode) => (
            <button
              type="button"
              key={mode}
              aria-pressed={activeMode(p.value?.mode ?? 'build') === mode}
              disabled={!p.value || p.busy || (mode === 'work' && !p.workMode)}
              onClick={() => void p.change({ mode })}
            >
              <b>
                {textModes[mode]}
                {activeMode(p.value?.mode ?? 'build') === mode && <Icon name="check" size={14} />}
              </b>
              <span>{modeInfo[mode][i]}</span>
            </button>
          ))}
        </div>
        <div className="wrap">
          <button className="outline" type="button" onClick={build}>
            <Icon name="box" size={15} />
            {en ? 'Configure builds' : '配置构建环境'}
          </button>
          <small>{en ? 'Existing conversations keep their mode.' : '已有会话保留各自的模式。'}</small>
        </div>
        {p.enabled && (
          <Field
            label={en ? 'Send message' : '发送消息'}
            hint={en ? 'Shift + Enter always inserts a new line.' : 'Shift + Enter 始终换行。'}
          >
            <select
              autoComplete="off"
              value={p.value?.send ?? 'enter'}
              disabled={!p.value || p.busy}
              onChange={(e) => void p.change({ send: e.target.value === 'modifier' ? 'modifier' : 'enter' })}
            >
              <option value="enter">Enter</option>
              <option value="modifier">⌘ / Ctrl + Enter</option>
            </select>
          </Field>
        )}
        {p.enabled && p.routing && (
          <Field
            label={en ? 'Messages during work' : '运行中发送消息'}
            hint={
              en
                ? 'For Work and Worker chats only. Queue runs after this task. Steer updates the next step.'
                : '仅适用于 Work 和开发 Worker。排队会在当前任务后按顺序执行，引导会在下一步补充要求。'
            }
          >
            <select
              autoComplete="off"
              value={p.value?.followUp ?? 'queue'}
              disabled={!p.value || p.busy}
              onChange={(e) => void p.change({ followUp: e.target.value === 'steer' ? 'steer' : 'queue' })}
            >
              <option value="queue">{en ? 'Queue' : '排队'}</option>
              <option value="steer">{en ? 'Steer' : '引导'}</option>
            </select>
          </Field>
        )}
      </div>
      {tuning.enabled && <ContextSetting key={tuning.scope} en={en} tuning={tuning} />}
      <div className="settings-card settings-fields">
        <h3>{en ? 'Default permission for new chats' : '新会话默认权限'}</h3>
        <p className="muted">
          {en
            ? 'This setting is used when a new chat is created. Existing chats keep their own saved permission.'
            : '只影响新建会话，已有会话继续使用各自保存的权限。'}
        </p>
        <div className="permission-help-grid">
          {(['ask', 'assist', 'full'] as const).map((m) => (
            <button
              type="button"
              key={m}
              aria-pressed={(p.value?.permission ?? 'ask') === m}
              disabled={!p.value || p.busy}
              onClick={() => void p.change({ permission: m })}
            >
              <b>
                {permissionLabels[m][i]}
                {(p.value?.permission ?? 'ask') === m && <Icon name="check" size={14} />}
              </b>
              <span>{permissionDescriptions[m][i]}</span>
            </button>
          ))}
        </div>
        <small className="settings-note">
          {en
            ? 'You can still choose a different permission in an individual chat. Changing models resets that chat to ask first.'
            : '你仍可在单个会话中选择其他权限。切换模型后，该会话会恢复为逐次请求批准。'}
        </small>
      </div>
    </div>
  );
}

function SettingsPage({
  terminalSettings,
  connection,
  compact,
  density,
  tuning,
  personal,
  project,
  en,
  dark,
  request,
  models,
  usage,
  snapshotModel,
  language,
  theme,
  preferences,
  refresh,
  folders,
  initialSection = 'profile',
}: SettingsProps) {
  const [section, setSection] = useState<Section>(initialSection);
  const profile = personal.value;
  const nav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const menu = nav.current;
    if (!menu) return;
    const button = menu.querySelector<HTMLButtonElement>('button[data-section="' + section + '"]');
    if (!button) return;
    const center = () => {
      if (menu.scrollWidth > menu.clientWidth)
        menu.scrollLeft = button.offsetLeft - (menu.clientWidth - button.offsetWidth) / 2;
    };
    center();
    const observer = new ResizeObserver(center);
    observer.observe(menu);
    observer.observe(button);
    return () => observer.disconnect();
  }, [section]);
  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);
  const active = useMemo(() => sections.find((row) => row[0] === section), [section]);
  return (
    <div className="settings-layout">
      <aside ref={nav} className="settings-nav" aria-label={en ? 'Settings sections' : '设置分组'}>
        <div className="settings-nav-head">
          <AvatarMark profile={profile} size={42} />
          <div>
            <b>{profile.nickname}</b>
            <small>{project.name}</small>
          </div>
        </div>
        {sections.map(([id, icon, zh, english]) => (
          <button
            type="button"
            key={id}
            data-section={id}
            className={section === id ? 'selected' : ''}
            aria-current={section === id ? 'page' : undefined}
            onClick={() => setSection(id)}
          >
            <Icon name={icon} />
            {en ? english : zh}
          </button>
        ))}
        <div className="settings-nav-foot">
          <button type="button" onClick={language}>
            <Icon name="globe" />
            {en ? '中文' : 'English'}
          </button>
          <button type="button" onClick={theme}>
            <Icon name={dark ? 'sun' : 'moon'} />
            {en ? (dark ? 'Light theme' : 'Dark theme') : dark ? '浅色主题' : '深色主题'}
          </button>
        </div>
      </aside>
      <section className="settings-main">
        <header className="settings-top">
          <div>
            <small>{en ? 'Settings' : '设置'}</small>
            <h1>{en ? (active?.[3] ?? 'Settings') : (active?.[2] ?? '设置')}</h1>
          </div>
          <span className="settings-local">
            <span className="dot" />
            {en ? 'Local only' : '仅限本机'}
          </span>
        </header>
        {preferences.pending && (
          <div className="settings-notice" role="alert">
            {en ? 'A settings change has no confirmed receipt yet.' : '上次设置变更的结果尚未确认。'}
            <button type="button" className="outline" onClick={() => void preferences.check().then(refresh)}>
              {en ? 'Check original save' : '核查上次保存'}
            </button>
          </div>
        )}
        <div className="settings-scroll" key={section + preferences.epoch}>
          {!preferences.pending && preferences.problem && (
            <div role="alert" className="settings-form-error">
              {describe(preferences.problem, en)}
              <button type="button" onClick={() => void preferences.check()}>
                {en ? 'Reload' : '重新读取'}
              </button>
            </div>
          )}
          {section === 'chat' && (
            <ConversationSettings
              en={en}
              tuning={tuning}
              preferences={preferences}
              build={() => setSection('environment')}
            />
          )}
          {section === 'profile' && <ProfileSettings en={en} personal={personal} />}
          {section === 'providers' && (
            <ProviderSettings en={en} models={models} snapshotModel={snapshotModel} />
          )}
          {section === 'project' && (
            <ProjectSettings
              en={en}
              folders={folders}
              open={setSection}
              snapshotModel={snapshotModel}
              project={project}
            />
          )}
          {section === 'project' && connection}
          {section === 'environment' && (
            <EnvironmentSettings
              en={en}
              project={project}
              request={request}
              setup={preferences.enabled}
              terminalSettings={terminalSettings}
              controls={preferences}
              model={snapshotModel}
              ready={!!models.data?.ready}
              providers={() => setSection('providers')}
              refresh={refresh}
            />
          )}
          {section === 'budget' && (
            <BudgetSettings
              key={project.id}
              en={en}
              project={project}
              preferences={preferences}
              request={request}
              usage={usage}
              refresh={refresh}
              open={setSection}
            />
          )}
          {section === 'usage' && (
            <UsageSettings en={en} usage={usage} model={snapshotModel} project={() => setSection('budget')} />
          )}
          {section === 'appearance' && (
            <div className="settings-section">
              <h2>{en ? 'Appearance & accessibility' : '外观与无障碍'}</h2>
              <p>
                {en
                  ? 'Choose a theme and keep important status labels visible with text and color.'
                  : '选择主题，状态同时使用文字和颜色表达。'}
              </p>
              <div className="settings-card settings-fields">
                {preferences.enabled ? (
                  <>
                    <Field label={en ? 'Appearance' : '主题'}>
                      <select
                        autoComplete="off"
                        disabled={!preferences.value || preferences.busy}
                        value={preferences.value?.theme ?? 'system'}
                        onChange={(e) =>
                          void preferences.change({ theme: e.target.value as Preferences['theme'] })
                        }
                      >
                        <option value="system">{en ? 'Use system setting' : '跟随系统'}</option>
                        <option value="light">{en ? 'Light' : '浅色'}</option>
                        <option value="dark">{en ? 'Dark' : '深色'}</option>
                      </select>
                    </Field>
                    <Field label={en ? 'Language' : '语言'}>
                      <select
                        autoComplete="off"
                        disabled={!preferences.value || preferences.busy}
                        value={en ? 'en' : 'zh'}
                        onChange={language}
                      >
                        <option value="zh">简体中文</option>
                        <option value="en">English</option>
                      </select>
                    </Field>
                    <Field label={en ? 'Density' : '界面密度'}>
                      <select
                        autoComplete="off"
                        disabled={!preferences.value || preferences.busy}
                        value={preferences.value?.compact ? 'compact' : 'regular'}
                        onChange={(e) => void preferences.change({ compact: e.target.value === 'compact' })}
                      >
                        <option value="regular">{en ? 'Regular' : '舒适'}</option>
                        <option value="compact">{en ? 'Compact' : '紧凑'}</option>
                      </select>
                    </Field>
                  </>
                ) : (
                  <div className="wrap">
                    <button type="button" className="outline" onClick={density}>
                      {compact ? (en ? 'Regular' : '舒适') : en ? 'Compact' : '紧凑'}
                    </button>
                    <button type="button" className="outline" onClick={theme}>
                      {en ? 'Change theme' : '切换主题'}
                    </button>
                    <button type="button" className="outline" onClick={language}>
                      {en ? '中文' : 'English'}
                    </button>
                  </div>
                )}
                <p className="muted">
                  {en ? 'Reduced motion follows your system preference.' : '动态效果遵循系统的减少动态设置。'}
                </p>
              </div>
            </div>
          )}
          {section === 'shortcuts' && (
            <div className="settings-section">
              <h2>{en ? 'Shortcuts' : '快捷键'}</h2>
              <div className="settings-card shortcut-list">
                <div>
                  <kbd>⌘ / Ctrl</kbd>
                  <span>+</span>
                  <kbd>K</kbd>
                  <b>{en ? 'Open command panel' : '打开命令面板'}</b>
                </div>
                <div>
                  <kbd>Esc</kbd>
                  <b>{en ? 'Close the current drawer' : '关闭当前抽屉'}</b>
                </div>
                <div>
                  <kbd>⌘ / Ctrl</kbd>
                  <span>+</span>
                  <kbd>Enter</kbd>
                  <b>{en ? 'Send when the composer is focused' : '编辑框聚焦时发送'}</b>
                </div>
              </div>
            </div>
          )}
          {section === 'about' && (
            <div className="settings-section">
              <h2>{en ? 'About & updates' : '关于与更新'}</h2>
              <div className="settings-card about-card">
                <Icon name="info" size={26} />
                <div>
                  <h3>OmniOperatorCode</h3>
                  <p>{en ? 'Local Super Agent workbench' : '本机 Super Agent 工作台'}</p>
                  <small>
                    {en ? 'The host controls versions and updates.' : '版本和更新由本机宿主管理。'}
                  </small>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

// Keep the current conversation and its draft mounted while settings are open.
export function SettingsOverlay({ close, ...props }: SettingsProps & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdrop = useDismissBackdrop(close);
  useLayoutEffect(() => {
    const previous = document.activeElement;
    const element = dialog.current;
    element?.showModal();
    element?.querySelector<HTMLButtonElement>('.settings-nav button.selected')?.focus();
    return () => {
      if (element?.open) element.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      {...backdrop}
      className="settings-dialog"
      aria-label={props.en ? 'Settings' : '设置'}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        close();
      }}
    >
      <div className="settings-dialog-frame">
        <header className="settings-dialog-bar">
          <div>
            <h2>{props.en ? 'Settings' : '设置'}</h2>
          </div>
          <button type="button" aria-label={props.en ? 'Close settings' : '关闭设置'} onClick={close}>
            <Icon name="close" />
          </button>
        </header>
        <SettingsPage {...props} />
      </div>
    </dialog>
  );
}

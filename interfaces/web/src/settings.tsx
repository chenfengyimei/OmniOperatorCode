import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type { Project } from './channel.js';
import { Icon, type IconName, Modal } from './ui.js';

type Avatar = 'initials' | 'blue' | 'violet' | 'green' | 'orange';
type CredentialState = 'missing' | 'saved' | 'active' | 'locked' | 'environment' | 'unverified';
type StorageMode = 'system' | 'temporary';
type ProviderKind = 'local' | 'opencode' | 'openai-compatible' | 'openai-responses' | 'anthropic';
type Role = 'main' | 'developer' | 'reviewer';

type Profile = {
  nickname: string;
  avatar: Avatar;
};

type Connection = {
  id: string;
  name: string;
  provider: ProviderKind;
  protocol: string;
  endpoint: string;
  model: string;
  credential: CredentialState;
  storage: StorageMode;
  revision: number;
  updated: number;
};

type RoleOverride = {
  connectionId: string;
  model: string;
};

type Policy = {
  globalConnectionId: string;
  globalModel: string;
  projectConnectionId: string;
  projectModel: string;
  budget: number;
  strategy: 'balanced' | 'quality' | 'economy';
  roles: Record<Role, RoleOverride>;
};

type Store = {
  connections: Connection[];
  policy: Policy;
};

const profileStorageKey = 'omnioperator.profile.v1';
const profileChangedEvent = 'omnioperator-profile-changed';
const connectionsStorageKey = 'omnioperator.settings.connections.v1';
const globalPolicyStorageKey = 'omnioperator.settings.global.v1';
const projectPolicyStorageKey = (project: Project) => `omnioperator.settings.project.v1.${project.id}`;
// Kept as a read-only migration source for the first settings preview. New
// writes are split into global connections/defaults and project overrides.
const legacySettingsStorageKey = (project: Project) => `omnioperator.settings.v1.${project.id}`;

const defaultProfile: Profile = { nickname: '本机用户', avatar: 'initials' };

const defaults = (_project: Project): Store => {
  const connection: Connection = {
    id: 'local-default',
    name: '本机模型',
    provider: 'local',
    protocol: 'Chat Completions',
    endpoint: 'http://127.0.0.1:11434/v1',
    model: 'local-model',
    credential: 'unverified',
    storage: 'temporary',
    revision: 1,
    updated: Date.now(),
  };
  const go: Connection = {
    id: 'opencode-go',
    name: 'OpenCode Go',
    provider: 'opencode',
    protocol: 'Chat Completions',
    endpoint: 'https://opencode.ai/inference/go/openai/v1',
    model: 'deepseek-v4.1-flash',
    credential: 'missing',
    storage: 'system',
    revision: 1,
    updated: Date.now(),
  };
  return {
    connections: [connection, go],
    policy: {
      globalConnectionId: connection.id,
      globalModel: connection.model,
      projectConnectionId: '',
      projectModel: '',
      budget: 0,
      strategy: 'balanced',
      roles: {
        main: { connectionId: '', model: '' },
        developer: { connectionId: '', model: '' },
        reviewer: { connectionId: '', model: '' },
      },
    },
  };
};

function readProfile(): Profile {
  try {
    const raw = localStorage.getItem(profileStorageKey);
    if (!raw) return defaultProfile;
    const value = JSON.parse(raw) as Partial<Profile>;
    return {
      nickname:
        typeof value.nickname === 'string' && value.nickname.trim()
          ? value.nickname.trim().slice(0, 32)
          : defaultProfile.nickname,
      avatar: ['initials', 'blue', 'violet', 'green', 'orange'].includes(value.avatar ?? '')
        ? (value.avatar as Avatar)
        : defaultProfile.avatar,
    };
  } catch {
    return defaultProfile;
  }
}

function validConnections(value: unknown, fallback: Connection[]) {
  if (!Array.isArray(value)) return fallback;
  const rows = value.filter(
    (row): row is Connection =>
      !!row &&
      typeof row.id === 'string' &&
      typeof row.name === 'string' &&
      typeof row.endpoint === 'string' &&
      typeof row.model === 'string',
  );
  return rows.length ? rows : fallback;
}

function readStore(project: Project): Store {
  const fallback = defaults(project);
  try {
    const legacyRaw = localStorage.getItem(legacySettingsStorageKey(project));
    const legacy = legacyRaw ? (JSON.parse(legacyRaw) as Partial<Store>) : undefined;
    const connectionsRaw = localStorage.getItem(connectionsStorageKey);
    const globalRaw = localStorage.getItem(globalPolicyStorageKey);
    const projectRaw = localStorage.getItem(projectPolicyStorageKey(project));
    const connectionsValue = connectionsRaw ? JSON.parse(connectionsRaw) : legacy?.connections;
    const globalValue = globalRaw
      ? (JSON.parse(globalRaw) as Partial<Policy>)
      : legacy?.policy
        ? {
            globalConnectionId: legacy.policy.globalConnectionId,
            globalModel: legacy.policy.globalModel,
          }
        : undefined;
    const projectValue = projectRaw
      ? (JSON.parse(projectRaw) as Partial<Policy>)
      : legacy?.policy
        ? legacy.policy
        : undefined;
    return {
      connections: validConnections(connectionsValue, fallback.connections),
      policy: {
        ...fallback.policy,
        ...(globalValue ?? {}),
        ...(projectValue ?? {}),
        roles: { ...fallback.policy.roles, ...(projectValue?.roles ?? {}) },
      },
    };
  } catch {
    return fallback;
  }
}

function writeStore(project: Project, store: Store) {
  localStorage.setItem(connectionsStorageKey, JSON.stringify(store.connections));
  localStorage.setItem(
    globalPolicyStorageKey,
    JSON.stringify({
      globalConnectionId: store.policy.globalConnectionId,
      globalModel: store.policy.globalModel,
    }),
  );
  localStorage.setItem(
    projectPolicyStorageKey(project),
    JSON.stringify({
      projectConnectionId: store.policy.projectConnectionId,
      projectModel: store.policy.projectModel,
      budget: store.policy.budget,
      strategy: store.policy.strategy,
      roles: store.policy.roles,
    }),
  );
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0] ?? '本';
  return (
    parts.length > 1 ? first.charAt(0) + (parts.at(-1) ?? '').charAt(0) : first.slice(0, 2)
  ).toUpperCase();
}

function providerLabel(provider: ProviderKind, en: boolean) {
  return (
    {
      local: en ? 'Local model' : '本机模型',
      opencode: 'OpenCode Go',
      'openai-compatible': en ? 'OpenAI compatible' : 'OpenAI 兼容',
      'openai-responses': 'OpenAI Responses',
      anthropic: 'Anthropic Messages',
    }[provider] ?? provider
  );
}

function credentialLabel(state: CredentialState, en: boolean) {
  return (
    {
      missing: en ? 'Not configured' : '未配置',
      saved: en ? 'Saved in system vault' : '已保存到系统安全存储',
      active: en ? 'In use' : '正在使用',
      locked: en ? 'System vault locked' : '系统安全存储已锁定',
      environment: en ? 'Environment override' : '环境变量覆盖',
      unverified: en ? 'Not checked by host' : '尚未由本机核查',
    }[state] ?? state
  );
}

function AvatarMark({ profile, size = 34 }: { profile: Profile; size?: number }) {
  return (
    <span
      className={`profile-avatar avatar-${profile.avatar}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {initials(profile.nickname)}
    </span>
  );
}

export type SettingsSection =
  | 'profile'
  | 'providers'
  | 'project'
  | 'usage'
  | 'appearance'
  | 'shortcuts'
  | 'about';

export function ProfileMenu({
  en,
  openSettings,
}: {
  en: boolean;
  openSettings: (section?: SettingsSection) => void;
}) {
  const [profile, setProfile] = useState<Profile>(() => readProfile());
  const [open, setOpen] = useState(false);
  const dock = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sync = () => setProfile(readProfile());
    window.addEventListener('storage', sync);
    window.addEventListener(profileChangedEvent, sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener(profileChangedEvent, sync);
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    const closeMenu = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !dock.current?.contains(event.target)) setOpen(false);
    };
    window.addEventListener('keydown', closeMenu);
    window.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('keydown', closeMenu);
      window.removeEventListener('pointerdown', outside);
    };
  }, [open]);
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
              setOpen(false);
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
              setOpen(false);
              openSettings('profile');
            }}
          >
            <Icon name="settings" />
            {en ? 'Settings' : '设置'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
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
              setOpen(false);
              openSettings('usage');
            }}
          >
            <Icon name="wallet" />
            {en ? 'Usage & costs' : '用量与费用'}
          </button>
          <div className="profile-menu-foot">{en ? 'No account required' : '无需登录 · 仅保存在本机'}</div>
        </div>
      )}
      <button
        type="button"
        className="profile-trigger"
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

type SettingsProps = {
  project: Project;
  en: boolean;
  dark: boolean;
  language: () => void;
  theme: () => void;
  initialSection?: SettingsSection;
};

const sections: [SettingsSection, IconName, string, string][] = [
  ['profile', 'person', '个人信息', 'Personal information'],
  ['providers', 'key', '模型与供应商', 'Models & providers'],
  ['project', 'sliders', '当前项目', 'Current project'],
  ['usage', 'wallet', '用量与费用', 'Usage & costs'],
  ['appearance', 'palette', '外观与无障碍', 'Appearance & accessibility'],
  ['shortcuts', 'keyboard', '快捷键', 'Shortcuts'],
  ['about', 'info', '关于与更新', 'About & updates'],
];

type Section = SettingsSection;

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="settings-field">
      <legend>{label}</legend>
      {children}
      {hint && <small>{hint}</small>}
    </fieldset>
  );
}

function ProfileSettings({
  en,
  profile,
  setProfile,
}: {
  en: boolean;
  profile: Profile;
  setProfile: (profile: Profile) => void;
}) {
  return (
    <div className="settings-section">
      <div className="settings-hero">
        <AvatarMark profile={profile} size={72} />
        <div>
          <h2>{en ? 'Personal information' : '个人信息'}</h2>
          <p>{en ? 'A small local profile shown in this workbench.' : '显示在本机工作台中的简单资料。'}</p>
        </div>
      </div>
      <div className="settings-card settings-fields">
        <Field
          label={en ? 'Nickname' : '昵称'}
          hint={en ? 'Stored only on this computer.' : '只保存在本机。'}
        >
          <input
            autoComplete="off"
            value={profile.nickname}
            maxLength={32}
            onChange={(event) => setProfile({ ...profile, nickname: event.target.value.slice(0, 32) })}
          />
        </Field>
        <div className="settings-field">
          <span>{en ? 'Avatar' : '头像'}</span>
          <div className="avatar-choices">
            {(['initials', 'blue', 'violet', 'green', 'orange'] as Avatar[]).map((avatar) => (
              <button
                type="button"
                key={avatar}
                className={profile.avatar === avatar ? 'selected' : ''}
                aria-pressed={profile.avatar === avatar}
                onClick={() => setProfile({ ...profile, avatar })}
              >
                <AvatarMark profile={{ ...profile, avatar }} size={38} />
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function ProviderSettings({
  en,
  store,
  setStore,
}: {
  en: boolean;
  store: Store;
  setStore: (store: Store) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Connection>();
  const empty: Connection = {
    id: '',
    name: '',
    provider: 'openai-compatible',
    protocol: 'Chat Completions',
    endpoint: 'https://api.openai.com/v1',
    model: '',
    credential: 'missing',
    storage: 'system',
    revision: 1,
    updated: Date.now(),
  };
  const [draft, setDraft] = useState<Connection>(empty);
  const save = () => {
    const name = draft.name.trim();
    const endpoint = draft.endpoint.trim();
    const model = draft.model.trim();
    if (!name || !endpoint || !model) return;
    const next = {
      ...draft,
      id: draft.id || crypto.randomUUID(),
      name,
      endpoint,
      model,
      updated: Date.now(),
    };
    const exists = store.connections.some((row) => row.id === next.id);
    setStore({
      ...store,
      connections: exists
        ? store.connections.map((row) =>
            row.id === next.id ? { ...row, ...next, revision: row.revision + 1 } : row,
          )
        : [...store.connections, next],
    });
    setAdding(false);
    setEditing(undefined);
  };
  return (
    <div className="settings-section">
      <header className="settings-section-head">
        <div>
          <h2>{en ? 'Models & providers' : '模型与供应商'}</h2>
          <p>
            {en
              ? 'Connections are named and selected by project. Secrets stay in the local system vault.'
              : '连接可以命名并按项目选择。密钥由本机安全存储管理。'}
          </p>
        </div>
        <button
          type="button"
          className="primary"
          onClick={() => {
            setDraft(empty);
            setAdding(true);
          }}
        >
          <Icon name="add" />
          {en ? 'Add provider' : '添加供应商'}
        </button>
      </header>
      <div className="settings-notice">
        <Icon name="shield" />
        {en
          ? 'This page stores non-secret connection preferences locally. The host remains authoritative and must confirm a provider before a new run uses it.'
          : '本页只保存不含密钥的连接偏好。宿主仍是唯一权威，新运行使用前必须由本机核查供应商。'}
      </div>
      <div className="provider-grid">
        {store.connections.map((connection) => (
          <article className="settings-card provider-card" key={connection.id}>
            <header>
              <span className="provider-icon">
                <Icon name={connection.provider === 'local' ? 'server' : 'key'} />
              </span>
              <div>
                <h3>{connection.name}</h3>
                <small>{providerLabel(connection.provider, en)}</small>
              </div>
              <span className="spacer" />
              <button
                type="button"
                aria-label={en ? 'Edit connection' : '编辑连接'}
                onClick={() => {
                  setDraft(connection);
                  setEditing(connection);
                }}
              >
                <Icon name="more" />
              </button>
            </header>
            <div className="provider-model">
              <b>{connection.model}</b>
              <small>{connection.protocol}</small>
            </div>
            <div className="provider-meta">
              <span className={`credential-dot credential-${connection.credential}`} />
              {credentialLabel(connection.credential, en)}
              <span className="spacer" />
              <span>
                {connection.storage === 'system'
                  ? en
                    ? 'System vault'
                    : '系统安全存储'
                  : en
                    ? 'Temporary'
                    : '临时'}
              </span>
            </div>
            {connection.provider !== 'local' && connection.credential === 'missing' && (
              <p className="settings-notice">
                {en
                  ? 'Use the local secure window to add a key. This page never stores the key.'
                  : '请使用本机安全窗口录入密钥，本页面不会保存密钥。'}
              </p>
            )}
          </article>
        ))}
      </div>
      {(adding || editing) && (
        <Modal
          title={editing ? (en ? 'Edit connection' : '编辑连接') : en ? 'Add provider' : '添加供应商'}
          close={() => {
            setAdding(false);
            setEditing(undefined);
          }}
        >
          <div className="settings-fields">
            <Field label={en ? 'Connection name' : '连接名称'}>
              <input
                autoComplete="off"
                value={draft.name}
                maxLength={48}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </Field>
            <Field label={en ? 'Provider' : '供应商'}>
              <select
                autoComplete="off"
                value={draft.provider}
                onChange={(event) => {
                  const provider = event.target.value as ProviderKind;
                  const protocol =
                    provider === 'anthropic'
                      ? 'Anthropic Messages'
                      : provider === 'openai-responses'
                        ? 'OpenAI Responses'
                        : 'Chat Completions';
                  setDraft({ ...draft, provider, protocol });
                }}
              >
                <option value="openai-compatible">{en ? 'OpenAI compatible' : 'OpenAI 兼容'}</option>
                <option value="openai-responses">OpenAI Responses</option>
                <option value="anthropic">Anthropic Messages</option>
                <option value="opencode">OpenCode Go</option>
                <option value="local">{en ? 'Local model' : '本机模型'}</option>
              </select>
            </Field>
            <Field
              label={en ? 'Endpoint' : '服务地址'}
              hint={en ? 'The host validates the endpoint before use.' : '使用前由本机服务校验地址。'}
            >
              <input
                autoComplete="off"
                value={draft.endpoint}
                onChange={(event) => setDraft({ ...draft, endpoint: event.target.value })}
              />
            </Field>
            <Field label={en ? 'Model identifier' : '模型标识'}>
              <input
                autoComplete="off"
                value={draft.model}
                onChange={(event) => setDraft({ ...draft, model: event.target.value })}
              />
            </Field>
            <Field label={en ? 'Credential storage' : '凭证保存方式'}>
              <select
                autoComplete="off"
                value={draft.storage}
                onChange={(event) => setDraft({ ...draft, storage: event.target.value as StorageMode })}
              >
                <option value="system">{en ? 'System secure storage' : '系统安全存储'}</option>
                <option value="temporary">{en ? 'Current run only' : '仅当前运行'}</option>
              </select>
            </Field>
          </div>
          <div className="settings-dialog-note">
            <Icon name="shield" />
            {en
              ? 'Saving the connection stores only its metadata here. Use the host secure window for the secret.'
              : '这里仅保存连接元数据。密钥请通过本机安全窗口录入。'}
          </div>
          <footer>
            <button
              type="button"
              onClick={() => {
                setAdding(false);
                setEditing(undefined);
              }}
            >
              {en ? 'Cancel' : '取消'}
            </button>
            <button
              type="button"
              className="primary"
              onClick={save}
              disabled={!draft.name.trim() || !draft.endpoint.trim() || !draft.model.trim()}
            >
              {en ? 'Save connection' : '保存连接'}
            </button>
          </footer>
        </Modal>
      )}
    </div>
  );
}

function ProjectSettings({
  en,
  store,
  setStore,
  project,
}: {
  en: boolean;
  store: Store;
  setStore: (s: Store) => void;
  project: Project;
}) {
  const policy = store.policy;
  const effectiveConnection = policy.projectConnectionId || policy.globalConnectionId;
  const effectiveModel = policy.projectModel || policy.globalModel;
  const effective = store.connections.find((row) => row.id === effectiveConnection);
  const hostReady =
    effective?.credential === 'active' ||
    effective?.credential === 'saved' ||
    effective?.credential === 'environment';
  const options = store.connections.filter((row) => row.credential !== 'locked');
  const change = (next: Partial<Policy>) => setStore({ ...store, policy: { ...policy, ...next } });
  const setRole = (role: Role, value: Partial<RoleOverride>) =>
    setStore({
      ...store,
      policy: { ...policy, roles: { ...policy.roles, [role]: { ...policy.roles[role], ...value } } },
    });
  const roleLabel: Record<Role, [string, string]> = {
    main: ['Main', 'Main'],
    developer: ['开发 Worker', 'Developer Worker'],
    reviewer: ['审查 Worker', 'Review Worker'],
  };
  return (
    <div className="settings-section">
      <div className="settings-section-head">
        <div>
          <h2>{en ? 'Current project' : '当前项目'}</h2>
          <p>
            {project.name} · {en ? 'Inherited settings can be overridden here.' : '可在此覆盖全局配置。'}
          </p>
        </div>
        <span className="settings-project-chip">
          <Icon name="folder" size={15} />
          {project.name}
        </span>
      </div>
      <div className="settings-card effective-card">
        <div>
          <small>{en ? 'Effective model' : '当前生效模型'}</small>
          <h3>{effectiveModel || '—'}</h3>
          <p>
            {effective?.name ?? (en ? 'Follow global' : '跟随全局')} ·{' '}
            {policy.projectModel
              ? en
                ? 'Project override'
                : '项目覆盖'
              : en
                ? 'Global default'
                : '全局默认'}
          </p>
        </div>
        <span className="status" data-state={hostReady ? 'active' : 'pending'}>
          {hostReady ? (en ? 'Host confirmed' : '宿主已确认') : en ? 'Needs host confirmation' : '待本机确认'}
        </span>
      </div>
      <div className="settings-card settings-fields">
        <h3>{en ? 'Global default' : '全局默认'}</h3>
        <Field label={en ? 'Connection' : '连接'}>
          <select
            autoComplete="off"
            value={policy.globalConnectionId}
            onChange={(event) => {
              const connection = store.connections.find((row) => row.id === event.target.value);
              change({
                globalConnectionId: event.target.value,
                globalModel: connection?.model ?? policy.globalModel,
              });
            }}
          >
            {options.map((row) => (
              <option value={row.id} key={row.id}>
                {row.name} · {row.model}
              </option>
            ))}
          </select>
        </Field>
        <Field label={en ? 'Model' : '模型'}>
          <input
            autoComplete="off"
            value={policy.globalModel}
            onChange={(event) => change({ globalModel: event.target.value })}
          />
        </Field>
        <h3>{en ? 'Project override' : '项目覆盖'}</h3>
        <Field
          label={en ? 'Project connection' : '项目连接'}
          hint={en ? 'Clear this field to follow the global default.' : '清空后跟随全局默认。'}
        >
          <select
            autoComplete="off"
            value={policy.projectConnectionId}
            onChange={(event) => change({ projectConnectionId: event.target.value })}
          >
            <option value="">{en ? 'Follow global' : '跟随全局'}</option>
            {options.map((row) => (
              <option value={row.id} key={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={en ? 'Project model' : '项目模型'}>
          <input
            autoComplete="off"
            value={policy.projectModel}
            placeholder={policy.globalModel}
            onChange={(event) => change({ projectModel: event.target.value })}
          />
        </Field>
        <Field
          label={en ? 'Budget per project' : '项目预算'}
          hint={en ? '0 keeps the host budget.' : '0 表示沿用宿主预算。'}
        >
          <input
            autoComplete="off"
            type="number"
            min={0}
            value={policy.budget}
            onChange={(event) => change({ budget: Math.max(0, Number(event.target.value) || 0) })}
          />
        </Field>
        <Field label={en ? 'Execution strategy' : '执行策略'}>
          <select
            autoComplete="off"
            value={policy.strategy}
            onChange={(event) => change({ strategy: event.target.value as Policy['strategy'] })}
          >
            <option value="balanced">{en ? 'Balanced' : '均衡'}</option>
            <option value="quality">{en ? 'Quality first' : '质量优先'}</option>
            <option value="economy">{en ? 'Economy' : '节省用量'}</option>
          </select>
        </Field>
      </div>
      <div className="settings-card settings-fields">
        <h3>{en ? 'Role overrides' : '角色覆盖'}</h3>
        <p className="muted">
          {en ? 'Leave a role empty to follow the project model.' : '角色留空时跟随项目模型。'}
        </p>
        {(Object.keys(roleLabel) as Role[]).map((role) => (
          <div className="role-row" key={role}>
            <b>{roleLabel[role][en ? 1 : 0]}</b>
            <select
              autoComplete="off"
              value={policy.roles[role].connectionId}
              onChange={(event) => setRole(role, { connectionId: event.target.value })}
            >
              <option value="">{en ? 'Follow project' : '跟随项目'}</option>
              {options.map((row) => (
                <option value={row.id} key={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
            <input
              autoComplete="off"
              value={policy.roles[role].model}
              placeholder={effectiveModel}
              onChange={(event) => setRole(role, { model: event.target.value })}
            />
          </div>
        ))}
      </div>
      <div className="settings-notice">
        <Icon name="info" />
        {en
          ? 'Changing the global default affects only projects that still follow it. Runs already in progress keep their original binding. Saving here does not bypass host approval.'
          : '修改全局默认只影响仍跟随全局的项目。已经运行或等待审批的任务保持原绑定。保存设置不会绕过宿主审批。'}
      </div>
    </div>
  );
}

function UsageSettings({ en }: { en: boolean }) {
  return (
    <div className="settings-section">
      <h2>{en ? 'Usage & costs' : '用量与费用'}</h2>
      <p>
        {en
          ? 'Usage is read from the project ledger. Historical usage is never reset by a model change.'
          : '用量来自项目账本。更换模型不会清空历史用量。'}
      </p>
      <div className="settings-metrics">
        {[
          [en ? 'Requests' : '请求次数', '—'],
          [en ? 'Tokens' : 'Token 用量', '—'],
          [en ? 'Reserved' : '待核销', '—'],
          [en ? 'Unknown outcomes' : '结果未知', '—'],
        ].map(([label, value]) => (
          <div className="settings-card metric" key={label}>
            <small>{label}</small>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <div className="settings-card">
        <h3>{en ? 'Ledger status' : '账本状态'}</h3>
        <p className="muted">
          {en
            ? 'Open the workbench health page for the host ledger and reservation details.'
            : '请在工作台的核查与环境页面查看宿主账本和预留明细。'}
        </p>
      </div>
    </div>
  );
}

export function SettingsPage({
  project,
  en,
  dark,
  language,
  theme,
  initialSection = 'profile',
}: SettingsProps) {
  const [section, setSection] = useState<Section>(initialSection);
  const [profile, setProfileState] = useState<Profile>(() => readProfile());
  const [store, setStore] = useState<Store>(() => readStore(project));
  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);
  useEffect(() => {
    writeStore(project, store);
  }, [project, store]);
  const setProfile = (next: Profile) => {
    const normalized = { ...next, nickname: next.nickname.trimStart().slice(0, 32) };
    setProfileState(normalized);
    localStorage.setItem(profileStorageKey, JSON.stringify(normalized));
    window.dispatchEvent(new Event(profileChangedEvent));
  };
  const active = useMemo(() => sections.find((row) => row[0] === section), [section]);
  return (
    <div className="settings-layout">
      <aside className="settings-nav" aria-label={en ? 'Settings sections' : '设置分组'}>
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
        <div className="settings-scroll">
          {section === 'profile' && <ProfileSettings en={en} profile={profile} setProfile={setProfile} />}
          {section === 'providers' && <ProviderSettings en={en} store={store} setStore={setStore} />}
          {section === 'project' && (
            <ProjectSettings en={en} store={store} setStore={setStore} project={project} />
          )}
          {section === 'usage' && <UsageSettings en={en} />}
          {section === 'appearance' && (
            <div className="settings-section">
              <h2>{en ? 'Appearance & accessibility' : '外观与无障碍'}</h2>
              <p>
                {en
                  ? 'Choose a theme and keep important status labels visible with text and color.'
                  : '选择主题，状态同时使用文字和颜色表达。'}
              </p>
              <div className="settings-card settings-fields">
                <button type="button" className="outline" onClick={theme}>
                  <Icon name={dark ? 'sun' : 'moon'} />
                  {en
                    ? dark
                      ? 'Use light theme'
                      : 'Use dark theme'
                    : dark
                      ? '切换浅色主题'
                      : '切换深色主题'}
                </button>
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

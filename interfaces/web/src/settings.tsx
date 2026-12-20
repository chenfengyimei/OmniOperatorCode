import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { key, type Project, type Snapshot } from './channel.js';
import { type ModelOption, type Models, type ProviderId, providerName } from './model-config.js';
import { describe, Icon, type IconName } from './ui.js';

type Avatar = 'initials' | 'blue' | 'violet' | 'green' | 'orange';
type Role = 'main' | 'developer' | 'reviewer';

type Profile = {
  nickname: string;
  avatar: Avatar;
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

const profileStorageKey = 'omnioperator.profile.v1';
const profileChangedEvent = 'omnioperator-profile-changed';
const globalPolicyStorageKey = 'omnioperator.settings.global.v1';
const projectPolicyStorageKey = (project: Project) => `omnioperator.settings.project.v1.${project.id}`;
// Kept as a read-only migration source for the first settings preview. New
// writes are split into global connections/defaults and project overrides.
const legacySettingsStorageKey = (project: Project) => `omnioperator.settings.v1.${project.id}`;

const defaultProfile: Profile = { nickname: '本机用户', avatar: 'initials' };

const defaultPolicy: Policy = {
  globalConnectionId: '',
  globalModel: '',
  projectConnectionId: '',
  projectModel: '',
  budget: 0,
  strategy: 'balanced',
  roles: {
    main: { connectionId: '', model: '' },
    developer: { connectionId: '', model: '' },
    reviewer: { connectionId: '', model: '' },
  },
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

function readPolicy(project: Project): Policy {
  try {
    const legacy = JSON.parse(localStorage.getItem(legacySettingsStorageKey(project)) ?? '{}')?.policy;
    const global = JSON.parse(localStorage.getItem(globalPolicyStorageKey) ?? '{}');
    const local = JSON.parse(localStorage.getItem(projectPolicyStorageKey(project)) ?? 'null') ?? legacy;
    return { ...defaultPolicy, ...local, ...global, roles: { ...defaultPolicy.roles, ...local?.roles } };
  } catch {
    return defaultPolicy;
  }
}
function writePolicy(project: Project, policy: Policy) {
  localStorage.setItem(
    globalPolicyStorageKey,
    JSON.stringify({
      globalConnectionId: policy.globalConnectionId,
      globalModel: policy.globalModel,
    }),
  );
  localStorage.setItem(
    projectPolicyStorageKey(project),
    JSON.stringify({
      projectConnectionId: policy.projectConnectionId,
      projectModel: policy.projectModel,
      budget: policy.budget,
      strategy: policy.strategy,
      roles: policy.roles,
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
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback((restore = false) => {
    setOpen(false);
    if (restore) trigger.current?.focus({ preventScroll: true });
  }, []);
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
              close();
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
              close();
              openSettings('appearance');
            }}
          >
            <Icon name="settings" />
            {en ? 'Settings' : '设置'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              close();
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
              close();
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

type SettingsProps = {
  project: Project;
  en: boolean;
  dark: boolean;
  models: Models;
  usage: Snapshot['usage'] | undefined;
  snapshotModel: Snapshot['model'];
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

const popular = new Set<ProviderId>([
  'go',
  'deepseek',
  'openai',
  'anthropic',
  'google',
  'qwen',
  'qwen-token-plan-individual-cn',
  'alibaba-coding-plan-cn',
  'zhipu-coding-plan',
  'kimi-coding',
  'local',
]);
const categories = [
  ['all', '全部供应商', 'All providers'],
  ['popular', '热门', 'Popular'],
  ['connected', '已连接', 'Connected'],
  ['discoverable', '可获取上游模型', 'Model discovery'],
  ['plan', '订阅套餐', 'Plans'],
  ['official', '官方平台', 'Official APIs'],
  ['china', '国内平台', 'Chinese providers'],
  ['aggregator', '聚合平台', 'Aggregators'],
  ['cloud', '云服务', 'Cloud services'],
  ['local', '本机', 'Local'],
] as const;
const compact = (text: string) => text.toLowerCase().replace(/[\s_.·-]+/g, '');
function providerAliases(id: ProviderId) {
  if (id.startsWith('qwen') || id.startsWith('alibaba')) return '阿里云 百炼 alibaba 通义千问 dashscope';
  if (id.startsWith('minimax')) return '海螺 coding plan';
  if (id.startsWith('volcengine')) return '豆包 doubao 火山方舟';
  if (id.startsWith('zhipu') || id.startsWith('zai')) return 'z.ai glm 智谱清言 bigmodel';
  if (id.startsWith('moonshotai') || id.startsWith('kimi-')) return 'kimi 月之暗面 moonshot';
  if (id.startsWith('xiaomi')) return '小米 mimo';
  if (id === 'local') return 'ollama lm studio vllm llama.cpp';
  if (id === 'anthropic') return 'claude';
  if (id === 'deepseek') return '深度求索';
  if (id === 'xai') return 'grok';
  if (id === 'openai') return 'chatgpt';
  return '';
}
function ProviderDirectory({
  models,
  provider,
  en,
  select,
}: {
  models: Models;
  provider: ProviderId;
  en: boolean;
  select: (provider: ProviderId, model?: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [category, filter] = useState('all');
  const { providers } = models.catalogue;
  const connected = new Set(models.data?.items.filter((row) => row.ready).map((row) => row.provider));
  const matchingIds = new Map<ProviderId, string>();
  const query = search.trim().toLowerCase().split(/\s+/).map(compact).filter(Boolean);
  const groups = query.length
    ? ([
        ['provider', '供应商', 'Providers'],
        ['model', '模型与连接', 'Models & connections'],
      ] as const)
    : categories
        .slice(1)
        .filter(([id]) =>
          category === 'all' ? id !== 'connected' && id !== 'discoverable' : id === category,
        );
  const sections = groups.map(([id, zh, english]) => ({
    id,
    label: en ? english : zh,
    items: [] as typeof providers,
  }));
  for (const item of providers) {
    const plan = item.id.includes('plan') || item.id.startsWith('kimi-coding') || item.id === 'go';
    if (
      category !== 'all' &&
      category !== item.category &&
      !(category === 'popular' && popular.has(item.id)) &&
      !(category === 'connected' && connected.has(item.id)) &&
      !(category === 'discoverable' && item.discoverable) &&
      !(category === 'plan' && plan)
    )
      continue;
    let section =
      category === 'all' ? (popular.has(item.id) ? 'popular' : plan ? 'plan' : item.category) : category;
    if (query.length) {
      // Enter must prefer the named provider over gateways that also offer its models.
      const names = [item.name, item.nameZh, item.id, providerAliases(item.id)].map(compact);
      const remaining = query.filter((part) => !names.some((name) => name.includes(part)));
      section = remaining.length ? 'model' : 'provider';
      if (remaining.length) {
        const configured = models.data?.items.filter((row) => row.provider === item.id) ?? [];
        const ids = [...item.models, ...configured.flatMap((row) => [row.model, ...(row.models ?? [])])];
        const matches = (value: string) => remaining.every((part) => compact(value).includes(part));
        const hit = ids.find((id) => compact(id) === remaining.join('')) ?? ids.find(matches);
        if (hit) matchingIds.set(item.id, hit);
        else if (!configured.some((row) => matches(row.name))) continue;
      }
    }
    sections.find((group) => group.id === section)?.items.push(item);
  }
  const results = sections.flatMap((section) => section.items);
  return (
    <div className="provider-chooser">
      <div className="provider-search">
        <Icon name="search" size={15} />
        <input
          autoComplete="off"
          type="search"
          aria-label={en ? 'Search providers' : '搜索供应商'}
          value={search}
          placeholder={en ? 'Provider or model' : '搜索供应商或模型'}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (results[0]) select(results[0].id, matchingIds.get(results[0].id));
            }
          }}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      <div className="provider-filter">
        <select
          autoComplete="off"
          aria-label={en ? 'Provider group' : '供应商分组'}
          value={category}
          onChange={(event) => filter(event.target.value)}
        >
          {categories.map(([id, zh, english]) => (
            <option key={id} value={id}>
              {en ? english : zh}
            </option>
          ))}
        </select>
        <small aria-live="polite">
          {results.length} / {providers.length}
        </small>
      </div>
      <div className="provider-chooser-list" key={category + query.join(' ')}>
        {sections
          .filter((group) => group.items.length)
          .map((group) => (
            <div key={group.id} className="provider-chooser-group">
              {(category === 'all' || !!query.length) && <small>{group.label}</small>}
              {group.items.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  data-provider={item.id}
                  className={provider === item.id ? 'selected' : ''}
                  aria-pressed={provider === item.id}
                  title={item.name + ' · ' + item.id}
                  onClick={() => select(item.id, matchingIds.get(item.id))}
                >
                  <span className="provider-mark" data-group={item.category} aria-hidden="true">
                    {item.local ? (
                      <Icon name="server" size={14} />
                    ) : (
                      initials(item.name.split(' · ')[0] ?? item.name)
                    )}
                  </span>
                  <span>
                    {en ? item.name : item.nameZh}
                    {matchingIds.has(item.id) && <small>{matchingIds.get(item.id)}</small>}
                  </span>
                  {provider === item.id ? (
                    <Icon name="check" size={15} />
                  ) : connected.has(item.id) ? (
                    <span className="credential-dot credential-active" title={en ? 'Connected' : '已连接'} />
                  ) : null}
                </button>
              ))}
            </div>
          ))}
        {!results.length && (
          <p className="provider-empty">
            {en ? 'No matches. Try another group or keyword.' : '没有匹配项，请切换分组或关键词。'}
          </p>
        )}
      </div>
    </div>
  );
}

function discoveryError(code: string, en: boolean) {
  const messages: Record<string, [string, string]> = {
    DENIED: ['请求被拒绝，请检查已保存的密钥及其权限。', 'Check the saved key and its permissions.'],
    INVALID: ['未获取到可用模型，请手动填写模型 ID。', 'No usable models returned. Enter an ID manually.'],
    CONFLICT: [
      '连接已变化或密钥已失效，请刷新连接。',
      'The connection changed or needs a key. Refresh and retry.',
    ],
    BUDGET: ['上游列表过大，请手动填写模型 ID。', 'The upstream list is too large. Enter an ID manually.'],
    UNAVAILABLE: ['上游服务暂不可用，请稍后再试。', 'Provider unavailable. Try again later.'],
  };
  return messages[code]?.[en ? 1 : 0] ?? describe(code, en);
}
function ProviderSettings({
  en,
  models,
  snapshotModel,
}: Pick<SettingsProps, 'models' | 'en' | 'snapshotModel'>) {
  const { data, busy, pending, error } = models;
  const [editing, edit] = useState<string>();
  const [provider, choose] = useState<ProviderId>('go');
  const [saved, setSaved] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [name, rename] = useState('');
  const [custom, setModel] = useState<string>();
  const [port, setPort] = useState('11434');
  const [temporary, setTemporary] = useState(false);
  const [problem, warn] = useState('');
  const password = useRef<HTMLInputElement>(null);
  const fetchAfterSave = useRef('');
  const editRevision = useRef<number | undefined>(undefined);
  const { discover } = models;
  // Only the explicit save-and-fetch button schedules this read. Wait for
  // the host's confirmed revision, then consume the request once.
  useEffect(() => {
    if (!editing || !data || fetchAfterSave.current !== editing) return;
    fetchAfterSave.current = '';
    if (data.current === editing && data.revision === editRevision.current) void discover(editing);
  }, [editing, data, discover]);
  const first = data && !data.items.length && !data.ready;
  const form = !!data && (first || editing !== undefined);
  const { providers } = models.catalogue;
  const selectedProvider = providers.find((item) => item.id === provider);
  const model = custom ?? selectedProvider?.defaultModel ?? '';
  const found =
    editing && models.discovery[editing]?.revision === data?.revision ? models.discovery[editing] : undefined;
  const resultsPanel = useRef<HTMLElement>(null);
  const fetching = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (editing && found && !found.busy && fetching.current === editing)
      resultsPanel.current?.scrollIntoView({ block: 'nearest' });
    fetching.current = found?.busy ? editing : undefined;
  }, [editing, found]);
  const matches = found?.models?.filter((id) => id.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const additions = matches.filter((id) => !saved.includes(id));
  // The input is the default model, even when it is not in the chips yet.
  const modelList = [...new Set([model.trim(), ...saved].filter(Boolean))];
  const freeSlots = Math.max(0, 64 - modelList.length);
  const fits = new Set([...modelList, ...additions]).size <= 64;
  function valid(id: string) {
    return (
      /^[A-Za-z0-9_./:-]{1,128}$/.test(id) &&
      !id.startsWith('/') &&
      !id.includes('..') &&
      !id.includes(':/') &&
      (selectedProvider?.protocol !== 'gemini' || /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(id))
    );
  }
  function addModels(...items: string[]) {
    if (!items.every(valid)) return warn(en ? 'Check the model ID.' : '请检查模型 ID。');
    if (new Set([...modelList, ...items]).size > 64)
      return warn(en ? 'Keep up to 64 models.' : '每条连接最多保留 64 个模型。');
    const list = [...new Set([...saved, ...items])];
    warn('');
    setSaved(list);
    if (!model.trim()) setModel(list[0] ?? '');
  }
  function removeModel(item: string) {
    const rest = saved.filter((id) => id !== item);
    setSaved(rest);
    if (model === item) setModel(rest[0] ?? '');
    warn('');
  }
  const editingRow = editing ? data?.items.find((item) => item.id === editing) : undefined;
  const label = (provider: ProviderId) => {
    const title = providerName(provider, en, models.catalogue).replaceAll('/', ' ');
    let value = title;
    for (let i = 2; data?.items.some((item) => item.name === value); i++) value = title + ' ' + i;
    return value;
  };
  function start(target: ModelOption | ProviderId = 'go', revision = data?.revision) {
    const row = typeof target === 'string' ? undefined : target;
    const id = typeof target === 'string' ? target : target.provider;
    fetchAfterSave.current = '';
    editRevision.current = revision;
    models.reset();
    warn('');
    edit(row?.id ?? '');
    choose(id);
    setSaved(row ? [...new Set([row.model, ...(row.models ?? [])])] : []);
    setQuery('');
    rename(row?.name ?? '');
    setPort(String(row?.port ?? 11434));
    setModel(row?.model ?? providers.find((item) => item.id === id)?.defaultModel ?? '');
    setTemporary(row?.storage === 'temporary');
  }
  async function save(fetchList = false) {
    if (!data || busy || pending || !selectedProvider) return;
    if (editing !== undefined && editRevision.current !== data.revision)
      return warn(
        en ? 'This connection changed. Cancel and reopen the form.' : '配置已更新，请取消后重新打开。',
      );
    const credential = password.current?.value.trim() ?? '';
    const title = name.trim() || label(provider);
    if (!valid(model.trim()))
      return warn(en ? 'Check the model ID.' : '请检查模型 ID，不能包含空格、网址或本机路径。');
    if (modelList.length > 64) return warn(en ? 'Keep up to 64 models.' : '每条连接最多保留 64 个模型。');
    if (
      editingRow?.ready &&
      !credential &&
      !selectedProvider.local &&
      temporary !== (editingRow.storage === 'temporary')
    )
      return warn(en ? 'Re-enter the key to change storage.' : '更改保存方式时请重新填写密钥。');
    if (data.items.some((row) => row.id !== editing && row.name === title))
      return warn(en ? 'Choose a unique connection name.' : '请换一个未使用的连接名称。');
    if (provider !== 'local' && !credential && !editingRow?.ready)
      return warn(en ? 'Enter an API key for this connection.' : '新连接需要填写 API Key。');
    if (provider !== 'local' && credential && !/^[A-Za-z0-9_./+=:-]{8,512}$/.test(credential))
      return warn(en ? 'Check the API key format.' : '请检查 API Key，不能留空或包含空格。');
    if (
      provider === 'local' &&
      (!Number.isInteger(Number(port)) || Number(port) < 1024 || Number(port) > 65535)
    )
      return warn(
        en ? 'Enter a model ID and a port from 1024 to 65535.' : '请填写模型 ID，端口范围为 1024 到 65535。',
      );

    if (password.current) password.current.value = '';
    warn('');
    const success = await models.apply({
      action: 'modelConfigure',
      key: key(),
      revision: data.revision,
      name: title,
      models: modelList,
      provider,
      ...(editing ? { replace: editing } : {}),
      ...(provider !== 'local'
        ? {
            model: model.trim(),
            ...(credential ? { storage: temporary ? 'temporary' : 'system', credential } : {}),
          }
        : { model: model.trim(), port: Number(port) }),
    });
    if (!success) return;
    const row = success.items.find((item) => item.id === success.current);
    if (fetchList && row) {
      start(row, success.revision);
      fetchAfterSave.current = row.id;
    } else edit(undefined);
  }
  const messages: Record<string, [string, string]> = {
    READ: [
      '连接列表未同步，请先刷新。若刚升级，请保存草稿、核对进行中的任务和临时密钥，再重启本机网关和项目服务。',
      'Refresh connections. After an upgrade, save drafts and check active tasks and temporary keys before restarting the gateway and project service.',
    ],
    CONFLICT: [
      '项目设置已更新或仍有任务在运行、等待审批。请先核对当前状态。',
      'Check for changes to the project or pending runs and approvals.',
    ],
    CHANGED: [
      '项目默认模型已改变，请核对当前连接。',
      'The project default changed. Review the current connection.',
    ],
    UNAVAILABLE: [
      '系统安全存储不可用。解锁后重新填写密钥，或选择临时连接。',
      'Unlock system storage and re-enter the key, or choose a temporary connection.',
    ],
    BUDGET: [
      '每个项目最多保存 16 条连接，请编辑已有连接。',
      'Edit an existing connection. Each project supports up to 16.',
    ],
    DENIED: [
      '请检查连接名称和密钥格式，名称中不能包含密钥或路径。',
      'Check the key format. Avoid paths and secrets in the connection name.',
    ],
    INVALID: ['连接配置无效，请检查密钥、端口和模型 ID。', 'Check your key, port and model ID.'],
    INTERRUPTED: ['获取模型时连接中断，请稍后重试。', 'The model request was interrupted. Try again.'],
  };
  return (
    <div className="settings-section">
      <div className="settings-section-head">
        <div>
          <h2>{en ? 'Models & providers' : '模型与供应商'}</h2>
          <p>
            {en
              ? 'Save a project default, then switch models in any conversation.'
              : '先设置项目默认模型，也可以在对话框右下角为单个会话切换。'}
          </p>
        </div>
        {data && !form && (
          <button className="primary" type="button" disabled={busy || !!pending} onClick={() => start()}>
            <Icon name="add" />
            {en ? 'Add connection' : '添加连接'}
          </button>
        )}
      </div>
      {!models.enabled ? (
        <p>
          {en
            ? 'Open the full workbench from the updated local launcher to manage connections.'
            : '请从新版启动器打开完整工作台管理连接。'}
        </p>
      ) : busy ? (
        <p role="status">{en ? 'Checking the saved connection…' : '正在保存并核对连接…'}</p>
      ) : pending ? (
        <div role="status" className="settings-notice">
          {en ? 'Save not confirmed. Check the original request.' : '保存结果待核查，请勿重复提交。'}
          <button
            type="button"
            className="outline"
            onClick={async () => {
              if (await models.apply()) edit(undefined);
            }}
          >
            {en ? 'Check original request' : '核查原请求'}
          </button>
        </div>
      ) : !data && !error ? (
        <p role="status">{en ? 'Reading connections…' : '正在读取连接…'}</p>
      ) : null}
      {!pending && error && (
        <div className="settings-form-error" role="alert">
          {messages[error]?.[en ? 1 : 0] ?? describe(error, en)}{' '}
          {error === 'READ' && (
            <button type="button" onClick={models.reload}>
              {en ? 'Refresh' : '刷新'}
            </button>
          )}
        </div>
      )}
      {models.success && data?.current === models.success && data.ready && (
        <p className="model-confirmation" role="status">
          <Icon name="check" />
          {en
            ? 'Project default saved. Chats with a selected model keep their choice.'
            : '已设为项目默认模型。单独选过模型的会话保留原选择。'}
        </p>
      )}
      {form && (
        <form
          className={'settings-card connection-form' + (editing ? ' editing' : '')}
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {!editing && (
            <ProviderDirectory
              models={models}
              en={en}
              provider={provider}
              select={(id, match) => {
                if (busy || pending) return;
                if (id === provider) {
                  if (match) setModel(match);
                  return;
                }
                choose(id);
                warn('');
                rename('');
                setModel(match);
                setSaved([]);
                setQuery('');
                models.reset();
                setTemporary(false);
              }}
            />
          )}
          <div className="connection-details">
            <div className="connection-title">
              <h3>{providerName(provider, en, models.catalogue)}</h3>
              <small>
                {selectedProvider?.protocol === 'anthropic-messages'
                  ? 'Anthropic Messages'
                  : selectedProvider?.protocol === 'gemini'
                    ? 'Gemini API'
                    : 'Chat Completions'}
                {' · '}
                {selectedProvider?.discoverable
                  ? en
                    ? 'Model discovery'
                    : '可获取上游模型'
                  : en
                    ? 'Manual model IDs'
                    : '手动添加模型'}
              </small>
            </div>
            <Field label={en ? 'Model ID' : '模型 ID'}>
              <div className="model-id">
                <input
                  autoComplete="off"
                  aria-label={en ? 'Model ID' : '模型 ID'}
                  spellCheck={false}
                  value={model}
                  disabled={busy || !!pending}
                  required
                  maxLength={128}
                  placeholder={
                    provider === 'local'
                      ? 'qwen3:8b'
                      : selectedProvider?.defaultModel ||
                        (en ? 'Enter the upstream model ID' : '填写上游模型 ID')
                  }
                  onChange={(e) => setModel(e.target.value)}
                />
                <button
                  type="button"
                  className="outline"
                  disabled={!model.trim() || saved.includes(model.trim())}
                  onClick={() => addModels(model.trim())}
                >
                  <Icon name="add" size={14} />
                  {en ? 'Add' : '加入列表'}
                </button>
              </div>
              {!!selectedProvider?.models.length && (
                <section className="model-suggestions" aria-label={en ? 'Recommended models' : '推荐模型'}>
                  {selectedProvider.models.map((item) => (
                    <button
                      type="button"
                      key={item}
                      aria-pressed={model === item}
                      onClick={() => setModel(item)}
                      disabled={busy || !!pending}
                    >
                      {item}
                    </button>
                  ))}
                </section>
              )}
              <small>
                {en
                  ? 'Use an upstream model ID. Add more to switch in chat.'
                  : '可直接输入模型 ID。加入列表后，可在会话中切换。'}
              </small>
            </Field>
            {!!saved.length && (
              <div className="saved-models">
                <small>
                  {en ? 'Model list' : '模型列表'} · {saved.length} / 64
                </small>
                <div>
                  {saved.map((item) => (
                    <span key={item} className={model === item ? 'selected' : ''}>
                      <button type="button" onClick={() => setModel(item)}>
                        {item}
                      </button>
                      <button
                        type="button"
                        aria-label={(en ? 'Remove ' : '移除 ') + item}
                        onClick={() => removeModel(item)}
                      >
                        <Icon name="close" size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}
            {provider === 'local' ? (
              <Field label={en ? 'Local port' : '本机端口'} hint={'http://127.0.0.1:' + port + '/v1'}>
                <input
                  type="number"
                  autoComplete="off"
                  aria-label={en ? 'Local port' : '本机端口'}
                  disabled={busy || !!pending}
                  min={1024}
                  max={65535}
                  required
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                />
                <div className="model-suggestions">
                  {[
                    ['Ollama', '11434'],
                    ['LM Studio', '1234'],
                    ['vLLM', '8000'],
                  ].map(([title, n]) => (
                    <button key={title} type="button" onClick={() => setPort(n ?? '')}>
                      {title}
                    </button>
                  ))}
                </div>
              </Field>
            ) : (
              <>
                <Field
                  label="API Key"
                  hint={
                    editingRow?.ready
                      ? en
                        ? 'Leave blank to reuse the existing key.'
                        : '留空即可保留现有密钥。'
                      : en
                        ? 'The key goes to your local host.'
                        : '密钥交给本机宿主保管，浏览器不保存。'
                  }
                >
                  <input
                    type="password"
                    key={provider}
                    ref={password}
                    aria-label="API Key"
                    disabled={busy || !!pending}
                    required={!editingRow?.ready}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={
                      editingRow?.ready
                        ? en
                          ? 'Keep saved key'
                          : '留空以保留现有密钥'
                        : en
                          ? 'Paste the provider API key'
                          : '粘贴供应商 API Key'
                    }
                  />
                </Field>
                <Field label={en ? 'Key storage' : '密钥保存方式'}>
                  <select
                    autoComplete="off"
                    aria-label={en ? 'Key storage' : '密钥保存方式'}
                    disabled={busy || !!pending}
                    value={temporary ? 'temporary' : 'system'}
                    onChange={(e) => setTemporary(e.target.value === 'temporary')}
                  >
                    <option value="system">{en ? 'System secure storage' : '系统安全存储'}</option>
                    <option value="temporary">
                      {en ? 'Temporary · expires on host restart' : '临时连接 · 本机服务重启后失效'}
                    </option>
                  </select>
                </Field>
              </>
            )}
            <Field label={en ? 'Connection name (optional)' : '连接名称（选填）'}>
              <input
                aria-label={en ? 'Connection name' : '连接名称'}
                disabled={busy || !!pending}
                autoComplete="off"
                maxLength={48}
                value={name}
                placeholder={label(provider)}
                onChange={(e) => rename(e.target.value)}
              />
            </Field>
            {editingRow && selectedProvider?.discoverable ? (
              <section
                ref={resultsPanel}
                className="model-discovery"
                aria-label={en ? 'Upstream models' : '上游模型'}
              >
                <div className="model-discovery-head">
                  <span>
                    <b>
                      {en ? 'Upstream models' : '上游模型'}
                      {found?.models ? ' · ' + found.models.length : ''}
                    </b>
                    <small>
                      {en
                        ? 'Uses the saved key. Availability depends on the provider and your account.'
                        : '使用已保存的连接。模型是否可用取决于上游接口和账号权限。'}
                    </small>
                  </span>
                  <button
                    type="button"
                    className="outline"
                    disabled={busy || !!pending || !editingRow.ready || found?.busy}
                    onClick={() => void models.discover(editingRow.id)}
                  >
                    {found?.busy ? (en ? 'Loading…' : '获取中…') : en ? 'Get models' : '获取上游模型'}
                  </button>
                </div>
                {found?.models && (
                  <>
                    <input
                      aria-label={en ? 'Search models' : '搜索模型'}
                      value={query}
                      autoComplete="off"
                      placeholder={en ? 'Search models' : '搜索模型'}
                      onChange={(event) => setQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.preventDefault();
                      }}
                    />
                    <div className="model-batch">
                      <small aria-live="polite">
                        {!matches.length
                          ? en
                            ? 'No matching models.'
                            : '没有匹配的模型。'
                          : !fits
                            ? en
                              ? `Only ${freeSlots} slots left. Narrow your search.`
                              : `还可加入 ${freeSlots} 个模型，请缩小搜索范围。`
                            : en
                              ? `${matches.length} matches`
                              : `匹配 ${matches.length} 个模型`}
                      </small>
                      <button
                        type="button"
                        disabled={busy || !!pending || !fits || !additions.length}
                        onClick={() => addModels(...additions)}
                      >
                        <Icon name="add" size={13} />
                        {en ? 'Add matches' : '加入匹配项'} · {additions.length}
                      </button>
                    </div>
                    <div className="model-discovery-list">
                      {matches.map((item) => (
                        <button
                          type="button"
                          key={item}
                          aria-pressed={saved.includes(item)}
                          disabled={busy || !!pending}
                          onClick={() => (saved.includes(item) ? removeModel(item) : addModels(item))}
                        >
                          <Icon name={saved.includes(item) ? 'check' : 'add'} size={13} />
                          {item}
                        </button>
                      ))}
                    </div>
                    {found.truncated && (
                      <small>
                        {en
                          ? 'Partial list. You can also type a model ID.'
                          : '仅显示部分结果，其他模型可手动输入。'}
                      </small>
                    )}
                  </>
                )}
                {found?.error && (
                  <small role="alert" className="model-discovery-error">
                    {discoveryError(found.error, en)}
                  </small>
                )}
              </section>
            ) : (
              <small className="connection-note">
                {selectedProvider?.discoverable
                  ? en
                    ? 'Both options set this connection as the project default.'
                    : '两种保存方式都会将此连接设为项目默认。'
                  : en
                    ? 'Enter a model ID manually for this provider.'
                    : '此入口暂不支持获取模型，请手动填写模型 ID。'}
              </small>
            )}
            {problem && (
              <div className="settings-form-error" role="alert">
                {problem}
              </div>
            )}
            <div className="bar">
              <button type="submit" className="primary" disabled={busy || !!pending}>
                {en ? 'Save as project default' : '保存并设为默认'}
              </button>
              {!editingRow && selectedProvider?.discoverable && (
                <button
                  type="button"
                  className="outline"
                  disabled={busy || !!pending}
                  onClick={() => void save(true)}
                >
                  {en ? 'Save & fetch models' : '保存并获取模型'}
                </button>
              )}
              {!first && (
                <button
                  type="button"
                  disabled={busy || !!pending}
                  onClick={() => {
                    edit(undefined);
                    models.reset();
                  }}
                >
                  {en ? 'Cancel' : '取消'}
                </button>
              )}
            </div>
          </div>
        </form>
      )}
      {!form && data && (
        <>
          <section className="provider-shortcuts" aria-label={en ? 'Provider directory' : '供应商目录'}>
            <div>
              <b>
                {en ? 'Provider directory' : '供应商目录'} · {providers.length}
              </b>
              <small>
                {providers.filter((item) => item.discoverable).length}
                {en ? ' with a model list request' : ' 个入口可请求上游列表'}
              </small>
            </div>
            <div>
              {providers
                .filter((item) => popular.has(item.id) && !data.items.some((row) => row.provider === item.id))
                .slice(0, 6)
                .map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    disabled={busy || !!pending}
                    onClick={() => start(item.id)}
                  >
                    <Icon name="add" size={13} />
                    {en ? item.name : item.nameZh}
                  </button>
                ))}
              <button type="button" disabled={busy || !!pending} onClick={() => start()}>
                {en ? 'Browse all' : '查看全部'}
                <Icon name="search" size={13} />
              </button>
            </div>
          </section>
          {!data.current && snapshotModel && (
            <div className="settings-effective-model">
              {en ? 'Project default' : '项目默认'} · {snapshotModel.model}{' '}
              <small>{en ? 'Local launcher' : '本机启动器'}</small>
            </div>
          )}
          <div className="provider-grid">
            {data.items.map((row) => (
              <div className="settings-card provider-card" key={row.id}>
                <header>
                  <span className="provider-icon">
                    <Icon name={row.provider === 'go' ? 'key' : 'server'} />
                  </span>
                  <div>
                    <h3>{row.name}</h3>
                    <small>
                      {providerName(row.provider, en, models.catalogue)}
                      {row.port ? ' · 127.0.0.1:' + row.port : ''}
                    </small>
                  </div>
                </header>
                <div className="provider-model">
                  <b>{row.model}</b>
                  <small>
                    {!row.ready
                      ? en
                        ? 'Key required'
                        : '需要重新填写密钥'
                      : row.storage === 'system'
                        ? en
                          ? 'System secure storage'
                          : '系统安全存储'
                        : row.storage === 'temporary'
                          ? en
                            ? 'Temporary'
                            : '临时连接'
                          : 'Chat Completions'}
                  </small>
                </div>
                {(row.models?.length ?? 0) > 1 && (
                  <section className="saved-models" aria-label={en ? 'Saved models' : '已保存模型'}>
                    <small>{en ? 'Saved models' : '已保存模型'}</small>
                    <div>
                      {row.models?.map((item) => (
                        <button
                          type="button"
                          key={item}
                          className={item === row.model ? 'selected' : ''}
                          onClick={() => start({ ...row, model: item })}
                        >
                          {item}
                        </button>
                      ))}
                    </div>
                  </section>
                )}
                <div className="bar">
                  {models.catalogue.providers.find((entry) => entry.id === row.provider)?.discoverable && (
                    <button
                      type="button"
                      className="outline provider-fetch"
                      disabled={busy || !!pending || !row.ready || models.discovery[row.id]?.busy}
                      onClick={() => {
                        start(row);
                        void models.discover(row.id);
                      }}
                    >
                      {en ? 'Get upstream models' : '获取上游模型'}
                    </button>
                  )}
                  {data.current === row.id ? (
                    <span className="status" data-state={row.ready ? 'accepted' : 'pending'}>
                      {en ? 'Project default' : '项目默认'}
                    </span>
                  ) : (
                    row.ready && (
                      <button
                        type="button"
                        disabled={busy || !!pending}
                        className="outline"
                        onClick={() =>
                          void models.apply({
                            action: 'modelDefault',
                            key: key(),
                            connection: row.id,
                            revision: data.revision,
                          })
                        }
                      >
                        {en ? 'Set as default' : '设为默认'}
                      </button>
                    )
                  )}
                  <button type="button" disabled={busy || !!pending} onClick={() => start(row)}>
                    {row.ready ? (en ? 'Edit' : '编辑') : en ? 'Reconnect' : '重新连接'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function ProjectSettings({
  en,
  project,
  models,
  snapshotModel,
}: Pick<SettingsProps, 'en' | 'project' | 'models' | 'snapshotModel'>) {
  const [policy, setPolicy] = useState(() => readPolicy(project));
  const effectiveModel = snapshotModel?.model;
  const effective = models.data?.items.find((row) => row.id === models.data?.current);
  const hostReady = models.data?.ready ?? (!models.enabled && !!snapshotModel);
  const connections = models.data?.items ?? [];
  const options = connections.filter((row) => row.ready);
  const change = (next: Partial<Policy>) => {
    const value = { ...policy, ...next };
    setPolicy(value);
    writePolicy(project, value);
  };
  const setRole = (role: Role, value: Partial<RoleOverride>) =>
    change({
      roles: { ...policy.roles, [role]: { ...policy.roles[role], ...value } },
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
            {project.name} ·{' '}
            {en
              ? 'Manage the project default in Models & providers.'
              : '在「模型与供应商」中管理项目默认模型。'}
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
            {effective?.name ??
              (snapshotModel ? providerName(snapshotModel.provider, en, models.catalogue) : '—')}
          </p>
        </div>
        <span className="status" data-state={hostReady ? 'active' : 'pending'}>
          {hostReady ? (en ? 'Host confirmed' : '宿主已确认') : en ? 'Setup needed' : '需要配置'}
        </span>
      </div>
      <details>
        <summary>
          {en ? 'Local preference drafts · not applied to runs' : '本地偏好草稿 · 暂不影响实际运行'}
        </summary>
        <div className="settings-card settings-fields">
          <h3>{en ? 'Global default' : '全局默认'}</h3>
          <Field label={en ? 'Connection' : '连接'}>
            <select
              autoComplete="off"
              value={policy.globalConnectionId}
              onChange={(event) => {
                const connection = connections.find((row) => row.id === event.target.value);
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
      </details>
    </div>
  );
}

function UsageSettings({ en, usage }: Pick<SettingsProps, 'en' | 'usage'>) {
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
          [en ? 'Requests' : '请求次数', usage?.requests?.toLocaleString() ?? '—'],
          [en ? 'Tokens' : 'Token 用量', usage?.tokens?.toLocaleString() ?? '—'],
          [en ? 'Reserved' : '待核销', usage?.reserved?.toLocaleString() ?? '—'],
          [en ? 'Unknown outcomes' : '结果未知', usage?.unknown?.toLocaleString() ?? '—'],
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
  models,
  usage,
  snapshotModel,
  language,
  theme,
  initialSection = 'profile',
}: SettingsProps) {
  const [section, setSection] = useState<Section>(initialSection);
  const [profile, setProfileState] = useState<Profile>(() => readProfile());
  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);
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
          {section === 'providers' && (
            <ProviderSettings en={en} models={models} snapshotModel={snapshotModel} />
          )}
          {section === 'project' && (
            <ProjectSettings en={en} models={models} snapshotModel={snapshotModel} project={project} />
          )}
          {section === 'usage' && <UsageSettings en={en} usage={usage} />}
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

/**
 * Settings are a task interruption rather than a route. Keep the current
 * conversation mounted behind this native dialog so its draft, selection and
 * scroll position survive closing the window. The classic settings route still
 * renders SettingsPage directly for old links.
 */
export function SettingsOverlay({ close, ...props }: SettingsProps & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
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
      className="settings-dialog"
      aria-label={props.en ? 'Settings' : '设置'}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="settings-dialog-frame">
        <header className="settings-dialog-bar">
          <div>
            <small>{props.en ? 'Workspace preferences' : '工作台偏好设置'}</small>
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

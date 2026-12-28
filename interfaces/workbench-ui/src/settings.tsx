import type { BudgetCenter, ModelScope, Preferences } from '@omnioperator/wb-contracts';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { key, type Project, type Request, type Snapshot } from './channel.js';
import { activeMode, modeInfo, modes, textModes } from '@omnioperator/workbench-client';
import {
  type ModelOption,
  type Models,
  type ModelTuning,
  type ProviderId,
  providerName,
} from './model-config.js';
import { permissionDescriptions, permissionLabels } from './permission-picker.js';
import { AvatarMark, initials, ProfileSettings, type usePersonalProfile } from './personal-profile.js';
import type { ProfileControls } from './preferences.js';
import { minimumWindow, parseCustomWindow, presetLabel } from '@omnioperator/workbench-client';
import { EnvironmentSettings } from './settings-build.js';
import { describe, Icon, type IconName, useDismissBackdrop } from './ui.js';

type Personal = ReturnType<typeof usePersonalProfile>;

export type SettingsSection =
  | 'profile'
  | 'providers'
  | 'chat'
  | 'project'
  | 'environment'
  | 'budget'
  | 'usage'
  | 'appearance'
  | 'shortcuts'
  | 'about';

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

type SettingsProps = {
  connection: ReactNode;
  compact: boolean;
  density: () => void;
  personal: Personal;
  project: Project;
  en: boolean;
  dark: boolean;
  request: Request;
  models: Models;
  tuning: ModelTuning;
  usage: Snapshot['usage'] | undefined;
  snapshotModel: Snapshot['model'];
  language: () => void;
  theme: () => void;
  preferences: ProfileControls;
  refresh: () => void;
  folders: () => void;
  initialSection?: SettingsSection;
};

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

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="settings-field">
      <legend>{label}</legend>
      {children}
      {hint && <small>{hint}</small>}
    </fieldset>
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
export function ProviderSettings({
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
  // A suspended tab may keep form state, never a pasted credential.
  useLayoutEffect(() => {
    return () => {
      if (password.current) password.current.value = '';
    };
  }, []);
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
      '全局默认模型已改变，请核对当前连接。',
      'The global default changed. Review the current connection.',
    ],
    UNAVAILABLE: [
      '系统安全存储不可用。解锁后重新填写密钥，或选择临时连接。',
      'Unlock system storage and re-enter the key, or choose a temporary connection.',
    ],
    BUDGET: [
      '本机档案最多保存 16 条连接，请编辑已有连接。',
      'Edit an existing connection. This local profile supports up to 16.',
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
              ? 'Connections and the default model are shared by this local profile. System-secured keys remain available when you switch projects. Temporary keys work only in the current project until its service stops.'
              : '连接和默认模型属于本机用户档案。使用系统安全存储时，切换项目无需再次填写 API Key。临时密钥仅在当前项目服务运行期间有效。'}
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
            : '请从本机启动器直连工作台管理连接。'}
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
            ? 'Global default saved. Chats with a selected model keep their choice.'
            : '已保存为全局默认模型。单独选过模型的会话保留原选择。'}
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
                      {en ? 'Temporary · this project until restart' : '临时连接 · 仅当前项目，重启失效'}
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
                    ? 'The connection and default model are shared by this local profile. System storage keeps the key across projects, while temporary storage is limited to this project until restart.'
                    : '连接和默认模型会保存到本机用户档案。系统安全存储会跨项目保留密钥，临时存储仅在当前项目服务运行期间有效。'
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
                {en ? 'Save as global default' : '保存并设为全局默认'}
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
              {en ? 'Global default' : '全局默认'} · {snapshotModel.model}{' '}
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
                        ? 'Unavailable · check secure storage or re-enter the key'
                        : '暂不可用 · 请检查安全存储或重新填写密钥'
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
                      {en ? 'Global default' : '全局默认'}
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
                        {en ? 'Set as global default' : '设为全局默认'}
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

function DispatchSettings({
  en,
  request,
  preferences,
  refresh,
}: Pick<SettingsProps, 'en' | 'request' | 'preferences' | 'refresh'>) {
  const [view, setView] = useState<BudgetCenter>();
  const [problem, warn] = useState('');
  const [saved, confirm] = useState(false);
  const [busy, work] = useState(false);
  useEffect(() => {
    if (view || problem) return;
    let open = true;
    void request<BudgetCenter>({ action: 'budgetCenter' }).then(
      (data) => {
        if (open) setView(data);
      },
      () => {
        if (open) warn('UNAVAILABLE');
      },
    );
    return () => {
      open = false;
    };
  }, [request, view, problem]);
  async function save(form: HTMLFormElement) {
    if (!view || busy || preferences.busy) return;
    const data = new FormData(form);
    const policy = {
      workers: Number(data.get('workers')),
      subagents: Number(data.get('subagents')),
      requests: view.policy.requests,
      ask: data.has('ask'),
    };
    work(true);
    warn('');
    confirm(false);
    try {
      const receipt = await preferences.write({
        action: 'setBudgetPolicy',
        key: key(),
        revision: view.policy.revision,
        ...policy,
      });
      const latest = await request<BudgetCenter>({ action: 'budgetCenter' });
      if (
        latest.policy.revision !== receipt.revision ||
        latest.policy.revision !== view.policy.revision + 1 ||
        Object.entries(policy).some(([key, value]) => latest.policy[key as keyof typeof policy] !== value)
      )
        throw Error('CONFLICT');
      setView(latest);
      confirm(true);
      refresh();
    } catch (e) {
      warn(e instanceof Error ? e.message : 'REVIEW');
    } finally {
      work(false);
    }
  }
  const lock = preferences.busy || busy || !!problem;
  return (
    <form
      className="settings-card settings-fields"
      autoComplete="off"
      key={view?.policy.revision}
      onSubmit={(e) => {
        e.preventDefault();
        void save(e.currentTarget);
      }}
      onChange={() => confirm(false)}
    >
      <h3>{en ? 'Dispatch limits' : '调度预算'}</h3>
      {view ? (
        <>
          <div className="budget-fields">
            {(
              [
                [
                  'workers',
                  en ? 'Workers per Main' : 'Main 并发 Worker',
                  1,
                  view.maxTeamSize,
                  en ? 'Independent modules only' : '可同时开发的独立模块数',
                ],
                [
                  'subagents',
                  en ? 'Subagents per Worker' : '每个 Worker 并发子代理',
                  0,
                  view.maxTeamSize,
                  en ? 'Set to 0 to disable' : '设为 0 可关闭子代理',
                ],
              ] as const
            ).map(([name, label, min, max, hint]) => (
              <Field key={name} label={label} hint={hint}>
                <div className="limit-input">
                  <input
                    type="number"
                    autoComplete="off"
                    name={name}
                    aria-label={label}
                    required
                    min={min}
                    max={max}
                    step={1}
                    defaultValue={view.policy[name]}
                    disabled={busy}
                  />
                  <span>
                    {min}–{max}
                  </span>
                </div>
              </Field>
            ))}
          </div>
          <label className="budget-toggle">
            <input
              type="checkbox"
              autoComplete="off"
              name="ask"
              defaultChecked={view.policy.ask}
              disabled={busy}
            />
            <span>
              <b>{en ? 'Let Main request more Workers for one task' : '允许 Main 申请临时增加 Worker'}</b>
              <small>
                {en
                  ? 'You decide in chat. If you decline or skip the request, Main works in batches. Spending limits stay in place.'
                  : '在会话中确认，仅当轮有效。关闭、拒绝或超时会按原上限分批执行，费用上限不变。'}
              </small>
            </span>
          </label>
          <div className="wrap">
            <button className="primary" type="submit" disabled={lock}>
              {en ? 'Save dispatch limits' : '保存调度预算'}
            </button>
            <button
              type="button"
              disabled={lock}
              onClick={(e) => {
                const form = e.currentTarget.form;
                if (!form) return;
                for (const name of ['workers', 'subagents', 'ask'] as const) {
                  const field = form.elements.namedItem(name);
                  if (field instanceof HTMLInputElement) {
                    if (name === 'ask') field.checked = view.defaults.ask;
                    else field.value = String(view.defaults[name]);
                  }
                }
                confirm(false);
              }}
            >
              {en ? 'Restore defaults' : '恢复默认值'}
            </button>
            {saved && <span role="status">{en ? 'Dispatch limits saved' : '已保存调度预算'}</span>}
          </div>
        </>
      ) : (
        !problem && <p className="muted">{en ? 'Loading…' : '正在读取…'}</p>
      )}
      {problem && (
        <div role="alert" className="settings-form-error">
          {describe(problem, en)}{' '}
          <button
            type="button"
            onClick={() => {
              warn('');
              setView(undefined);
              confirm(false);
            }}
          >
            {en ? 'Reload' : '重新读取'}
          </button>
        </div>
      )}
    </form>
  );
}

function BudgetBalances({
  en,
  usage,
  model,
}: {
  en: boolean;
  usage: NonNullable<Snapshot['usage']>;
  model: NonNullable<ModelScope['model']>;
}) {
  const format = (n: number) => n.toLocaleString(en ? 'en-US' : 'zh-CN', { maximumFractionDigits: 6 });
  const held = usage.tokens + usage.reserved + usage.unknown;
  return (
    <div className="budget-balances">
      {[
        { title: en ? 'Tokens remaining' : '剩余 Token', used: held, total: model.tokens, prefix: '' },
        {
          title: en ? 'Estimated balance' : '预计剩余费用',
          used: usage.cost / 1000000,
          total: model.cost / 1000000,
          prefix: '$',
        },
      ].map(({ title, total, used, prefix }) => (
        <div key={title}>
          <div>
            <span>{title}</span>
            <b>
              {prefix}
              {format(Math.max(0, total - used))}
            </b>
          </div>
          <progress aria-label={title} value={Math.max(0, total - used)} max={total} />
          <small>
            {en ? 'Used and held ' : '已用及预留 '}
            {prefix}
            {format(used)} / {prefix}
            {format(total)}
          </small>
        </div>
      ))}
    </div>
  );
}

function BudgetSettings({
  en,
  project,
  preferences,
  request,
  refresh,
  usage,
  open,
}: Pick<SettingsProps, 'en' | 'project' | 'preferences' | 'request' | 'refresh' | 'usage'> & {
  open: (section: Section) => void;
}) {
  const [model, setModel] = useState<ModelScope['model']>();
  const [busy, work] = useState(false);
  const [problem, warn] = useState('');
  const [saved, success] = useState(false);

  useEffect(() => {
    if (!preferences.enabled || model !== undefined || problem) return;
    let live = true;
    void request<ModelScope>({ action: 'modelScope' }).then(
      (scope) => {
        if (live) setModel(scope.model);
      },
      () => {
        if (live) warn('UNAVAILABLE');
      },
    );
    return () => {
      live = false;
    };
  }, [request, preferences.enabled, model, problem]);
  async function save(form: HTMLFormElement) {
    if (!model || busy) return;
    const values = new FormData(form);
    const micro = (field: string) => Math.round(Number(values.get(field)) * 1000000);
    const { tokens, cost, rate, revision } = model;
    work(true);
    warn('');
    success(false);
    try {
      await preferences.write({
        action: 'setBudget',
        key: key(),
        revision,
        previous: { tokens, cost, rate },
        tokens: Number(values.get('tokens')),
        cost: micro('cost'),
        rate: micro('rate'),
      });
      const latest = await request<ModelScope>({ action: 'modelScope' });
      setModel(latest.model);
      if (
        latest.model?.revision !== revision ||
        latest.model.tokens !== Number(values.get('tokens')) ||
        latest.model.cost !== micro('cost') ||
        latest.model.rate !== micro('rate')
      )
        throw Error('CONFLICT');
      success(true);
      refresh();
    } catch (e) {
      warn(e instanceof Error ? e.message : 'REVIEW');
    } finally {
      work(false);
    }
  }
  return (
    <div className="settings-section budget-center">
      <div className="settings-section-head">
        <div>
          <h2>{project.name}</h2>
          <p>
            {en
              ? 'Limits apply to this project. Dispatch changes apply to new requests.'
              : '仅对当前项目生效。调度设置从下一条新任务开始使用。'}
          </p>
        </div>
        <button type="button" className="outline" onClick={() => open('usage')}>
          {en ? 'View usage' : '查看用量'}
        </button>
      </div>
      {preferences.budgets && (
        <DispatchSettings en={en} preferences={preferences} request={request} refresh={refresh} />
      )}
      {model && (
        <form
          autoComplete="off"
          className="settings-card settings-fields"
          key={JSON.stringify(model)}
          onChange={() => success(false)}
          onSubmit={(e) => {
            e.preventDefault();
            void save(e.currentTarget);
          }}
        >
          <h3>{en ? 'Project budget' : '项目预算'}</h3>
          {usage && <BudgetBalances model={model} usage={usage} en={en} />}
          <p className="muted">
            {en
              ? 'A model change keeps past usage. Pending and unconfirmed usage counts toward limits. Actual charges depend on the provider.'
              : '切换模型不会清空用量。预留和未核实的用量仍占预算，实际费用以供应商账单为准。'}
          </p>
          <div className="budget-fields">
            <Field label={en ? 'Token limit' : 'Token 上限'}>
              <input
                autoComplete="off"
                type="number"
                required
                name="tokens"
                min={1}
                max={1000000000}
                defaultValue={model.tokens}
              />
            </Field>
            <Field label={en ? 'Cost limit (USD)' : '费用上限（美元）'}>
              <input
                autoComplete="off"
                type="number"
                required
                name="cost"
                min="0.000001"
                step="0.000001"
                max={1000}
                defaultValue={model.cost / 1000000}
              />
            </Field>
            <Field label={en ? 'USD per million tokens' : '每百万 Token 费率（美元）'}>
              <input
                autoComplete="off"
                type="number"
                name="rate"
                required
                min="0.000001"
                step="0.000001"
                max={1000}
                defaultValue={model.rate / 1000000}
              />
            </Field>
          </div>
          <div className="wrap">
            <button type="submit" className="primary" disabled={busy || preferences.busy || !!problem}>
              {en ? 'Save budget' : '保存预算'}
            </button>
            {saved && <span role="status">{en ? 'Budget saved' : '已保存项目预算'}</span>}
          </div>
        </form>
      )}
      {!preferences.enabled && (
        <p>{en ? 'Open the local workbench to manage budgets.' : '请在本机直连工作台管理预算。'}</p>
      )}
      {model === null && (
        <p>{en ? 'Connect a model to set a project budget.' : '连接模型后可调整项目预算。'}</p>
      )}
      {problem && (
        <div role="alert" className="settings-form-error">
          {problem === 'CONFLICT'
            ? en
              ? 'A task is pending or the limits have changed. Reload once tasks finish.'
              : '项目有待处理的任务或预算已变更，请在任务结束后重新读取。'
            : describe(problem, en)}{' '}
          <button
            type="button"
            onClick={() => {
              warn('');
              setModel(undefined);
              success(false);
            }}
          >
            {en ? 'Reload' : '重新读取'}
          </button>
        </div>
      )}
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

function UsageSettings({
  en,
  usage,
  model,
  project,
}: Pick<SettingsProps, 'en' | 'usage'> & { model: Snapshot['model']; project: () => void }) {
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
      {model && usage && (
        <div className="settings-card settings-fields">
          <div className="bar wrap">
            <h3>{en ? 'Project budget' : '项目预算'}</h3>
            <span className="spacer" />
            <button type="button" className="outline" onClick={project}>
              {en ? 'Edit budget' : '调整预算'}
            </button>
          </div>
          {[
            {
              label: en ? 'Tokens including holds' : 'Token（含预留）',
              used: usage.tokens + usage.reserved + usage.unknown,
              limit: model.tokens,
            },
            {
              label: en ? 'Estimated cost (USD)' : '估算费用（美元）',
              used: usage.cost / 1000000,
              limit: model.cost / 1000000,
            },
          ].map((row) => (
            <div key={row.label}>
              <div className="bar wrap">
                <span>{row.label}</span>
                <span className="spacer" />
                <b>
                  {row.used.toLocaleString(undefined, { maximumFractionDigits: 6 })} /{' '}
                  {row.limit.toLocaleString(undefined, { maximumFractionDigits: 6 })}
                </b>
              </div>
              <progress aria-label={row.label} value={Math.min(row.used, row.limit)} max={row.limit} />
            </div>
          ))}
          <p className="muted">
            {en
              ? 'Unknown usage still counts against this budget. The provider controls actual billing.'
              : '未核实的用量仍占用预算。实际费用以供应商账单为准。'}
          </p>
        </div>
      )}
    </div>
  );
}

function SettingsPage({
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

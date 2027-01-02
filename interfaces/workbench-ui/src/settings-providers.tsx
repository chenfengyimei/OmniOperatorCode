import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { initials } from './personal-profile.js';
import {
  type ProviderCategory,
  isPopularProvider,
  providerCategories,
  providerDirectory,
} from './provider-directory.js';
import { describe, Icon } from './ui.js';

import { key } from './channel.js';
import { type ModelOption, type Models, type ProviderId, providerName } from './model-config.js';
import { Field, type SettingsProps } from './settings-shared.js';

/** The provider chooser is a read-only directory projection plus selection. */
export function ProviderDirectory({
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
  const [category, filter] = useState<ProviderCategory>('all');
  const { providers } = models.catalogue;
  const {
    groups: sections,
    results,
    matchingIds,
    query,
    connected,
  } = providerDirectory(providers, models.data?.items ?? [], category, search);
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
          onChange={(event) => filter(event.target.value as ProviderCategory)}
        >
          {providerCategories.map(([id, zh, english]) => (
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
              {(category === 'all' || !!query.length) && (
                <small>{en ? group.label[1] : group.label[0]}</small>
              )}
              {group.items.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  data-provider={item.id}
                  className={provider === item.id ? 'selected' : ''}
                  aria-pressed={provider === item.id}
                  title={`${item.name} · ${item.id}`}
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
                .filter(
                  (item) => isPopularProvider(item.id) && !data.items.some((row) => row.provider === item.id),
                )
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

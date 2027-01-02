import { useState } from 'react';
import type { Models, ProviderId } from './model-config.js';
import { initials } from './personal-profile.js';
import { type ProviderCategory, providerCategories, providerDirectory } from './provider-directory.js';
import { Icon } from './ui.js';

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

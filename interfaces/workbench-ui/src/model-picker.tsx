import { type RefObject, useRef, useState } from 'react';
import {
  effortLabel,
  type Models,
  type ModelTuning,
  providerName,
  type Reasoning,
  type SessionModel,
} from './model-config.js';
import { Icon } from './ui.js';

type MenuProps = { menu: RefObject<HTMLDivElement | null>; id: string; en: boolean };
const normalize = (value: string) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s._/-]/g, '');

export function ModelMenu({
  menu,
  id,
  en,
  models,
  selected,
  choose,
  settings,
}: MenuProps & {
  models: Models;
  selected: SessionModel | undefined;
  choose: (next?: SessionModel) => void;
  settings: () => void;
}) {
  const [query, setQuery] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const directory = models.data;
  const words = query.trim().split(/\s+/).map(normalize).filter(Boolean);
  const groups = (directory?.items ?? [])
    .map((row) => {
      const account = normalize(
        [row.name, row.provider, providerName(row.provider, en, models.catalogue)].join(' '),
      );
      const ids = [...new Set([row.model, ...(row.models ?? [])])].filter((model) =>
        words.every((word) => account.includes(word) || normalize(model).includes(word)),
      );
      return { row, ids };
    })
    .filter(({ ids }) => ids.length);
  const follow = !!selected && !words.length;
  const label = en ? 'Conversation model' : '会话模型';
  const manage = en ? 'Manage connections' : '管理模型连接';
  return (
    <div ref={menu} id={id} className="model-picker-menu" role="dialog" aria-label={label}>
      <div className="model-search">
        <input
          type="search"
          autoComplete="off"
          spellCheck={false}
          value={query}
          aria-label={en ? 'Search models' : '搜索模型'}
          placeholder={en ? 'Search models…' : '搜索模型…'}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
            if (list.current) list.current.scrollTop = 0;
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            e.stopPropagation();
            if (words.length && !e.repeat)
              list.current?.querySelector<HTMLButtonElement>('[data-model]:enabled')?.click();
          }}
        />
        <button
          type="button"
          className="model-picker-settings"
          aria-label={manage}
          title={manage}
          onClick={settings}
        >
          <Icon name="settings" size={15} />
        </button>
      </div>
      <div ref={list} className="model-results" role="menu" aria-label={label}>
        {follow && (
          <button
            type="button"
            role="menuitemradio"
            aria-checked={false}
            className="model-follow"
            onClick={() => choose()}
          >
            {en ? 'Follow global default' : '跟随全局默认'}
          </button>
        )}
        {groups.map(({ row, ids }) => (
          <fieldset key={row.id}>
            <legend className="model-account" title={row.name}>
              {row.name}
            </legend>
            {ids.map((model) => {
              const checked = selected
                ? selected.connection === row.id && selected.model === model
                : directory?.current === row.id && row.model === model;
              return (
                <button
                  type="button"
                  key={model}
                  role="menuitemradio"
                  aria-checked={checked}
                  title={model}
                  data-model={model}
                  onClick={() => {
                    if (!row.ready) settings();
                    else choose({ connection: row.id, model });
                  }}
                >
                  <span>{model}</span>
                  {!row.ready ? (
                    <small>{en ? 'Reconnect' : '重新连接'}</small>
                  ) : (
                    checked && <Icon name="check" size={14} />
                  )}
                </button>
              );
            })}
          </fieldset>
        ))}
      </div>
      {!groups.length && (
        <p className="model-empty" role="status">
          {en ? 'No matching models' : '未找到匹配的模型'}
        </p>
      )}
    </div>
  );
}

export function EffortMenu({
  menu,
  id,
  en,
  tuning,
  choose,
}: MenuProps & {
  tuning: ModelTuning;
  choose: (level?: Reasoning) => void;
}) {
  return (
    <div
      ref={menu}
      id={id}
      className="effort-picker"
      role="menu"
      aria-label={en ? 'Reasoning effort' : '推理强度'}
    >
      {[undefined, ...tuning.efforts].map((level) => (
        <button
          type="button"
          role="menuitemradio"
          key={level ?? 'default'}
          data-effort={level ?? 'default'}
          aria-checked={tuning.reasoning === level}
          onClick={() => choose(level)}
        >
          {effortLabel(level, en)}
          {tuning.reasoning === level && <Icon name="check" size={14} />}
        </button>
      ))}
    </div>
  );
}

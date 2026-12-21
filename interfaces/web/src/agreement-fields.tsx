import { useEffect, useState } from 'react';
import type { Tools } from './channel.js';

type Column = { name: string; type: string; required: boolean };

export function SchemaField({
  formId,
  name,
  kind,
  limit,
  en,
}: {
  formId: string;
  name: string;
  kind: string;
  limit: number;
  en: boolean;
}) {
  const [raw, write] = useState('');
  const [fields, update] = useState<Column[]>([]);
  const [column, set] = useState<Column>({ name: '', type: 'string', required: true });
  const key = column.name.trim();
  const unique = !fields.some((c) => c.name === key);
  // Hints for the simple field builder only. The host validates the entire
  // submitted schema, including manually edited JSON.
  const reserved = [
    '__proto__',
    'prototype',
    'constructor',
    '$ref',
    '$dynamicRef',
    'pattern',
    'patternProperties',
  ].includes(key);
  const encoded = JSON.stringify({
    type: 'object',
    properties: Object.fromEntries(fields.map((c) => [c.name, { type: c.type }])),
    required: fields.filter((c) => c.required).map((c) => c.name),
    additionalProperties: false,
  });
  const caption = en ? (kind === 'input' ? 'Input' : 'Output') : kind === 'input' ? '输入' : '输出';
  return (
    <fieldset data-schema={kind} className="schema-builder">
      <legend>{caption} *</legend>
      <details>
        <summary>{en ? 'Build from fields' : '按字段生成'}</summary>
        <div className="builder">
          <div className="wrap">
            <label>
              {en ? 'Field name' : '字段名'}
              <input
                autoComplete="off"
                value={column.name}
                maxLength={128}
                onChange={(e) => set({ ...column, name: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault();
                }}
              />
            </label>
            <label>
              {en ? 'Type' : '类型'}
              <select
                autoComplete="off"
                value={column.type}
                onChange={(e) => set({ ...column, type: e.target.value })}
              >
                {['string', 'integer', 'number', 'boolean', 'null'].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              <input
                autoComplete="off"
                type="checkbox"
                checked={column.required}
                onChange={(e) => set({ ...column, required: e.target.checked })}
              />{' '}
              {en ? 'Required' : '必填'}
            </label>
            <button
              type="button"
              className="outline"
              disabled={!key || !unique || reserved || encoded.length > limit}
              onClick={() => {
                update([...fields, { ...column, name: key }]);
                set({ ...column, name: '' });
              }}
            >
              {en ? 'Add field' : '添加字段'}
            </button>
          </div>
          {reserved && <p role="alert">{en ? 'Reserved field name' : '该字段名已保留'}</p>}
          {!unique && <p role="alert">{en ? 'Duplicate name' : '字段名称重复'}</p>}
          {fields.map((c) => (
            <div key={c.name} className="bar">
              <span className="mono">
                {c.name}
                {c.required ? ' *' : ''} · {c.type}
              </span>
              <button type="button" onClick={() => update(fields.filter((x) => x !== c))}>
                {en ? 'Remove' : '移除'}
              </button>
            </div>
          ))}
          <div className="wrap">
            <button
              type="button"
              className="outline"
              disabled={!!key || encoded.length > limit}
              onClick={() => write(encoded)}
            >
              {raw ? (en ? 'Replace schema' : '替换定义') : en ? 'Use schema' : '使用定义'}
            </button>
            <small>
              {encoded.length} / {limit} · {en ? 'Only listed fields allowed' : '仅允许列出的字段'}
            </small>
          </div>
        </div>
      </details>
      <textarea
        autoComplete="off"
        aria-label={caption + ' JSON Schema'}
        className="mono"
        id={formId + 'ar-' + name}
        name={name}
        rows={3}
        placeholder="JSON Schema"
        required
        maxLength={limit}
        value={raw}
        onChange={(e) => write(e.target.value)}
      />
    </fieldset>
  );
}

type Preset = { id: string; level: string; types: string[]; checks: string[] };
export function Presets({ tools, apply }: { tools: Tools; apply: (types: string[]) => void }) {
  const { request, lang: en, error } = tools;
  const [catalogue, store] = useState<Preset[]>([]);
  const [choice, select] = useState('');
  useEffect(() => {
    let live = true;
    void request<{ value: { levels: string[][]; templates: Preset[] } }>({ action: 'ar.templates' })
      .then(({ value }) => {
        if (!live) return;
        const presets = value.levels.map((types, i) => ({ id: 'L' + i, types, checks: [], level: 'L' + i }));
        store([...presets, ...value.templates]);
      })
      .catch((e) => {
        if (live) error(e);
      });
    return () => {
      live = false;
    };
  }, [request, error]);
  const preset = catalogue.find((v) => v.id === choice);
  return (
    <div className="builder">
      <div className="wrap">
        <label>
          {en ? 'Relationship preset' : '关系预设'}
          <select autoComplete="off" value={choice} onChange={(e) => select(e.target.value)}>
            <option value="">{en ? 'Custom' : '自定义'}</option>
            {catalogue.map((v) => (
              <option key={v.id} value={v.id}>
                {v.id === v.level ? v.id : v.level + ' · ' + v.id}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="outline"
          disabled={!preset}
          onClick={() => {
            if (preset) apply(preset.types);
          }}
        >
          {en ? 'Apply preset' : '使用预设'}
        </button>
      </div>
      {preset && (
        <small>
          {preset.types.length
            ? preset.types.join(' · ')
            : en
              ? 'Independent work needs no relationship.'
              : '独立工作，无需建立关系。'}
          {preset.checks.length > 0 &&
            (en ? ' · Suggested checks ' : ' · 建议检查 ') + preset.checks.join('、')}
        </small>
      )}
    </div>
  );
}

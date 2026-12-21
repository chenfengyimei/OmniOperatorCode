import { useState } from 'react';
import { CollaborationSummary } from './collaboration-summary.js';

// Only compare the visible public records. An affected party, a submitted
// opinion and approval are different facts. The UI cannot infer consent.
function record(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function strings(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((s) => typeof s === 'string');
}
type Version = { contract: string; version: string; digest: string; agreement: Record<string, unknown> };
function version(v: unknown): v is Version {
  return (
    record(v) &&
    typeof v['contract'] === 'string' &&
    typeof v['version'] === 'string' &&
    typeof v['digest'] === 'string' &&
    /^[a-f0-9]{64}$/.test(v['digest']) &&
    record(v['agreement']) &&
    v['agreement']['id'] === v['contract'] &&
    v['agreement']['version'] === v['version']
  );
}
type Change = {
  id: string;
  candidate: Version;
  base?: string;
  impact: string[];
  result: string;
  state: string;
};
function change(v: unknown): v is Change {
  return (
    record(v) &&
    typeof v['id'] === 'string' &&
    version(v['candidate']) &&
    strings(v['impact']) &&
    typeof v['result'] === 'string' &&
    typeof v['state'] === 'string' &&
    (v['base'] === undefined || typeof v['base'] === 'string')
  );
}
type Revision = {
  id: string;
  revision: number;
  state: string;
  source: string;
  target: string;
  direction: string;
  types: string[];
  contracts: string[];
};
function revision(v: unknown): v is Revision {
  return (
    record(v) &&
    typeof v['id'] === 'string' &&
    typeof v['state'] === 'string' &&
    Number.isSafeInteger(v['revision']) &&
    typeof v['source'] === 'string' &&
    typeof v['target'] === 'string' &&
    typeof v['direction'] === 'string' &&
    strings(v['types']) &&
    strings(v['contracts'])
  );
}

const zh: Record<string, string> = {
  proposed: '提议中',
  negotiating: '协商中',
  active: '有效',
  renegotiating: '重新协商',
  suspended: '暂停',
  closing: '关闭中',
  closed: '已关闭',
  rejected: '已拒绝',
  published: '已发布',
  expired: '已到期',
  breaking: '破坏性变更',
  compatible: '兼容',
  unknown: '兼容性未知',
  participants: '参与方',
  sources: '规范来源',
  provider: '提供方义务',
  consumer: '消费方义务',
  shared: '共同义务',
  input: '输入',
  output: '输出',
  events: '事件',
  lifecycle: '生命周期',
  checks: '验证项',
  migration: '迁移方案',
  declaration: '声明指纹',
};
function label(v: string, en: boolean) {
  return en || !Object.hasOwn(zh, v) ? v : zh[v];
}
function format(v: unknown) {
  if (v === undefined) return '—';
  if (typeof v === 'string') return v || '""';
  return JSON.stringify(v);
}
function AgreementDelta({ item, old, en }: { item: Change; old: Version | undefined; en: boolean }) {
  const { candidate: next } = item;
  const before = old?.agreement,
    after = next.agreement;
  const fields = Array.from(new Set([...Object.keys(before ?? {}), ...Object.keys(after)])).filter(
    (k) => k !== 'id' && k !== 'version' && JSON.stringify(before?.[k]) !== JSON.stringify(after[k]),
  );
  return (
    <div className="agreement-delta">
      <div className="bar wrap">
        <strong>{next.contract}</strong>
        <span className="mono">
          {old ? old.version + ' → ' : ''}
          {next.version}
        </span>
        <span className="status" data-state={item.state === 'published' ? 'completed' : 'pending'}>
          {label(item.state, en)}
        </span>
      </div>
      <div className="wrap">
        <strong className={item.result === 'compatible' ? '' : 'risk'}>{label(item.result, en)}</strong>
        <span>
          {en ? 'Affected' : '涉及主体'} · {item.impact.join('、')}
        </span>
      </div>

      {item.base && !old && (
        <p role="alert">
          {en
            ? 'Base digest missing from this history. No comparison available.'
            : '可见历史中未找到对应的已发布基准，无法比较。'}
        </p>
      )}
      {old &&
        fields.map((k) =>
          k === 'declaration' ? (
            <p key={k}>{en ? 'Declaration updated' : '声明已更新'}</p>
          ) : (
            <div key={k} className="change-pair">
              <strong>{label(k, en)}</strong>
              <del>
                <span>{en ? 'Previous' : '原值'}</span> {format(before?.[k])}
              </del>
              <ins>
                <span>{en ? 'Candidate' : '新值'}</span> {format(after[k])}
              </ins>
            </div>
          ),
        )}
      {old && fields.length === 0 && <p>{en ? 'Only the version differs.' : '仅版本号变化。'}</p>}
    </div>
  );
}

export function Revisions({ value, en, changes }: { value: unknown; en: boolean; changes: boolean }) {
  const [offset, move] = useState(0);
  if (!Array.isArray(value) || !value.every(changes ? change : revision))
    return <p role="alert">{en ? 'Cannot read revision history.' : '无法读取历史记录。'}</p>;
  if (!value.length) return <p className="muted">{en ? 'No visible revisions.' : '暂无可见修订。'}</p>;
  const published = new Map<string, Version>();
  if (changes)
    for (const v of value)
      if (change(v) && v.state === 'published') published.set(v.candidate.digest, v.candidate);
  // ARCS registry order is an implementation detail. Group by contract,
  // order semantic versions numerically, and match the base only by digest.
  const order = new Intl.Collator('en', { numeric: true });
  const list = [...value]
    .sort((a: unknown, b: unknown) => {
      if (change(a) && change(b))
        return (
          order.compare(a.candidate.contract, b.candidate.contract) ||
          order.compare(b.candidate.version, a.candidate.version) ||
          order.compare(a.id, b.id)
        );
      return revision(a) && revision(b) ? b.revision - a.revision : 0;
    })
    .slice(offset, offset + 12);
  return (
    <>
      <div className="bar range-nav">
        <button type="button" disabled={!offset} onClick={() => move(offset - 12)}>
          {en ? 'Previous records' : '上一页记录'}
        </button>
        <small>
          {offset + 1}–{offset + list.length} / {value.length}
        </small>
        <button type="button" disabled={offset + 12 >= value.length} onClick={() => move(offset + 12)}>
          {en ? 'Next records' : '下一页记录'}
        </button>
      </div>
      <ol className="revision-log">
        {list.map((v: unknown) => {
          if (!change(v) && !revision(v)) return null;
          const old = change(v) && v.base ? published.get(v.base) : undefined;
          return (
            <li key={change(v) ? v.id : v.revision}>
              {change(v) ? (
                <AgreementDelta
                  item={v}
                  old={old?.contract === v.candidate.contract ? old : undefined}
                  en={en}
                />
              ) : (
                <>
                  <div className="bar wrap">
                    <span>{label(v.state, en)}</span>
                    <span>
                      {v.source} {v.direction === 'both' ? '↔' : '→'} {v.target}
                    </span>
                  </div>
                  <p className="muted">{v.types.join(' · ')}</p>
                  {v.contracts.length > 0 && (
                    <p>
                      {en ? 'Contracts' : '契约'} · {v.contracts.join('、')}
                    </p>
                  )}
                </>
              )}
              <details>
                <summary>{en ? 'Review details' : '查看详情'}</summary>
                <CollaborationSummary data={v} en={en} />
              </details>
            </li>
          );
        })}
      </ol>
    </>
  );
}

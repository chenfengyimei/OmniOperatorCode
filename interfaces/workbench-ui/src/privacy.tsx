import type { ModelScope } from '@omnioperator/wb-contracts';
import { useEffect, useState } from 'react';
import { tokenMetrics, totalTokens, usd } from './budget-format.js';
import type { Snapshot, Tools } from './channel.js';
import { Environment } from './observations.js';
import { format } from './ui.js';

export function BudgetView({ scope, en }: { scope: ModelScope; en: boolean }) {
  const { usage: u, model: m, approval: a } = scope;
  const unlimited = en ? 'Unlimited' : '不限';
  const left = m ? Math.max(0, m.tokens - totalTokens(u)) : 0;
  return (
    <section className="model-scope">
      {m && (
        <div className="bar range-nav">
          <strong className="break">{m.model}</strong>

          <span className="spacer" />
          <code className="break">{m.origin}</code>
        </div>
      )}
      {m && (
        <p>
          {m.provider !== 'local'
            ? en
              ? 'External model · disclosure requires approval.'
              : '外部模型 · 发送前须批准本次披露。'
            : en
              ? 'Local loopback · check any forwarding by the service.'
              : '本机回环服务 · 请核实本机服务是否再转发。'}
        </p>
      )}
      {a && (
        <p>
          {en ? 'Prompt size' : '提示长度'} {format(a.promptUnits)} ·{' '}
          {en ? 'History and instruction prefix' : '其中历史和指令前缀'}{' '}
          {a.contextUnits === null ? (en ? 'unknown' : '未知') : format(a.contextUnits)}{' '}
          {en ? 'UTF-16 units' : '个 UTF-16 码元'}
        </p>
      )}
      {m && m.tokens > 0 && (
        <progress
          aria-label={en ? 'Committed tokens' : '已用及占用额度'}
          max={m.tokens}
          value={m.tokens - left}
        />
      )}
      <div className="ledger">
        {tokenMetrics(u, en).map(([label, value]) => (
          <span key={label}>
            {label} <b>{value}</b>
          </span>
        ))}
        {m && (
          <span>
            {en ? 'Tokens remaining' : '剩余 Token'} <b>{m.tokens ? format(left) : unlimited}</b>
          </span>
        )}
      </div>
      <small>
        {en ? 'Model requests' : '模型请求'} {format(u.requests)} · {en ? 'Estimated cost' : '估算费用'}{' '}
        {usd(u.cost, en)}
        {(u.reserved > 0 || u.unknown > 0) &&
          (en ? ' (includes reserved and unconfirmed usage)' : '（含预留和未确认用量）')}
        {m && (
          <>
            {' · '}
            {en ? 'Cost limit' : '费用上限'} {m.cost ? usd(m.cost, en) : unlimited}
            {' · '}
            {en ? 'Rate' : '费率'} {usd(m.rate, en)} {en ? 'per million tokens' : '/ 百万 Token'}
          </>
        )}
      </small>
      {!!u.unknown && (
        <p className="warning">
          {en
            ? 'Unconfirmed usage still counts toward any limits. Check the original request before retrying.'
            : '未确认用量仍计入合计。重试前请核对原请求。'}
        </p>
      )}
    </section>
  );
}

// Build a new allowlist, never spread a server response into a download.
function counts(snapshot: Snapshot, synced: number) {
  const u = snapshot.usage;
  const safe = (n: number) => (Number.isSafeInteger(n) && n >= 0 ? n : null);
  return JSON.stringify(
    {
      version: 1,
      sessions: safe(snapshot.total),
      pending: safe(snapshot.pending),
      eventsBehind: safe(Math.max(0, snapshot.cursor - synced)),
      modelConfigured: !!snapshot.model,
      requests: safe(u.requests),
      tokens: safe(u.tokens),
      reserved: safe(u.reserved),
      unknown: safe(u.unknown),
    },
    null,
    2,
  );
}

export function Diagnostics({
  tools,
  epoch,
  snapshot,
  synced,
}: {
  tools: Tools;
  epoch: number;
  snapshot: Snapshot;
  synced: number;
}) {
  const { request, error, lang: en } = tools;
  const [scope, show] = useState<ModelScope>();
  const [preview, prepare] = useState<string>();
  useEffect(() => {
    if (!epoch) return;
    let live = true;
    show(undefined);
    void request<ModelScope>({ action: 'modelScope' })
      .then((s) => {
        if (live) show(s);
      })
      .catch((e) => {
        if (live) error(e);
      });
    return () => {
      live = false;
    };
  }, [epoch, request, error]);
  const current = counts(snapshot, synced);
  return (
    <>
      {/* Keep this disclosure above both asynchronous sections so a late
          budget or environment reply cannot move it during a click. */}
      <details
        className="support"
        onToggle={(e) => {
          if (!e.currentTarget.open) prepare(undefined);
        }}
      >
        <summary>{en ? 'Local diagnostic summary' : '本机诊断摘要'}</summary>
        <p>
          {en
            ? 'Only the following counters will be saved. No upload.'
            : '仅保存下方计数和配置状态，不上传。'}
        </p>
        <button type="button" onClick={() => prepare(current)}>
          {en ? 'Preview summary' : '预览摘要'}
        </button>
        {preview && (
          <>
            <pre>{preview}</pre>
            {preview !== current ? (
              <p role="status">{en ? 'Data changed. Refresh preview.' : '计数已变化，请重新预览。'}</p>
            ) : (
              <button
                className="outline"
                type="button"
                onClick={() => {
                  const file = new Blob([preview + '\n'], { type: 'application/json' });
                  const link = document.createElement('a');
                  link.href = URL.createObjectURL(file);
                  link.download = 'omnicode-diagnostics.json';
                  link.click();
                  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
                }}
              >
                {en ? 'Save summary' : '保存诊断摘要'}
              </button>
            )}
          </>
        )}
      </details>
      {scope && <BudgetView en={en} scope={scope} />}
      <Environment tools={tools} epoch={epoch} />
    </>
  );
}

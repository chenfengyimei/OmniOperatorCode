import type { Readiness, ToolTrace } from '@omnioperator/wb-contracts';
import { useEffect, useState } from 'react';
import type { Tools } from './channel.js';
import { when } from './ui.js';

function Extensions({ data, en }: { data: NonNullable<ToolTrace['scope']>; en: boolean }) {
  const off = en ? 'Off' : '未声明';
  return (
    <div className="ledger">
      <span>
        Skills <b>{data.skill ? (en ? 'Declared' : '已声明') : off}</b>
      </span>
      <span>
        MCP <b>{data.mcp === 'none' ? off : data.mcp === 'https' ? 'HTTPS' : 'stdio'}</b>
      </span>
      <span>
        {en ? 'Language service' : '语言服务'} <b>{data.language ? 'clangd' : off}</b>
      </span>
    </div>
  );
}

const blocked = {
  absent: [
    '尚未配置构建环境。可先在对话中咨询或规划，需要构建时请在本机配置隔离环境。',
    'Builds need a local isolation configuration. You can still ask questions or plan.',
  ],
  invalid: [
    '配置无效或不可读。请在本机核对项目、文件权限与工程声明。',
    'Check the project, file permissions and build settings locally.',
  ],
  expiring: [
    '配置即将失效，已停止受理新构建。请在本机续期。',
    'Configuration expires shortly. Renew locally before building.',
  ],
  expired: [
    '配置已失效。请在本机重新确认工程范围和有效期。',
    'Configuration expired. Confirm the scope and expiry locally.',
  ],
};
const suites = {
  fixed: ['固定验证', 'Fixed checks'],
  catalog: ['目录匹配', 'Catalogue'],
  terminal: ['受控终端', 'Supervised terminal'],
  service: ['受控服务', 'Supervised service'],
};

export function Environment({ tools, epoch }: { tools: Tools; epoch: number }) {
  const { request, error, lang: en } = tools;
  const [data, set] = useState<Readiness>();
  const [attempt, reset] = useState(0);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let live = true;
    if (!epoch) return;
    let timer: number | undefined;
    set(undefined);
    fail(false);
    void request<Readiness>({ action: 'readiness' })
      .then((r) => {
        if (!live) return;
        set(r);
        if (r.state === 'declared') {
          const remaining = r.expires - Date.now() - 15000;
          if (remaining <= 0) {
            set({ state: r.expires <= Date.now() ? 'expired' : 'expiring' });
            return;
          }
          // An expired snapshot must not continue to advertise tools.
          timer = window.setTimeout(
            () => {
              if (live) reset(attempt + 1);
            },
            Math.max(500, Math.min(remaining + 50, 2147483647)),
          );
        }
      })
      .catch((e) => {
        if (live) {
          fail(true);
          error(e);
        }
      });
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [request, epoch, error, attempt]);
  const i = Number(en);
  return (
    <section className="model-scope environment" aria-label={en ? 'Build configuration' : '构建配置'}>
      <div className="bar range-nav">
        <strong>{en ? 'Build configuration' : '构建配置'}</strong>
        <span className="spacer" />
        <button
          type="button"
          className="outline"
          disabled={!data && !failed}
          onClick={() => reset((n) => n + 1)}
        >
          {en ? 'Check again' : '重新核对'}
        </button>
      </div>
      {!data ? (
        <p role="status">{failed ? (en ? 'Unavailable' : '暂时无法核对') : en ? 'Checking…' : '正在核对…'}</p>
      ) : data.state !== 'declared' ? (
        <p role="status">{blocked[data.state][i]}</p>
      ) : (
        <>
          <p>
            <b>{suites[data.suite][i]}</b> · {en ? 'Valid until' : '有效至'} {when(data.expires)}
          </p>
          {data.model === 'matched' ? (
            <p>{en ? 'Model matches this declaration.' : '模型与工程声明匹配。'}</p>
          ) : (
            <p className="warning">
              {data.model === 'missing'
                ? en
                  ? 'Configure a model locally.'
                  : '请在本机配置模型。'
                : en
                  ? 'Check model disclosure settings locally.'
                  : '模型不匹配，请在本机复核模型及外发范围。'}
            </p>
          )}
          <div className="ledger">
            <span>
              {en ? 'Files' : '范围内文件'} <b>{data.files}</b>
            </span>
            <span>
              {en ? 'Writable' : '允许写入'} <b>{data.writable}</b>
            </span>
          </div>
          <Extensions data={data} en={en} />
          <small>
            {en
              ? 'Local declaration only. Isolation, file contents and authorization are checked at execution.'
              : '这里只核对本机声明。执行时还要验证隔离、内容与授权。'}
          </small>
        </>
      )}
    </section>
  );
}

const approvals = {
  approved: ['已批准', 'Approved'],
  pending: ['待审批', 'Pending'],
  expired: ['审批已过期', 'Expired'],
  rejected: ['已拒绝', 'Rejected'],
  unavailable: ['无法核对审批', 'Approval unavailable'],
};
const services = {
  none: ['', ''],
  pending: ['服务待核查', 'Service pending'],
  review: ['服务停止待核查', 'Service stop unconfirmed'],
  stopped: ['已核对服务停止证明', 'Service stop verified'],
};
export function ToolObservation({ tools, run }: { tools: Tools; run: string }) {
  const { request, error, lang: en } = tools;
  const [data, set] = useState<ToolTrace>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    let live = true;
    void request<ToolTrace>({ action: 'toolTrace', run })
      .then((t) => {
        if (t.run !== run) throw Error('CONFLICT');
        if (live) set(t);
      })
      .catch((e) => {
        if (live) {
          fail(true);
          error(e);
        }
      });
    return () => {
      live = false;
    };
  }, [request, error, run]);
  if (!data)
    return (
      <p role="status">
        {failed ? (en ? 'Trace unavailable' : '无法核对轨迹') : en ? 'Checking records…' : '正在核对记录…'}
      </p>
    );
  const t = data.terminal;
  const i = Number(en);
  const count = data.operations.filter((o) => o.result && o.stop).length;
  return (
    <section className="model-scope tool-observation" aria-label={en ? 'Build records' : '构建记录'}>
      <div className="bar range-nav">
        <strong>{approvals[data.approval][i]}</strong>
        <span className="spacer" />
        <span>
          {en ? 'Paired receipts' : '证明齐备'}{' '}
          <b>
            {count} / {data.operations.length}
          </b>
        </span>
      </div>
      {data.scope && (
        <>
          <small>
            {en
              ? 'Scope submitted for approval. Actual use may differ.'
              : '以下是送审范围，实际调用以记录为准。'}
          </small>
          <Extensions en={en} data={data.scope} />
        </>
      )}
      {data.operations.length ? (
        <ol>
          {data.operations.map((o) => (
            <li key={o.ordinal} data-paired={o.result && o.stop}>
              <span>
                {en ? 'Result' : '结果证明'}{' '}
                <b>{o.result ? (en ? 'Linked' : '已关联') : en ? 'Unverified' : '待核查'}</b>
              </span>
              <span>
                {en ? 'Stop' : '停止证明'}{' '}
                <b>{o.stop ? (en ? 'Linked' : '已关联') : en ? 'Unverified' : '待核查'}</b>
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p>{en ? 'No operation recorded.' : '尚无操作记录。'}</p>
      )}
      {t && (
        <p>
          {en ? 'Terminal lease' : '终端租约'} #{t.generation} · {en ? 'Expires' : '到期时间'}{' '}
          {when(t.expires)} · {t.verified ? (en ? 'Verified' : '已核对') : en ? 'Unverified' : '待核查'}
          {t.service !== 'none' && ' · ' + services[t.service][i]}
        </p>
      )}
      <small>
        {en
          ? 'Read-only evidence summary. Check the review for test results.'
          : '只读证据摘要。请在审查面板核对测试结论。'}
      </small>
    </section>
  );
}

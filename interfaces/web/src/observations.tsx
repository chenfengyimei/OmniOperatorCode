import type { Readiness, ToolTrace } from '@omnioperator/wb-contracts';
import { useEffect, useState } from 'react';
import type { Tools } from './channel.js';
import { useDeadline } from './ticket.js';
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
    'Super 和 Work 需要隔离环境，准备期间可以用 Chat 讨论方案。',
    'Super and Work need isolation. Chat is available while the environment is prepared.',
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
async function loadTrace(request: Tools['request'], run: string, signal: AbortSignal) {
  const head = await request<ToolTrace>({ action: 'toolTrace', run }, signal);
  if (head.run !== run || head.page?.offset) throw Error('CONFLICT');
  if (!head.page) return head;
  const { page, ...result } = head;
  while (result.operations.length < page.total) {
    signal.throwIfAborted();
    const offset = result.operations.length;
    const part = await request<ToolTrace>({ action: 'toolTrace', run, offset }, signal);
    if (
      part.run !== run ||
      part.page?.offset !== offset ||
      part.page.total !== page.total ||
      part.approval !== head.approval ||
      JSON.stringify(part.terminal) !== JSON.stringify(head.terminal) ||
      !part.operations.length ||
      part.operations[0]?.result !== head.operations[0]?.result ||
      part.operations[0]?.stop !== head.operations[0]?.stop
    )
      throw Error('CONFLICT');
    result.operations.push(...part.operations);
  }
  return result;
}

export function ToolObservation({ tools, run }: { tools: Tools; run: string }) {
  const { request, error, lang: en } = tools;
  const [attempt, refresh] = useState(0);
  const [last, settle] = useState<{ run: string; attempt: number; data?: ToolTrace }>();
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    void loadTrace(request, run, controller.signal)
      .then((data) => {
        if (live) settle({ run, attempt, data });
      })
      .catch((e) => {
        if (live) {
          settle({ run, attempt });
          error(e);
        }
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [request, error, run, attempt]);
  // A failed refresh cannot leave an old verified status on screen.
  const result = last?.run === run && last.attempt === attempt ? last : undefined;
  const data = result?.data;
  const t = data?.terminal;
  const expired = useDeadline(t?.expires);
  const reload = (
    <button
      type="button"
      className="outline"
      aria-disabled={!result || undefined}
      onKeyDown={(event) => {
        if (event.repeat && event.key === 'Enter') event.preventDefault();
      }}
      onClick={() => {
        if (result) refresh((n) => n + 1);
      }}
    >
      {en ? 'Recheck records' : '重新核对记录'}
    </button>
  );
  if (!data)
    return (
      <section className="model-scope tool-observation" aria-label={en ? 'Build records' : '构建记录'}>
        <div className="bar range-nav">
          <p role="status">
            {result
              ? en
                ? 'Trace unavailable'
                : '无法核对轨迹'
              : en
                ? 'Checking records…'
                : '正在核对记录…'}
          </p>
          <span className="spacer" />
          {reload}
        </div>
      </section>
    );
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
        {reload}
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
          {en ? 'Terminal access' : '终端观察'} · {en ? 'Expires' : '到期时间'} {when(t.expires)}
          {expired && <strong role="status"> · {en ? 'Lease expired' : '观察租约已过期'}</strong>}
          {' · '}
          {t.verified ? (en ? 'Receipts verified' : '已核对回执') : en ? 'Unverified' : '待核查'}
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

import type { TurnPreview, WebCommand } from '@omnioperator/wb-contracts';
import { useEffect, useState } from 'react';
import type { Request } from './channel.js';

type Query = Extract<WebCommand, { action: 'turnPreview' }>;
export function useTurnPreview(request: Request, query: Query | undefined, scope: string) {
  const [last, setLast] = useState<{
    key: string;
    selection: string;
    result: TurnPreview | null;
    invalid?: boolean;
  }>();
  const [attempt, retry] = useState(0);
  const payload = query && JSON.stringify(query);
  const key = JSON.stringify([scope, payload, attempt]);
  const selection = JSON.stringify([scope, query?.text, query?.binding]);
  useEffect(() => {
    if (!payload) {
      setLast(undefined);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void request<TurnPreview>(JSON.parse(payload), controller.signal).then(
        (result) => {
          if (!controller.signal.aborted) setLast({ key, selection, result });
        },
        (error: unknown) => {
          if (!controller.signal.aborted)
            setLast({
              key,
              selection,
              result: null,
              invalid: error instanceof Error && error.message === 'INVALID',
            });
        },
      );
    }, 180);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [key, selection, payload, request]);
  const result = last?.key === key ? last.result : undefined;
  // While Super and Work switch, keep the same disclosure and its open
  // state. Only the response for this exact mode can enable submission.
  return {
    view: result,
    invalid: last?.key === key && last.invalid,
    layout: last?.selection === selection ? last.result : undefined,
    pending: !!query && result === undefined,
    retry: () => retry((n) => n + 1),
  };
}

export function Preview({
  view,
  switchToSuper,
  openBudget,
  en,
  automatic,
  pending,
}: {
  view: TurnPreview | undefined;
  switchToSuper: (() => void) | undefined;
  openBudget: (() => void) | undefined;
  en: boolean;
  automatic: boolean;
  pending: boolean;
}) {
  if (!view)
    return (
      <details className="turn-preview" aria-busy="true">
        <summary>
          <strong>{en ? 'Scope' : '执行范围'}</strong>
          <span>{en ? 'Checking…' : '核对中…'}</span>
        </summary>
      </details>
    );
  const inspect = view.kind === 'inspect';
  const problems = {
    none: '',
    scope: inspect
      ? en
        ? 'Use /inspect followed by an indexed text file.'
        : '只读调查请指定已索引的文本文件，例如「只读分析 index.js 解释入口」。'
      : en
        ? 'Requested file is outside the approved scope.'
        : '我现在无法修改这个文件。请确认文件名和所在项目。',
    budget:
      view.tools > view.available
        ? en
          ? 'Too few tools for all targets. Split the task.'
          : '这次要改的内容太多。你希望先改哪一部分？'
        : en
          ? 'Check the remaining project tokens and cost in Settings → Budget center.'
          : '项目剩余额度不足。请在「设置 → 预算中心」查看 Token 和费用。',
    limit: en
      ? 'This request exceeds the current limits. For long messages, increase the context window or shorten the request.'
      : '输入超过本轮容量。长消息可以调大上下文或缩短需求后发送。',
    ambiguous: en
      ? 'Which files and how many lines do you want?'
      : '文件或行数要求有冲突。你希望修改哪个文件，需要多少行？',
    coverage: en ? 'This check misses a requested file.' : '当前检查没有覆盖全部指定文件。',
    environment: en ? 'Check the execution environment and model.' : '我暂时无法开始修改，消息已保留。',
    superRequired: switchToSuper
      ? en
        ? 'This project requires Super for independent review. Your draft will stay here.'
        : '项目要求独立评审，需要使用 Super。切换后会保留草稿。'
      : en
        ? 'This project requires independent review. Start a new Super conversation. Your draft is still here.'
        : '项目要求独立评审。请新建 Super 会话，当前草稿已保留。',
    model: en ? 'Check the selected model.' : '当前模型暂不可用，可以换一个模型继续。',
    stale: en ? 'The project or selection changed. Rescan or refresh.' : '项目内容有变化，请重试。',
    exists: en
      ? 'This file exists. Edit it or use a different name?'
      : '同名文件已存在。你想修改现有文件，还是换个名字新建？',
  };
  const changeBudget = view.issue === 'budget' && view.tools <= view.available && openBudget && (
    <button type="button" className="outline" onClick={openBudget}>
      {en ? 'Open budget center' : '打开预算中心'}
    </button>
  );
  if (!inspect && view.issue !== 'none')
    return (
      <p role="status" className="build-preflight warning">
        <span>{problems[view.issue]}</span>
        {view.issue === 'superRequired' && switchToSuper && (
          <button type="button" className="outline" disabled={pending} onClick={switchToSuper}>
            {en ? 'Switch to Super' : '切换到 Super'}
          </button>
        )}
        {changeBudget}
      </p>
    );
  const target = view.required.length ? view.required : inspect ? view.files : view.writable;
  const check = {
    none: en ? 'No execution' : '不执行程序',
    file: (en ? 'File check ' : '单文件检查 ') + view.covered.join('、'),
    suite: en ? 'Configured suite' : '配置的检查套件',
    service: en ? 'Service check' : '服务检查',
    terminal: en ? 'Terminal check' : '终端检查',
  };
  return (
    <details className={'turn-preview' + (view.issue === 'none' ? '' : ' problem')} aria-busy={pending}>
      <summary>
        <strong>{inspect ? (en ? 'Read only' : '只读调查') : en ? 'Scope' : '执行范围'}</strong>
        <span>{problems[view.issue] || target.join('、')}</span>
        <small>
          {pending
            ? en
              ? 'Checking…'
              : '核对中…'
            : inspect
              ? en
                ? '1 model call'
                : '1 次模型请求'
              : (en ? 'Tools ' : '工具 ') + view.tools + ' / ' + view.available}
        </small>
      </summary>
      <div>
        {changeBudget}
        <p>
          {en ? 'Read' : '读取'} · {view.files.join('、') || '—'}
        </p>
        <p>
          {en ? 'Edit' : '修改'} · {view.writable.join('、') || (en ? 'None' : '无')}
        </p>
        <p>
          {
            {
              snapshot: en ? 'Project snapshot' : '项目快照',
              container: en ? 'Container' : '隔离容器',
              bridge: en ? 'Isolation bridge' : '隔离桥接',
              unavailable: en ? 'Unavailable' : '不可用',
            }[view.environment]
          }{' '}
          · {check[view.check]}
        </p>
        <p>
          {en ? 'Reservation' : '预留'} {view.tokens.toLocaleString()} Token ·{' '}
          {automatic
            ? en
              ? 'Automatic approval within scope'
              : '范围内自动审批'
            : en
              ? 'Ask first'
              : '逐次审批'}
        </p>
      </div>
    </details>
  );
}

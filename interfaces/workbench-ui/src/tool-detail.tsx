import { useHost } from './host.js';
import type { WorkerStep, WorkerThread } from '@omnioperator/wb-contracts';
import { useEffect, useMemo, useState } from 'react';
import { Hunk } from './change-code.js';
import { parseChange, visible } from './change-lines.js';
import { ToolButton } from './change-menu.js';
import { Counts } from './change-tree.js';
import type { Request } from './channel.js';
import { Icon } from './ui.js';

export type StepSource = Pick<
  WorkerThread,
  'project' | 'trust' | 'generation' | 'session' | 'run' | 'cursor'
>;
export type Step = WorkerThread['calls'][number];

function Copy({ value, en }: { value: string; en: boolean }) {
  const { writeText } = useHost();
  const [state, set] = useState<'ok' | 'error'>();
  useEffect(() => {
    if (!state) return;
    const timer = window.setTimeout(() => set(undefined), 1800);
    return () => clearTimeout(timer);
  }, [state]);
  const label = en ? 'Copy details' : '复制详情';
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={async () => {
        try {
          await writeText(value);
          set('ok');
        } catch {
          set('error');
        }
      }}
    >
      <Icon name={state === 'ok' ? 'check' : 'copy'} size={14} />
      {state === 'error' && (en ? 'Select to copy' : '请选中复制')}
    </button>
  );
}

function FilePatch({ step, en }: { step: WorkerStep; en: boolean }) {
  const patch = step.patch ?? '';
  const hunk = useMemo(() => parseChange(patch), [patch]);
  const [wrap, setWrap] = useState(true);
  const file = step.file ?? '';
  return (
    <div className="tool-patch">
      <div className="tool-detail-bar">
        <span>
          {step.aggregate
            ? en
              ? 'Whole turn'
              : '整轮合并差异'
            : step.created
              ? en
                ? 'Created'
                : '已创建'
              : en
                ? 'Edited'
                : '已编辑'}
        </span>
        <bdi>{visible(file, false)}</bdi>
        {hunk && <Counts {...hunk.counts} />}
        {hunk && (
          <ToolButton
            title={en ? 'Wrap lines' : '自动换行'}
            icon="wrap"
            pressed={wrap}
            click={() => setWrap(!wrap)}
          />
        )}
        <Copy value={patch} en={en} />
      </div>
      <Hunk
        change={{ file, patch, hunk }}
        attach={undefined}
        split={false}
        spaces={false}
        wrap={wrap}
        en={en}
      />
      {step.aggregate && (
        <p>
          {en
            ? 'Only the combined change for this file was saved.'
            : '仅留存了该文件整轮的改动，无法拆分到这次编辑。'}
        </p>
      )}
    </div>
  );
}

function DetailBody({
  step,
  call,
  live,
  en,
}: {
  step: WorkerStep | undefined;
  call: Step;
  live: boolean;
  en: boolean;
}) {
  const [wrap, setWrap] = useState(true);
  const file = call.file && visible(call.file, false);
  if (step?.patch) return <FilePatch step={step} en={en} />;
  if (call.name === 'other' && step?.command)
    return (
      <>
        <div className="tool-detail-bar">
          <span>{en ? 'Isolated shell command' : '隔离环境中的终端命令'}</span>
          {!step.command.endsWith('\n[truncated]') && <Copy value={step.command} en={en} />}
        </div>
        <pre dir="ltr" className="tool-command">
          {call.shell === 'powershell' ? 'PS> ' : '$ '}
          {step.command
            .split('\n')
            .map((line) => visible(line, false))
            .join('\n')}
        </pre>
        <div
          className="tool-detail-result"
          data-result={step.exit === null ? 'returned' : step.exit === 0 ? 'passed' : 'failed'}
        >
          {step.exit === null
            ? en
              ? 'No exit code'
              : '未取得退出码'
            : (en ? 'Exit code ' : '退出码 ') + step.exit}
        </div>
      </>
    );
  if (call.name === 'test') {
    const command = step?.command;
    const passed = step?.status === 'passed';
    return (
      <>
        <div className="tool-detail-bar">
          <span>
            {command?.startsWith('node --test ')
              ? en
                ? 'Regression command · unit suite result'
                : '行为测试复跑命令 · unit 整组结果'
              : en
                ? 'Test command · unit'
                : '测试命令 · unit'}
          </span>
          {command && <Copy value={command} en={en} />}
        </div>
        {command ? (
          <pre dir="ltr" className="tool-command">
            ${' '}
            {command
              .split('\n')
              .map((line) => visible(line, false))
              .join('\n')}
          </pre>
        ) : (
          <p>{en ? 'Command details unavailable.' : '未留存可展示的命令。'}</p>
        )}
        <div className="tool-detail-result" data-result={step?.status}>
          {step?.exit != null ? (
            <>
              <span>
                {en ? 'Exit code ' : '退出码 '}
                {step.exit}
              </span>
              <Icon name={passed ? 'check' : 'info'} size={14} />
              {passed ? (en ? 'Passed' : '测试通过') : en ? 'Failed' : '测试未通过'}
            </>
          ) : live ? (
            en ? (
              'Waiting for test results…'
            ) : (
              '正在等待测试结果…'
            )
          ) : en ? (
            'Test outcome unconfirmed'
          ) : (
            '本次测试结果未确认'
          )}
        </div>
      </>
    );
  }
  const source = step?.source;
  const lines = source?.split(/\r?\n/);
  if (lines?.at(-1) === '') lines.pop();
  return (
    <>
      <div className="tool-detail-bar">
        <bdi>{file || call.name}</bdi>
        {lines && (
          <span>
            {lines.length}
            {en ? ' lines' : ' 行'}
          </span>
        )}
        {!!source && (
          <ToolButton
            title={en ? 'Wrap lines' : '自动换行'}
            icon="wrap"
            pressed={wrap}
            click={() => setWrap(!wrap)}
          />
        )}
        {source != null && <Copy value={source} en={en} />}
      </div>
      {lines ? (
        lines.length ? (
          <pre className="tool-source" dir="ltr" data-wrap={wrap}>
            {Array.from(lines.entries(), ([index, line]) => (
              <span key={'line-' + index}>
                <i>{index + 1}</i>
                <bdi dir="ltr">
                  {visible(line, false)}
                  {'\n'}
                </bdi>
              </span>
            ))}
          </pre>
        ) : (
          <p>{en ? 'Empty file' : '空文件'}</p>
        )
      ) : (
        <p>
          {step?.status === 'returned'
            ? en
              ? 'Result received. Extension output is private.'
              : '工具已返回结果，扩展的原始输出不在会话中展示。'
            : live
              ? en
                ? 'Waiting for the tool result…'
                : '正在等待工具返回…'
              : call.name === 'read'
                ? en
                  ? 'No snapshot for this read.'
                  : '未留存这次读取的文件快照。'
                : call.name === 'edit'
                  ? en
                    ? 'No confirmed patch for this edit.'
                    : '这次编辑没有可核实的代码差异。'
                  : en
                    ? 'No further details were recorded.'
                    : '没有留存更多调用详情。'}
        </p>
      )}
    </>
  );
}

// Load content only for an open row. Do not associate an operation by its
// position alone, or allow a late result to cross a thread or permission change.
export function ToolDetail({
  source,
  request,
  ordinal,
  call,
  live,
  en,
}: {
  source: StepSource | undefined;
  request: Request | undefined;
  ordinal: number;
  call: Step;
  live: boolean;
  en: boolean;
}) {
  const [data, set] = useState<{ key: string; step?: WorkerStep }>();
  const key = JSON.stringify([
    source?.project,
    source?.trust,
    source?.generation,
    source?.session,
    source?.run,
    ordinal,
    call.at,
    call.file,
    call.name,
    call.shell,
  ]);
  const { session, run, project, trust, generation, cursor } = source ?? {};
  const { name, at, file } = call;
  useEffect(() => {
    if (!request || !session || !run || cursor === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    void request<WorkerStep>({ action: 'workerStep', session, run, ordinal }, signal)
      .then((step) => {
        if (signal.aborted) return;
        if (
          step.project !== project ||
          step.trust !== trust ||
          step.generation !== generation ||
          step.session !== session ||
          step.run !== run ||
          step.ordinal !== ordinal ||
          step.cursor < cursor ||
          step.name !== name ||
          step.at !== at ||
          step.file !== file
        )
          throw Error('CONFLICT');
        set({ key, step });
      })
      .catch(() => {
        if (!signal.aborted) set({ key });
      });
    return () => controller.abort();
  }, [request, session, run, project, trust, generation, cursor, ordinal, key, name, at, file]);
  if (request && source && data?.key !== key)
    return <p role="status">{en ? 'Loading details…' : '正在读取详情…'}</p>;
  if (request && source && data?.key === key && !data.step)
    return (
      <p role="status">
        {en ? 'Details unavailable. Reopen to retry.' : '暂时无法读取详情，可收起后重新展开。'}
      </p>
    );
  return <DetailBody step={data?.key === key ? data.step : undefined} call={call} live={live} en={en} />;
}

import type { WebCommand } from '@omnioperator/wb-contracts';
import { useEffect, useRef, useState } from 'react';
import { Presets, SchemaField } from './agreement-fields.js';
import { key, NotSent, type Tools } from './channel.js';
import { useReceiptHeading } from './focus.js';
import type { useOperationReceipt } from './receipt.js';
import {
  CollaborationSummary,
  type Message,
  syncMessage,
  ReferencePicker,
  readableName,
  useReferences,
} from './collaboration-summary.js';
import { Revisions } from './revisions.js';
import { Confirm, describe, Icon } from './ui.js';

type Field = {
  type: string;
  enum?: string[];
  items?: Field;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  minLength?: number;
  maxLength?: number;
  properties?: Record<string, Field>;
  required?: string[];
  pattern?: string;
};
type Action = { action: string; write: boolean; fields: [string, Field][]; required: string[] };
declare const __FORMS__: Action[];
const groups = [
  [
    '关系网络',
    'Network',
    'list graph subject propose relationship activate suspend resume close history templates',
  ],
  ['契约变更', 'Contracts', 'changes contract validate impact change vote approve publish'],
  ['依赖同步', 'Dependencies', 'dependencies dependency sync ack obligation'],
  ['协作组', 'Groups', 'membership group members integrate'],
  ['动态介入', 'Intervention', 'pending intervene'],
] as const;
const labels: Record<string, string> = {
  subject: '登记主体',
  propose: '提议关系',
  activate: '激活',
  suspend: '暂停',
  resume: '恢复',
  close: '关闭关系',
  list: '项目登记',
  relationship: '关系详情',
  graph: '关系图',
  history: '关系历史',
  templates: '模板',
  changes: '变更清单',
  change: '创建变更',
  vote: '提交意见',
  approve: '批准变更',
  publish: '发布协作契约',
  contract: '契约版本',
  validate: '验证契约',
  impact: '影响分析',
  dependency: '设定依赖',
  dependencies: '依赖状态',
  sync: '同步',
  ack: '确认消息',
  obligation: '义务',
  group: '建立协作组',
  membership: '成员详情',
  members: '修改成员',
  integrate: '联合交付',
  pending: '待介入请求',
  intervene: '设置下一次介入',
  source: '来源主体',
  target: '目标主体',
  id: '名称',
  revision: '当前修订',
  fingerprint: '影响指纹',
  version: '版本',
  kind: '类型',
  types: '关系类型',
  until: '有效期限',
  deadline: '截止时间',
  direction: '方向',
  scope: '范围',
  reason: '原因',
  decision: '决定',
  session: '会话',
  kinds: '介入方式',
  relation: '协作关系',
  assist: '辅助',
  takeover: '接管',
  integration: '集成',
  review: '审查',
  arbitration: '仲裁',
  recovery: '恢复',
  human: '人工',
  domain: '领域',
  offset: '起点',
  depth: '深度',
  final: '最终交付',
  contracts: '契约',
  topics: '主题',
  obligations: '义务',
  check: '核查',
  agreement: '契约内容',
  participants: '参与方',
  sources: '规范来源',
  provider: '提供方',
  consumer: '消费方',
  shared: '共同义务',
  events: '事件',
  lifecycle: '生命周期',
  checks: '验证项',
  migration: '迁移方案',
  declaration: '声明指纹',
  milestones: '里程碑',
  order: '集成顺序',
  changeId: '契约变更',
  recipient: '接收方',
  topic: '主题',
  reference: '引用',
  relationshipId: '协作关系',
  author: '作者',
};
const arr = (s: string) =>
  s
    .split(/\r?\n/)
    .map((v) => v.trim())
    .filter(Boolean);
function parse(f: Field, name: string, form: FormData): unknown {
  if (f.properties) return values(Object.entries(f.properties), f.required ?? [], form, name + '.');
  if (f.type === 'array')
    return f.items?.enum ? form.getAll(name).map(String) : arr(String(form.get(name) ?? ''));
  const s = String(form.get(name) ?? '');
  if (f.type === 'boolean') return s === 'on';
  if (!s) return '';
  if (f.type === 'integer') return ['deadline', 'until'].includes(name) ? new Date(s).getTime() : Number(s);
  return s;
}
function values(fields: [string, Field][], required: string[], form: FormData, prefix = '') {
  const data: Record<string, unknown> = {};
  for (const [k, f] of fields) {
    const v = parse(f, prefix + k, form);
    if (v !== '' || required.includes(k)) data[k] = v;
  }
  return data;
}
function registryFor(action: string, k: string, prefix: string) {
  if (prefix) return;
  if (['subject', 'source', 'target', 'recipient', 'provider', 'consumer'].includes(k))
    return 'registered-subject';
  if (k === 'id' && action === 'membership') return 'registered-group';
  return;
}
function Fields({
  formId,
  fields,
  required,
  prefix = '',
  action,
  en,
  session,
  references,
}: {
  references: ReturnType<typeof useReferences>;
  formId: string;
  fields: [string, Field][];
  required: string[];
  prefix?: string;
  action: string;
  en: boolean;
  session: string;
}) {
  return (
    <>
      {fields.map(([k, f]) => {
        const options = registryFor(action, k, prefix);
        const name = prefix + k,
          must = required.includes(k);
        if (!prefix && references.names.includes(k))
          return (
            <ReferencePicker
              key={k}
              message={action === 'ack'}
              choices={references.options[k] ?? []}
              name={name}
              en={en}
              required={must}
              id={formId + 'ar-' + name}
              initial={k === 'session' ? session : ''}
              bindRevision={fields.some(([n]) => n === 'revision')}
            />
          );
        if (!prefix && (k === 'fingerprint' || (k === 'revision' && references.names.length))) return null;
        const label = en ? (k === 'id' ? 'Name' : k) : k === 'members' ? '成员' : (labels[k] ?? k);
        if (f.properties)
          return (
            <fieldset key={k}>
              <legend>{label}</legend>
              <Fields
                formId={formId}
                fields={Object.entries(f.properties)}
                prefix={name + '.'}
                action={action}
                required={f.required ?? []}
                en={en}
                session={session}
                references={references}
              />
            </fieldset>
          );
        if (f.items?.enum)
          return (
            <fieldset key={k}>
              <legend>{label}</legend>
              <div className="wrap">
                {f.items.enum.map((v) => (
                  <label key={v}>
                    <input autoComplete="off" name={name} type="checkbox" value={v} />
                    {en ? v : (labels[v] ?? v)}
                  </label>
                ))}
              </div>
            </fieldset>
          );
        if (prefix === 'agreement.' && (k === 'input' || k === 'output') && f.maxLength)
          return <SchemaField key={k} formId={formId} name={name} kind={k} limit={f.maxLength} en={en} />;
        const date = k === 'deadline' || k === 'until';
        return (
          <label key={k} htmlFor={formId + 'ar-' + name}>
            {label}
            {must && ' *'}
            {f.enum ? (
              <select autoComplete="off" id={formId + 'ar-' + name} name={name}>
                {f.enum.map((v) => (
                  <option key={v} value={v}>
                    {en ? v : (labels[v] ?? v)}
                  </option>
                ))}
              </select>
            ) : f.type === 'array' ? (
              <textarea
                autoComplete="off"
                id={formId + 'ar-' + name}
                name={name}
                placeholder={en ? 'One entry per line' : '每行一项'}
                required={!!f.minItems}
              />
            ) : f.type === 'boolean' ? (
              <input autoComplete="off" id={formId + 'ar-' + name} name={name} type="checkbox" />
            ) : (
              <input
                autoComplete="off"
                type={date ? 'datetime-local' : f.type === 'integer' ? 'number' : 'text'}
                defaultValue={
                  k === 'session'
                    ? session
                    : k === 'offset'
                      ? 0
                      : k === 'depth'
                        ? 4
                        : k === 'revision' && prefix
                          ? 1
                          : undefined
                }
                id={formId + 'ar-' + name}
                name={name}
                list={options && formId + options}
                min={f.minimum}
                max={f.maximum}
                minLength={f.minLength}
                maxLength={f.maxLength}
                pattern={f.pattern}
                required={must && f.minLength !== 0}
              />
            )}
          </label>
        );
      })}
    </>
  );
}
export type GraphRequest = Extract<WebCommand, { action: 'ar.graph' }>;
function GraphPaths({
  value,
  query,
  en,
  load,
}: {
  value: unknown;
  query: GraphRequest | undefined;
  en: boolean;
  load: (q: GraphRequest) => void;
}) {
  const [text, search] = useState('');
  const [at, move] = useState(0);
  const [details, expand] = useState(false);
  if (!value || typeof value !== 'object' || !('paths' in value) || !Array.isArray(value.paths))
    return <p role="alert">{en ? 'Graph data unavailable' : '关系路径不可用'}</p>;
  const paths = value.paths.filter(
    (r: unknown): r is string[] =>
      Array.isArray(r) && r.length > 0 && r.every((id) => typeof id === 'string'),
  );
  const full = 'complete' in value && value.complete === true && paths.length === value.paths.length;
  const more = 'more' in value && value.more === true;
  const filtered = paths.filter((row: string[]) =>
    row.some((id) => readableName(id, en).toLowerCase().includes(text.trim().toLowerCase())),
  );
  const visible = filtered.slice(at, at + 12);
  return (
    <section className="lineage">
      <h4>
        {query
          ? en
            ? 'Reachable paths · both directions'
            : '可达路径 · 双向遍历'
          : en
            ? 'Impact paths · downstream'
            : '影响路径 · 下游'}
      </h4>
      {query && (
        <div className="bar range-nav">
          <small className="break">
            {readableName(query.subject, en)} · {en ? 'Depth' : '深度'} {query.depth} ·{' '}
            {paths.length ? query.offset + 1 : 0}–{query.offset + paths.length}
          </small>
          {query.offset > 0 && (
            <button type="button" onClick={() => load({ ...query, offset: Math.max(0, query.offset - 64) })}>
              {en ? 'Previous batch' : '上一批路径'}
            </button>
          )}
          {more && paths.length > 0 && (
            <button type="button" onClick={() => load({ ...query, offset: query.offset + paths.length })}>
              {en ? 'Next batch' : '下一批路径'}
            </button>
          )}
        </div>
      )}
      {(!full || more || !!query?.offset) && (
        <p className="warning">
          {more || (query?.offset && full)
            ? en
              ? 'Partial view. Each batch is a separate query.'
              : '只显示当前批次，每批均为独立查询。'
            : en
              ? 'Incomplete analysis. Check the depth or scope.'
              : '分析未完整，请检查深度或范围。'}
        </p>
      )}
      {paths.length > 12 && (
        <div className="bar range-nav">
          <input
            autoComplete="off"
            type="search"
            aria-label="Filter paths"
            placeholder={en ? 'Filter these paths' : '筛选当前批次'}
            value={text}
            onChange={(e) => {
              search(e.target.value);
              move(0);
            }}
          />
          <button type="button" disabled={!at} onClick={() => move(at - 12)}>
            {en ? 'Previous paths' : '上一组路径'}
          </button>
          <small>
            {visible.length ? at + 1 : 0}–{at + visible.length} / {filtered.length}
          </small>
          <button type="button" disabled={at + 12 >= filtered.length} onClick={() => move(at + 12)}>
            {en ? 'Next paths' : '下一组路径'}
          </button>
        </div>
      )}
      {visible.map((row: string[]) => (
        <div className={query ? 'chain' : 'chain downstream'} key={JSON.stringify(row)}>
          {row.map((id) => (
            <span key={id}>{readableName(id, en)}</span>
          ))}
        </div>
      ))}
      {!visible.length && (
        <p className="muted">{en ? 'No paths in this selection.' : '当前范围内没有匹配路径。'}</p>
      )}
      <details onToggle={(e) => expand(e.currentTarget.open)}>
        <summary>{en ? 'Visible path details' : '当前路径详情'}</summary>
        {details && <CollaborationSummary data={{ complete: full, more, paths: visible }} en={en} />}
      </details>
    </section>
  );
}
export function Collaboration({
  formId = '',
  edits,
  tools,
  session,
  initial = 'list',
  start,
  expired,
  locate,
}: {
  formId?: string;
  edits: ReturnType<typeof useOperationReceipt>;
  start: GraphRequest | undefined;
  expired: boolean;
  locate: (cmd: GraphRequest) => void;
  tools: Tools;
  session: string;
  initial?: string;
}) {
  const { unconfirmed, checking, receipt, inspectOriginal } = edits;
  const heading = useReceiptHeading(edits.sending || checking);
  const sequence = useRef(0);
  const formRef = useRef<HTMLFormElement>(null);
  const [registryOffset, registryPage] = useState(0);
  const [missing, warn] = useState(false);
  const [graph, remember] = useState<GraphRequest>();
  const [loading, wait] = useState(false);
  const [active, change] = useState(initial),
    [output, show] = useState<unknown>(),
    [candidate, set] = useState<WebCommand>(),
    [records, update] = useState<{ items: { id: string; action: string }[]; total: number }>();
  const { request, error, lang: en } = tools;
  const [messages, storeMessages] = useState<Message[]>([]);
  const [registryError, failed] = useState(false);
  const [retry, reload] = useState(0);
  const references = useReferences(active, session, records?.items, request, en, messages);
  const form = __FORMS__.find((x) => x.action === active);
  function select(a: string) {
    sequence.current++;
    wait(false);
    remember(undefined);
    warn(false);
    change(a);
    show(undefined);
    set(undefined);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: every confirmed AR response invalidates the registry projection.
  useEffect(() => {
    let live = true;
    void request<{ value: NonNullable<typeof records> }>({ action: 'ar.list', offset: registryOffset })
      .then((x) => {
        if (live) {
          update(x.value);
          failed(false);
        }
      })
      .catch((reason) => {
        if (live) {
          failed(true);
          error(reason);
        }
      });
    return () => {
      live = false;
    };
  }, [request, error, output, registryOffset, receipt, retry]);
  // The parent remounts this view for each location. History can re-read only ar.graph.
  // biome-ignore lint/correctness/useExhaustiveDependencies: changing tabs or editing a query must not replay it.
  useEffect(() => {
    if (start?.action !== 'ar.graph') return;
    for (const [name, value] of Object.entries(start)) {
      const field = formRef.current?.elements.namedItem(name);
      if (field instanceof HTMLInputElement) field.value = String(value);
    }
    void perform(start);
    return () => {
      sequence.current++;
    };
  }, [start]);
  async function perform(cmd: WebCommand) {
    const edit = 'key' in cmd ? cmd : undefined;
    if (edit && !edits.begin()) return;
    const thisQuery = ++sequence.current;
    wait(true);
    set(undefined);
    show(undefined);
    try {
      const result = await request<{ value: unknown }>(cmd);
      if (edit) tools.refresh();
      if (cmd.action === 'ar.sync') {
        const message = syncMessage(result.value);
        if (
          message &&
          message.topic === cmd.topic &&
          message.recipient === cmd.recipient &&
          message.deadline === cmd.deadline
        )
          storeMessages((old) => [message, ...old.filter((m) => m.id !== message.id)].slice(0, 64));
      } else if (cmd.action === 'ar.ack') storeMessages((old) => old.filter((m) => m.id !== cmd.id));
      if (thisQuery === sequence.current) {
        if (cmd.action === 'ar.graph') {
          const position = formRef.current?.elements.namedItem('offset');
          if (position instanceof HTMLInputElement) position.value = String(cmd.offset);
        }
        remember(cmd.action === 'ar.graph' ? cmd : undefined);
        show(result.value ?? null);
      }
    } catch (e) {
      // A gateway error code alone cannot tell whether the host committed.
      // Only a correlated pre-dispatch refusal can release the editor here.
      if (edit && !(e instanceof NotSent)) {
        edits.track(edit);
      } else if (edit || thisQuery === sequence.current) error(e);
    } finally {
      if (edit) edits.finish();
      if (thisQuery === sequence.current) wait(false);
    }
  }
  return (
    <section className="contents arcs">
      {expired && (
        <p role="status" className="warning">
          {en ? 'This graph location has expired. Query again.' : '关系图定位已失效，请重新查询。'}
        </p>
      )}
      <h2 ref={heading} tabIndex={-1}>
        {en ? 'Advanced collaboration settings' : '高级协作设置'}
      </h2>
      {unconfirmed && (
        <div className="warning" role="status">
          <p>
            {en
              ? 'No final receipt. Check before submitting another change.'
              : '尚未取得最终回执，请先核查原操作，避免重复提交。'}
          </p>
          <b data-intent={unconfirmed.key}>
            {en ? 'Collaboration change' : (labels[unconfirmed.action.replace(/^ar\./, '')] ?? '协作变更')}
          </b>
          <button type="button" disabled={checking} onClick={() => void inspectOriginal()}>
            {en ? 'Check original operation' : '核查原操作'}
          </button>
          {receipt === 'checking' && (
            <p>
              {en
                ? 'Still unconfirmed. See Recovery for the original operation.'
                : '结果仍待确认，可在恢复中心查询原操作。'}
            </p>
          )}
        </div>
      )}
      {!unconfirmed && receipt && (
        <p role="status">
          {receipt === 'accepted'
            ? en
              ? 'Original operation accepted. Refresh the relevant record to see its result.'
              : '原操作已受理。可查询对应记录核对结果。'
            : en
              ? 'Original operation declined.'
              : '原操作已被拒绝。'}
          {receipt === 'declined' && edits.reason && ' ' + describe(edits.reason, en)}
        </p>
      )}
      <div className="bar tabs">
        {groups.map(([zh, english, actions]) => (
          <button
            type="button"
            key={zh}
            className={actions.split(' ').includes(active) ? 'active' : ''}
            onClick={() => select(actions.split(' ')[0] ?? 'list')}
          >
            {en ? english : zh}
          </button>
        ))}
      </div>
      <div className="wrap">
        {groups
          .find((g) => g[2].split(' ').includes(active))?.[2]
          .split(' ')
          .map((a) => (
            <button
              type="button"
              key={a}
              className={a === active ? 'selected' : ''}
              onClick={() => select(a)}
            >
              {en ? a : labels[a]}
            </button>
          ))}
      </div>
      <div className="split">
        <article>
          {form && (
            <form
              autoComplete="off"
              className="fields"
              ref={formRef}
              key={active}
              onFocus={(e) => {
                // WebKit can leave a newly focused input below a long receipt
                // until after typing has started. Scroll only as far as needed.
                if (e.target.matches(':focus-visible'))
                  e.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              }}
              onClickCapture={(e) => {
                if (e.target instanceof Element && e.target.closest('button[type=button]')) set(undefined);
              }}
              onPaste={() => {
                warn(false);
                set(undefined);
              }}
              onChange={() => {
                warn(false);
                set(undefined);
                if (!form.write) {
                  sequence.current++;
                  wait(false);
                  show(undefined);
                }
              }}
              onSubmit={(e) => {
                e.preventDefault();
                if (references.busy || references.failed) return;
                const entries = new FormData(e.currentTarget);
                if (active === 'ack' && !entries.get('id')) {
                  warn(true);
                  return;
                }
                if (active === 'propose' && !entries.has('types')) {
                  warn(true);
                  e.currentTarget.querySelector<HTMLInputElement>('[name=types]')?.focus();
                  return;
                }
                const data = values(form.fields, form.required, entries);
                const cmd = {
                  action: 'ar.' + active,
                  ...(form.write ? { key: key() } : {}),
                  ...data,
                } as WebCommand;
                if (form.write) {
                  if (!edits.busy) set(cmd);
                } else if (cmd.action === 'ar.graph') locate(cmd);
                else void perform(cmd);
              }}
            >
              <h3>{en ? active : labels[active]}</h3>
              {active === 'intervene' && (
                <p className="warning">
                  {en
                    ? 'Applies to the next eligible two-worker Super request only. Clear choices to withdraw.'
                    : '仅影响下一次由两个工作会话协作的 Super 任务。取消全部勾选并留空协作方可撤销安排。'}
                </p>
              )}
              {active === 'publish' && (
                <p>
                  {en
                    ? 'This changes the project contract only.'
                    : '仅更新本项目协作契约版本，不涉及 Git 远端。'}
                </p>
              )}
              {active === 'propose' && (
                <Presets
                  tools={tools}
                  apply={(types) => {
                    for (const field of formRef.current?.querySelectorAll<HTMLInputElement>('[name=types]') ??
                      [])
                      field.checked = types.includes(field.value);
                    warn(false);
                    set(undefined);
                  }}
                />
              )}
              {missing && (
                <p role="alert">
                  {active === 'ack'
                    ? en
                      ? 'Choose a message or use the original receipt.'
                      : '请选择消息或使用原回执。'
                    : en
                      ? 'Select at least one relationship type.'
                      : '请至少选择一种关系类型。'}
                </p>
              )}
              {references.failed && (
                <p role="alert">
                  {en
                    ? 'Could not load the choices. Reopen this form.'
                    : '暂时无法核对可选内容，请重新打开此项。'}
                </p>
              )}
              {references.busy && <p role="status">{en ? 'Loading choices…' : '正在读取可选内容…'}</p>}
              <Fields
                formId={formId}
                fields={form.fields}
                action={active}
                required={form.required}
                en={en}
                session={session}
                references={references}
              />
              {['subject', 'group'].map((kind) => (
                <datalist id={formId + 'registered-' + kind} key={kind}>
                  {records?.items
                    .filter((r) => r.action === kind)
                    .map((r) => (
                      <option key={r.id} value={r.id} />
                    ))}
                </datalist>
              ))}
              <footer>
                <button
                  type="submit"
                  disabled={
                    references.busy ||
                    references.failed ||
                    (form.write && (!tools.allow('collab') || loading || edits.busy))
                  }
                  className="primary"
                >
                  {form.write ? (en ? 'Review' : '核对变更') : en ? 'Query' : '查询'}
                </button>
              </footer>
            </form>
          )}
          {candidate && (
            <Confirm
              title={en ? active : (labels[active] ?? active)}
              label={en ? 'Confirm change' : '确认变更'}
              primary
              run={() => perform(candidate)}
            >
              {candidate.action === 'ar.ack' &&
              !references.options['id']?.some((row) => row.value === candidate.id) ? (
                <p>
                  {en
                    ? 'Acknowledge the message from the imported receipt? Verify its topic and recipient in the original. This does not accept any work.'
                    : '确认已收到导入回执对应的消息吗？请先核对原件中的主题和接收方。确认收到消息不会验收任务。'}
                </p>
              ) : (
                <CollaborationSummary data={candidate} en={en} options={references.options} />
              )}
            </Confirm>
          )}
          {loading && <p role="status">{en ? 'Checking…' : '正在核对…'}</p>}
          {output !== undefined && (
            <div aria-live="polite" className="record">
              <h3>{en ? 'Result' : '操作结果'}</h3>
              {active === 'list' ? (
                <p>
                  {en
                    ? 'See the project registry for the available records.'
                    : '请在项目登记中查看协作方和协作关系。'}
                </p>
              ) : active === 'graph' || active === 'impact' ? (
                <GraphPaths value={output} query={graph} en={en} load={locate} />
              ) : active === 'changes' || active === 'history' ? (
                <Revisions value={output} en={en} changes={active === 'changes'} />
              ) : (
                <CollaborationSummary data={output} en={en} options={references.options} />
              )}
            </div>
          )}
        </article>
        <aside>
          <h3 data-first-entry={records?.items[0]?.id}>
            {en ? 'Project registry' : '项目登记'} · {records?.total ?? '—'}
          </h3>
          {registryError && (
            <p role="alert">
              {en ? 'Could not update the registry.' : '项目登记更新失败。'}{' '}
              <button type="button" onClick={() => reload((n) => n + 1)}>
                {en ? 'Retry' : '重试'}
              </button>
            </p>
          )}
          {records && records.total > 64 && (
            <div className="bar range-nav">
              <button
                type="button"
                disabled={!registryOffset}
                onClick={() => {
                  set(undefined);
                  update(undefined);
                  registryPage(registryOffset - 64);
                }}
              >
                {en ? 'Previous records' : '上一页登记'}
              </button>
              <small>
                {registryOffset + 1}–{registryOffset + records.items.length}
              </small>
              <button
                type="button"
                disabled={registryOffset + 64 >= records.total}
                onClick={() => {
                  set(undefined);
                  update(undefined);
                  registryPage(registryOffset + 64);
                }}
              >
                {en ? 'Next records' : '下一页登记'}
              </button>
            </div>
          )}
          {records?.items
            .filter((r) => ['subject', 'group'].includes(r.action))
            .map((r) => (
              <div className="record" data-entry={r.id} key={r.action + r.id}>
                <span className="bar">
                  <Icon name="arcs" />
                  {en
                    ? r.action
                    : ((
                        {
                          subject: '协作方',
                          propose: '协作关系',
                          sync: '同步消息',
                          group: '协作组',
                          change: '契约变更',
                        } as Record<string, string>
                      )[r.action] ?? '协作记录')}
                </span>
                {['subject', 'group'].includes(r.action) && <bdi>{readableName(r.id, en)}</bdi>}
              </div>
            ))}
          {records &&
            ['propose', 'change', 'sync'].map((kind) => {
              const entries = records.items.filter((r) => r.action === kind);
              return entries.length ? (
                <div className="record" data-kind={kind} key={kind}>
                  {en
                    ? (
                        { propose: 'Relationships', change: 'Contract changes', sync: 'Messages' } as Record<
                          string,
                          string
                        >
                      )[kind]
                    : (
                        { propose: '协作关系', change: '契约变更', sync: '同步消息' } as Record<
                          string,
                          string
                        >
                      )[kind]}{' '}
                  · {entries.length}
                  <button
                    type="button"
                    onClick={() =>
                      select(kind === 'propose' ? 'relationship' : kind === 'change' ? 'changes' : 'ack')
                    }
                  >
                    {kind === 'sync' ? (en ? 'Check message' : '核对消息') : en ? 'View' : '查看'}
                  </button>
                </div>
              ) : null;
            })}
          {records && !records.total && (
            <p className="muted">
              {en
                ? 'Register a subject before proposing relationships.'
                : '登记主体后即可建立关系，协作范围由项目授权决定。'}
            </p>
          )}
        </aside>
      </div>
    </section>
  );
}

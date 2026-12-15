import type { WebCommand } from '@omnioperator/wb-contracts';
import { useEffect, useRef, useState } from 'react';
import { key, type Tools } from './channel.js';
import { Confirm, Detail, Icon } from './ui.js';
import { Revisions } from './revisions.js';
import { Presets, SchemaField } from './agreement-fields.js';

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
  id: '编号',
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
  relation: '关系编号',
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
  changeId: '变更编号',
  recipient: '接收方',
  topic: '主题',
  reference: '引用',
  relationshipId: '关系编号',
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
  if (['relation', 'relationship'].includes(k)) return 'registered-propose';
  if (k === 'change') return 'registered-change';
  if (k !== 'id') return;
  if (['history', 'relationship', 'activate', 'suspend', 'resume', 'close'].includes(action))
    return 'registered-propose';
  if (action === 'membership') return 'registered-group';
  if (action === 'ack') return 'registered-sync';
  if (action === 'publish' || action === 'approve') return 'registered-change';
  return;
}
function Fields({
  fields,
  required,
  prefix = '',
  action,
  en,
  session,
}: {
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
        const name = prefix + k,
          must = required.includes(k);
        const label = en ? k : k === 'members' ? '成员' : (labels[k] ?? k);
        if (f.properties)
          return (
            <fieldset key={k}>
              <legend>{label}</legend>
              <Fields
                fields={Object.entries(f.properties)}
                prefix={name + '.'}
                action={action}
                required={f.required ?? []}
                en={en}
                session={session}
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
                    <input name={name} type="checkbox" value={v} />
                    {en ? v : (labels[v] ?? v)}
                  </label>
                ))}
              </div>
            </fieldset>
          );
        if (prefix === 'agreement.' && (k === 'input' || k === 'output') && f.maxLength)
          return <SchemaField key={k} name={name} kind={k} limit={f.maxLength} en={en} />;
        const date = k === 'deadline' || k === 'until';
        return (
          <label key={k} htmlFor={'ar-' + name}>
            {label}
            {must && ' *'}
            {f.enum ? (
              <select id={'ar-' + name} name={name}>
                {f.enum.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            ) : f.type === 'array' ? (
              <textarea
                id={'ar-' + name}
                name={name}
                placeholder={en ? 'One entry per line' : '每行一项'}
                required={!!f.minItems}
              />
            ) : f.type === 'boolean' ? (
              <input id={'ar-' + name} name={name} type="checkbox" />
            ) : (
              <input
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
                id={'ar-' + name}
                name={name}
                list={registryFor(action, k, prefix)}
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
    row.some((id) => id.toLowerCase().includes(text.trim().toLowerCase())),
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
            {query.subject} · {en ? 'Depth' : '深度'} {query.depth} · {paths.length ? query.offset + 1 : 0}–
            {query.offset + paths.length}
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
            <span key={id}>{id}</span>
          ))}
        </div>
      ))}
      {!visible.length && (
        <p className="muted">{en ? 'No paths in this selection.' : '当前范围内没有匹配路径。'}</p>
      )}
      <details onToggle={(e) => expand(e.currentTarget.open)}>
        <summary>{en ? 'Visible path details' : '当前路径详情'}</summary>
        {details && <Detail data={{ complete: full, more, paths: visible }} />}
      </details>
    </section>
  );
}
// The collaboration and intervention tabs share one in-flight edit. The
// containing project view is discarded when the binding is lost or changed.
export function useCollaborationReceipt(tools: Tools) {
  const { request, error } = tools;
  // Preserve only the operation reference in this authorized view. An
  // interrupted response must never lead to another signed edit.
  const [unconfirmed, track] = useState<{ action: string; key: string }>();
  const [checking, check] = useState(false);
  const [receipt, report] = useState<'accepted' | 'declined' | 'checking'>();
  const writing = useRef(false);
  const [sending, send] = useState(false);
  const looking = useRef(false);
  function begin() {
    if (writing.current || unconfirmed) return false;
    writing.current = true;
    send(true);
    report(undefined);
    return true;
  }
  function finish() {
    writing.current = false;
    send(false);
  }
  async function inspectOriginal() {
    if (!unconfirmed || looking.current) return;
    looking.current = true;
    check(true);
    try {
      const { intent } = await request<{
        intent: { key: string; action: string; state: 'accepted' | 'declined' | 'checking' } | null;
      }>({ action: 'lookup', intent: unconfirmed.key });
      if (
        !intent ||
        intent.key !== unconfirmed.key ||
        intent.action !== unconfirmed.action ||
        (intent.state !== 'accepted' && intent.state !== 'declined')
      ) {
        report('checking');
        return;
      }
      track(undefined);
      report(intent.state);
      tools.refresh();
    } catch (e) {
      error(e);
    } finally {
      looking.current = false;
      check(false);
    }
  }
  return {
    unconfirmed,
    checking,
    receipt,
    inspectOriginal,
    begin,
    finish,
    track,
    busy: sending || !!unconfirmed,
  };
}
export function Collaboration({
  edits,
  tools,
  session,
  initial = 'list',
  start,
  expired,
  locate,
}: {
  edits: ReturnType<typeof useCollaborationReceipt>;
  start: GraphRequest | undefined;
  expired: boolean;
  locate: (cmd: GraphRequest) => void;
  tools: Tools;
  session: string;
  initial?: string;
}) {
  const { unconfirmed, checking, receipt, inspectOriginal } = edits;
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
    update(undefined);
    void request<{ value: NonNullable<typeof records> }>({ action: 'ar.list', offset: registryOffset })
      .then((x) => {
        if (live) update(x.value);
      })
      .catch(error);
    return () => {
      live = false;
    };
  }, [request, error, output, registryOffset]);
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
    const edit = 'key' in cmd ? { key: cmd.key, action: cmd.action } : undefined;
    if (edit && !edits.begin()) return;
    const thisQuery = ++sequence.current;
    wait(true);
    set(undefined);
    show(undefined);
    try {
      const result = await request<{ value: unknown }>(cmd);
      if (edit) tools.refresh();
      if (thisQuery === sequence.current) {
        if (cmd.action === 'ar.graph') {
          const position = formRef.current?.elements.namedItem('offset');
          if (position instanceof HTMLInputElement) position.value = String(cmd.offset);
        }
        remember(cmd.action === 'ar.graph' ? cmd : undefined);
        show(result.value ?? null);
      }
    } catch (e) {
      if (
        edit &&
        !(
          e instanceof Error &&
          ['INVALID', 'DENIED', 'CONFLICT', 'BUDGET', 'APPROVAL', 'LOCKED', 'VERSION'].includes(e.message)
        )
      ) {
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
      <h2>ARCS · {en ? 'Collaboration' : '协作网络'}</h2>
      {unconfirmed && (
        <div className="warning" role="status">
          <p>
            {en
              ? 'No final receipt. Check before submitting another change.'
              : '尚未取得最终回执，请先核查原操作，避免重复提交。'}
          </p>
          <code>
            {unconfirmed.action} · {unconfirmed.key}
          </code>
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
              className="fields"
              ref={formRef}
              key={active}
              onClickCapture={(e) => {
                if (e.target instanceof Element && e.target.closest('button[type=button]')) set(undefined);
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
                const entries = new FormData(e.currentTarget);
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
                    ? 'Applies to the next eligible two-worker build only. Clear choices to withdraw.'
                    : '仅适用于下一次符合条件的双 Worker 构建。取消全部勾选且留空主体可撤销请求。'}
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
                  {en ? 'Select at least one relationship type.' : '请至少选择一种关系类型。'}
                </p>
              )}
              <Fields
                fields={form.fields}
                action={active}
                required={form.required}
                en={en}
                session={session}
              />
              {['subject', 'propose', 'change', 'group', 'sync'].map((kind) => (
                <datalist id={'registered-' + kind} key={kind}>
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
                  disabled={form.write && (!tools.allow('collab') || loading || edits.busy)}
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
              <Detail data={candidate} />
            </Confirm>
          )}
          {loading && <p role="status">{en ? 'Checking…' : '正在核对…'}</p>}
          {output !== undefined && (
            <div aria-live="polite" className="record">
              <h3>{en ? 'Result' : '操作结果'}</h3>
              {active === 'graph' || active === 'impact' ? (
                <GraphPaths value={output} query={graph} en={en} load={locate} />
              ) : active === 'changes' || active === 'history' ? (
                <Revisions value={output} en={en} changes={active === 'changes'} />
              ) : (
                <Detail data={output} />
              )}
            </div>
          )}
        </article>
        <aside>
          <h3>
            {en ? 'Project registry' : '项目登记'} · {records?.total ?? '—'}
          </h3>
          {records && records.total > 64 && (
            <div className="bar range-nav">
              <button
                type="button"
                disabled={!registryOffset}
                onClick={() => registryPage(registryOffset - 64)}
              >
                {en ? 'Previous records' : '上一页登记'}
              </button>
              <small>
                {registryOffset + 1}–{registryOffset + records.items.length}
              </small>
              <button
                type="button"
                disabled={registryOffset + 64 >= records.total}
                onClick={() => registryPage(registryOffset + 64)}
              >
                {en ? 'Next records' : '下一页登记'}
              </button>
            </div>
          )}
          {records?.items.map((r) => (
            <div className="record" key={r.action + r.id}>
              <span className="bar">
                <Icon name="arcs" />
                {en ? r.action : labels[r.action]}
              </span>
              <code className="mono">{r.id}</code>
            </div>
          ))}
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

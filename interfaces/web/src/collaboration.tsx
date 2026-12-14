import type { WebCommand } from '@omnioperator/wb-contracts';
import { useEffect, useState } from 'react';
import { key, type Tools } from './channel.js';
import { Confirm, Detail, Icon } from './ui.js';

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
function Fields({
  fields,
  required,
  prefix = '',
  en,
  session,
}: {
  fields: [string, Field][];
  required: string[];
  prefix?: string;
  en: boolean;
  session: string;
}) {
  return (
    <>
      {fields.map(([k, f]) => {
        const name = prefix + k,
          must = required.includes(k);
        const label = en ? k : (labels[k] ?? k);
        if (f.properties)
          return (
            <fieldset key={k}>
              <legend>{label}</legend>
              <Fields
                fields={Object.entries(f.properties)}
                prefix={name + '.'}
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
function GraphPaths({ value, en }: { value: unknown; en: boolean }) {
  if (!value || typeof value !== 'object' || !('paths' in value) || !Array.isArray(value.paths)) return null;
  const paths = value.paths.filter(
    (row): row is string[] => Array.isArray(row) && row.every((id) => typeof id === 'string'),
  );
  return (
    <section className="lineage">
      <h4>{en ? 'Reachable paths · both directions' : '可达路径 · 双向遍历'}</h4>
      {paths.map((path) => (
        <div className="chain" key={JSON.stringify(path)}>
          {path.map((id) => (
            <span key={id}>{id}</span>
          ))}
        </div>
      ))}
      {'complete' in value && value.complete !== true && (
        <p className="warning">
          {en ? 'Partial results. Check depth and offset.' : '结果不完整，请调整深度或分页起点。'}
        </p>
      )}
    </section>
  );
}
export function Collaboration({
  tools,
  session,
  initial = 'list',
}: {
  tools: Tools;
  session: string;
  initial?: string;
}) {
  const [active, change] = useState(initial),
    [output, show] = useState<unknown>(),
    [candidate, set] = useState<WebCommand>(),
    [records, update] = useState<{ items: { id: string; action: string }[]; total: number }>();
  const { request, error, lang: en } = tools;
  const form = __FORMS__.find((x) => x.action === active);
  function select(a: string) {
    change(a);
    show(undefined);
    set(undefined);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: every confirmed AR response invalidates the registry projection.
  useEffect(() => {
    let live = true;
    void request<{ value: NonNullable<typeof records> }>({ action: 'ar.list', offset: 0 })
      .then((x) => {
        if (live) update(x.value);
      })
      .catch(error);
    return () => {
      live = false;
    };
  }, [request, error, output]);
  async function perform(cmd: WebCommand) {
    try {
      const result = await request<{ value: unknown }>(cmd);
      show(result.value ?? null);
      tools.refresh();
    } catch (e) {
      error(e);
    }
    set(undefined);
  }
  return (
    <section className="contents arcs">
      <h2>ARCS · {en ? 'Collaboration' : '协作网络'}</h2>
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
              key={active}
              onChange={() => set(undefined)}
              onSubmit={(e) => {
                e.preventDefault();
                const data = values(form.fields, form.required, new FormData(e.currentTarget));
                const cmd = {
                  action: 'ar.' + active,
                  ...(form.write ? { key: key() } : {}),
                  ...data,
                } as WebCommand;
                if (form.write) set(cmd);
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
              <Fields fields={form.fields} required={form.required} en={en} session={session} />
              <footer>
                <button type="submit" disabled={form.write && !tools.allow('collab')} className="primary">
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
          {output !== undefined && (
            <div aria-live="polite" className="record">
              <h3>{en ? 'Result' : '操作结果'}</h3>
              {active === 'graph' || active === 'impact' ? (
                <>
                  <GraphPaths value={output} en={en} />
                  <details>
                    <summary>{en ? 'Details' : '查询详情'}</summary>
                    <Detail data={output} />
                  </details>
                </>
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
          {records?.items.map((r) => (
            <div className="record" key={r.action + r.id}>
              <span className="bar">
                <Icon name="arcs" />
                {en ? r.action : labels[r.action]}
              </span>
              <code className="mono">{r.id}</code>
            </div>
          ))}
          {!records?.total && (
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

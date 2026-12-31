import type { BudgetCenter, ModelScope } from '@omnioperator/wb-contracts';
import { useEffect, useState } from 'react';
import { key, type Snapshot } from './channel.js';
import { Field, type SettingsProps, type SettingsSection } from './settings-shared.js';
import { describe } from './ui.js';

function DispatchSettings({
  en,
  request,
  preferences,
  refresh,
}: Pick<SettingsProps, 'en' | 'request' | 'preferences' | 'refresh'>) {
  const [view, setView] = useState<BudgetCenter>();
  const [problem, warn] = useState('');
  const [saved, confirm] = useState(false);
  const [busy, work] = useState(false);
  useEffect(() => {
    if (view || problem) return;
    let open = true;
    void request<BudgetCenter>({ action: 'budgetCenter' }).then(
      (data) => {
        if (open) setView(data);
      },
      () => {
        if (open) warn('UNAVAILABLE');
      },
    );
    return () => {
      open = false;
    };
  }, [request, view, problem]);
  async function save(form: HTMLFormElement) {
    if (!view || busy || preferences.busy) return;
    const data = new FormData(form);
    const policy = {
      workers: Number(data.get('workers')),
      subagents: Number(data.get('subagents')),
      requests: view.policy.requests,
      ask: data.has('ask'),
    };
    work(true);
    warn('');
    confirm(false);
    try {
      const receipt = await preferences.write({
        action: 'setBudgetPolicy',
        key: key(),
        revision: view.policy.revision,
        ...policy,
      });
      const latest = await request<BudgetCenter>({ action: 'budgetCenter' });
      if (
        latest.policy.revision !== receipt.revision ||
        latest.policy.revision !== view.policy.revision + 1 ||
        Object.entries(policy).some(([key, value]) => latest.policy[key as keyof typeof policy] !== value)
      )
        throw Error('CONFLICT');
      setView(latest);
      confirm(true);
      refresh();
    } catch (e) {
      warn(e instanceof Error ? e.message : 'REVIEW');
    } finally {
      work(false);
    }
  }
  const lock = preferences.busy || busy || !!problem;
  return (
    <form
      className="settings-card settings-fields"
      autoComplete="off"
      key={view?.policy.revision}
      onSubmit={(e) => {
        e.preventDefault();
        void save(e.currentTarget);
      }}
      onChange={() => confirm(false)}
    >
      <h3>{en ? 'Dispatch limits' : '调度预算'}</h3>
      {view ? (
        <>
          <div className="budget-fields">
            {(
              [
                [
                  'workers',
                  en ? 'Workers per Main' : 'Main 并发 Worker',
                  1,
                  view.maxTeamSize,
                  en ? 'Independent modules only' : '可同时开发的独立模块数',
                ],
                [
                  'subagents',
                  en ? 'Subagents per Worker' : '每个 Worker 并发子代理',
                  0,
                  view.maxTeamSize,
                  en ? 'Set to 0 to disable' : '设为 0 可关闭子代理',
                ],
              ] as const
            ).map(([name, label, min, max, hint]) => (
              <Field key={name} label={label} hint={hint}>
                <div className="limit-input">
                  <input
                    type="number"
                    autoComplete="off"
                    name={name}
                    aria-label={label}
                    required
                    min={min}
                    max={max}
                    step={1}
                    defaultValue={view.policy[name]}
                    disabled={busy}
                  />
                  <span>
                    {min}–{max}
                  </span>
                </div>
              </Field>
            ))}
          </div>
          <label className="budget-toggle">
            <input
              type="checkbox"
              autoComplete="off"
              name="ask"
              defaultChecked={view.policy.ask}
              disabled={busy}
            />
            <span>
              <b>{en ? 'Let Main request more Workers for one task' : '允许 Main 申请临时增加 Worker'}</b>
              <small>
                {en
                  ? 'You decide in chat. If you decline or skip the request, Main works in batches. Spending limits stay in place.'
                  : '在会话中确认，仅当轮有效。关闭、拒绝或超时会按原上限分批执行，费用上限不变。'}
              </small>
            </span>
          </label>
          <div className="wrap">
            <button className="primary" type="submit" disabled={lock}>
              {en ? 'Save dispatch limits' : '保存调度预算'}
            </button>
            <button
              type="button"
              disabled={lock}
              onClick={(e) => {
                const form = e.currentTarget.form;
                if (!form) return;
                for (const name of ['workers', 'subagents', 'ask'] as const) {
                  const field = form.elements.namedItem(name);
                  if (field instanceof HTMLInputElement) {
                    if (name === 'ask') field.checked = view.defaults.ask;
                    else field.value = String(view.defaults[name]);
                  }
                }
                confirm(false);
              }}
            >
              {en ? 'Restore defaults' : '恢复默认值'}
            </button>
            {saved && <span role="status">{en ? 'Dispatch limits saved' : '已保存调度预算'}</span>}
          </div>
        </>
      ) : (
        !problem && <p className="muted">{en ? 'Loading…' : '正在读取…'}</p>
      )}
      {problem && (
        <div role="alert" className="settings-form-error">
          {describe(problem, en)}{' '}
          <button
            type="button"
            onClick={() => {
              warn('');
              setView(undefined);
              confirm(false);
            }}
          >
            {en ? 'Reload' : '重新读取'}
          </button>
        </div>
      )}
    </form>
  );
}

function BudgetBalances({
  en,
  usage,
  model,
}: {
  en: boolean;
  usage: NonNullable<Snapshot['usage']>;
  model: NonNullable<ModelScope['model']>;
}) {
  const format = (n: number) => n.toLocaleString(en ? 'en-US' : 'zh-CN', { maximumFractionDigits: 6 });
  const held = usage.tokens + usage.reserved + usage.unknown;
  return (
    <div className="budget-balances">
      {[
        { title: en ? 'Tokens remaining' : '剩余 Token', used: held, total: model.tokens, prefix: '' },
        {
          title: en ? 'Estimated balance' : '预计剩余费用',
          used: usage.cost / 1000000,
          total: model.cost / 1000000,
          prefix: '$',
        },
      ].map(({ title, total, used, prefix }) => {
        const unlimited = total === 0;
        const remaining = unlimited ? 0 : Math.max(0, total - used);
        return (
          <div key={title}>
            <div>
              <span>{title}</span>
              <b>{unlimited ? (en ? 'Unlimited' : '不限') : prefix + format(remaining)}</b>
            </div>
            {!unlimited && <progress aria-label={title} value={remaining} max={total} />}
            <small>
              {en ? 'Used and held ' : '已用及预留 '}
              {prefix}
              {format(used)}
              {!unlimited && ' / ' + prefix + format(total)}
            </small>
          </div>
        );
      })}
    </div>
  );
}

export function BudgetSettings({
  en,
  project,
  preferences,
  request,
  refresh,
  usage,
  open,
}: Pick<SettingsProps, 'en' | 'project' | 'preferences' | 'request' | 'refresh' | 'usage'> & {
  open: (section: SettingsSection) => void;
}) {
  const uncapped = preferences.unlimitedBudget;
  const hint = uncapped ? (en ? '0 = unlimited' : '0 = 不限') : '';
  const [model, setModel] = useState<ModelScope['model']>();
  const [busy, work] = useState(false);
  const [problem, warn] = useState('');
  const [saved, success] = useState(false);

  useEffect(() => {
    if (!preferences.enabled || model !== undefined || problem) return;
    let live = true;
    void request<ModelScope>({ action: 'modelScope' }).then(
      (scope) => {
        if (live) setModel(scope.model);
      },
      () => {
        if (live) warn('UNAVAILABLE');
      },
    );
    return () => {
      live = false;
    };
  }, [request, preferences.enabled, model, problem]);
  async function save(form: HTMLFormElement) {
    if (!model || busy) return;
    const values = new FormData(form);
    const micro = (field: string) => Math.round(Number(values.get(field)) * 1000000);
    const { tokens, cost, rate, revision } = model;
    work(true);
    warn('');
    success(false);
    try {
      await preferences.write({
        action: 'setBudget',
        key: key(),
        revision,
        previous: { tokens, cost, rate },
        tokens: Number(values.get('tokens')),
        cost: micro('cost'),
        rate: micro('rate'),
      });
      const latest = await request<ModelScope>({ action: 'modelScope' });
      setModel(latest.model);
      if (
        latest.model?.revision !== revision ||
        latest.model.tokens !== Number(values.get('tokens')) ||
        latest.model.cost !== micro('cost') ||
        latest.model.rate !== micro('rate')
      )
        throw Error('CONFLICT');
      success(true);
      refresh();
    } catch (e) {
      warn(e instanceof Error ? e.message : 'REVIEW');
    } finally {
      work(false);
    }
  }
  return (
    <div className="settings-section budget-center">
      <div className="settings-section-head">
        <div>
          <h2>{project.name}</h2>
          <p>
            {en
              ? 'Limits apply to this project. Dispatch changes apply to new requests.'
              : '仅对当前项目生效。调度设置从下一条新任务开始使用。'}
          </p>
        </div>
        <button type="button" className="outline" onClick={() => open('usage')}>
          {en ? 'View usage' : '查看用量'}
        </button>
      </div>
      {preferences.budgets && (
        <DispatchSettings en={en} preferences={preferences} request={request} refresh={refresh} />
      )}
      {model && (
        <form
          autoComplete="off"
          className="settings-card settings-fields"
          key={JSON.stringify(model)}
          onChange={() => success(false)}
          onSubmit={(e) => {
            e.preventDefault();
            void save(e.currentTarget);
          }}
        >
          <h3>{en ? 'Project budget' : '项目预算'}</h3>
          {usage && <BudgetBalances model={model} usage={usage} en={en} />}
          <p className="muted">
            {uncapped &&
              (en
                ? 'Set either limit to 0 for unlimited use. Context length applies to a single request. '
                : '两项上限都默认不限，按需填写。会话的上下文长度只影响单次请求。')}
            {en
              ? 'Usage carries over across models. Your provider still bills for usage.'
              : '切换模型会保留累计用量，实际费用以供应商账单为准。'}
          </p>
          <div className="budget-fields">
            <Field label={en ? 'Token limit' : 'Token 上限'} hint={hint}>
              <input
                autoComplete="off"
                type="number"
                required
                name="tokens"
                aria-label={en ? 'Token limit' : 'Token 上限'}
                min={uncapped ? 0 : 1}
                max={1000000000}
                defaultValue={model.tokens}
              />
            </Field>
            <Field label={en ? 'Cost limit (USD)' : '费用上限（美元）'} hint={hint}>
              <input
                autoComplete="off"
                type="number"
                required
                name="cost"
                aria-label={en ? 'Cost limit (USD)' : '费用上限（美元）'}
                min={uncapped ? 0 : 0.000001}
                step="0.000001"
                max={1000}
                defaultValue={model.cost / 1000000}
              />
            </Field>
            <Field
              label={en ? 'USD per million tokens' : '每百万 Token 费率（美元）'}
              hint={en ? 'Used for cost estimates' : '用于估算费用'}
            >
              <input
                autoComplete="off"
                type="number"
                name="rate"
                aria-label={en ? 'USD per million tokens' : '每百万 Token 费率（美元）'}
                required
                min="0.000001"
                step="0.000001"
                max={1000}
                defaultValue={model.rate / 1000000}
              />
            </Field>
          </div>
          <div className="wrap">
            <button type="submit" className="primary" disabled={busy || preferences.busy || !!problem}>
              {en ? 'Save budget' : '保存预算'}
            </button>
            {uncapped && (model.tokens > 0 || model.cost > 0) && (
              <button
                type="button"
                disabled={busy || preferences.busy || !!problem}
                onClick={(e) => {
                  const fields = e.currentTarget.form?.elements;
                  for (const name of ['tokens', 'cost']) {
                    const field = fields?.namedItem(name);
                    if (field instanceof HTMLInputElement) field.value = '0';
                  }
                  success(false);
                }}
              >
                {en ? 'Set both limits to 0' : '两项设为不限'}
              </button>
            )}
            {saved && <span role="status">{en ? 'Budget saved' : '已保存项目预算'}</span>}
          </div>
        </form>
      )}
      {!preferences.enabled && (
        <p>{en ? 'Open the local workbench to manage budgets.' : '请在本机直连工作台管理预算。'}</p>
      )}
      {model === null && (
        <p>{en ? 'Connect a model to set a project budget.' : '连接模型后可调整项目预算。'}</p>
      )}
      {problem && (
        <div role="alert" className="settings-form-error">
          {problem === 'CONFLICT'
            ? en
              ? 'A task is pending or the limits have changed. Reload once tasks finish.'
              : '项目有待处理的任务或预算已变更，请在任务结束后重新读取。'
            : describe(problem, en)}{' '}
          <button
            type="button"
            onClick={() => {
              warn('');
              setModel(undefined);
              success(false);
            }}
          >
            {en ? 'Reload' : '重新读取'}
          </button>
        </div>
      )}
    </div>
  );
}

export function UsageSettings({
  en,
  usage,
  model,
  project,
}: Pick<SettingsProps, 'en' | 'usage'> & { model: Snapshot['model']; project: () => void }) {
  return (
    <div className="settings-section">
      <h2>{en ? 'Usage & costs' : '用量与费用'}</h2>
      <p>
        {en
          ? 'Usage is read from the project ledger. Historical usage is never reset by a model change.'
          : '用量来自项目账本。更换模型不会清空历史用量。'}
      </p>
      <div className="settings-metrics">
        {[
          [en ? 'Requests' : '请求次数', usage?.requests?.toLocaleString() ?? '—'],
          [en ? 'Tokens' : 'Token 用量', usage?.tokens?.toLocaleString() ?? '—'],
          [en ? 'Reserved' : '待核销', usage?.reserved?.toLocaleString() ?? '—'],
          [en ? 'Unknown outcomes' : '结果未知', usage?.unknown?.toLocaleString() ?? '—'],
        ].map(([label, value]) => (
          <div className="settings-card metric" key={label}>
            <small>{label}</small>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      {model && usage && (
        <div className="settings-card settings-fields">
          <div className="bar wrap">
            <h3>{en ? 'Project budget' : '项目预算'}</h3>
            <span className="spacer" />
            <button type="button" className="outline" onClick={project}>
              {en ? 'Edit budget' : '调整预算'}
            </button>
          </div>
          {[
            {
              label: en ? 'Tokens including holds' : 'Token（含预留）',
              used: usage.tokens + usage.reserved + usage.unknown,
              limit: model.tokens,
            },
            {
              label: en ? 'Estimated cost (USD)' : '估算费用（美元）',
              used: usage.cost / 1000000,
              limit: model.cost / 1000000,
            },
          ].map((row) => (
            <div key={row.label}>
              <div className="bar wrap">
                <span>{row.label}</span>
                <span className="spacer" />
                <b>
                  {row.limit === 0
                    ? en
                      ? `${row.used.toLocaleString(undefined, { maximumFractionDigits: 6 })} · unlimited`
                      : `${row.used.toLocaleString(undefined, { maximumFractionDigits: 6 })} · 不限`
                    : `${row.used.toLocaleString(undefined, { maximumFractionDigits: 6 })} / ${row.limit.toLocaleString(undefined, { maximumFractionDigits: 6 })}`}
                </b>
              </div>
              {row.limit > 0 && (
                <progress aria-label={row.label} value={Math.min(row.used, row.limit)} max={row.limit} />
              )}
            </div>
          ))}
          <p className="muted">
            {en
              ? 'Unknown usage is still recorded. A zero project allowance means unlimited, while the provider controls actual billing.'
              : '未核实的用量仍会记录。项目额度为 0 表示不限，实际费用以供应商账单为准。'}
          </p>
        </div>
      )}
    </div>
  );
}

import type { ModelScope } from '@omnioperator/wb-contracts';

type Usage = ModelScope['usage'];
type Limits = Pick<NonNullable<ModelScope['model']>, 'tokens' | 'cost'>;

const count = (value: number, en: boolean) => value.toLocaleString(en ? 'en-US' : 'zh-CN');

// Split the integer before formatting so even a large ledger keeps its last microdollar.
export function usd(micros: number, en: boolean) {
  const rest = micros % 1_000_000;
  const dollars = count((micros - rest) / 1_000_000, en);
  return '$' + dollars + (rest ? '.' + String(rest).padStart(6, '0').replace(/0+$/, '') : '');
}

export function tokenMetrics(usage: Usage | undefined, en: boolean) {
  const value = (key: 'tokens' | 'reserved' | 'unknown') => (usage ? count(usage[key], en) : '—');
  return [
    [en ? 'Settled tokens' : '已结算 Token', value('tokens')],
    [en ? 'Reserved tokens' : '已预留 Token', value('reserved')],
    [en ? 'Unconfirmed tokens' : '未确认 Token', value('unknown')],
  ] as const;
}

export function totalTokens(usage: Usage) {
  return usage.tokens + usage.reserved + usage.unknown;
}

export function budgetRows(usage: Usage, model: Limits, en: boolean) {
  return [
    {
      label: en ? 'Total tokens' : 'Token 合计',
      balance: en ? 'Tokens remaining' : '剩余 Token',
      used: totalTokens(usage),
      limit: model.tokens,
      display: (value: number) => count(value, en),
    },
    {
      label: en ? 'Estimated cost (USD)' : '估算费用（美元）',
      balance: en ? 'Estimated balance' : '预计剩余费用',
      used: usage.cost,
      limit: model.cost,
      display: (value: number) => usd(value, en),
    },
  ] as const;
}

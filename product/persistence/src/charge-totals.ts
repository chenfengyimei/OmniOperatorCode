import type { ProductUsage } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';

export type Charge = {
  id: string;
  requests: number;
  tokens: number;
  cost: number;
  state: 'reserved' | 'unknown' | 'settled';
};

function amount(n: number) {
  return Number.isSafeInteger(n) && n >= 0;
}

function decode(body: unknown): Charge {
  requireThat(typeof body === 'string', 'REVIEW');
  try {
    return JSON.parse(body);
  } catch {
    throw Error('REVIEW');
  }
}

// The journal is the only durable ledger. Never trust a field name from
// disk as an accumulator key or let a malformed row credit another turn.
function apply(total: ProductUsage, id: string, item: Charge, sign: 1 | -1) {
  if (
    item?.id !== id ||
    !amount(item.requests) ||
    !amount(item.cost) ||
    !amount(item.tokens) ||
    (item.state !== 'settled' && item.state !== 'reserved' && item.state !== 'unknown')
  )
    return false;
  const field = item.state === 'settled' ? 'tokens' : item.state;
  total.requests += sign * item.requests;
  total.cost += sign * item.cost;
  total[field] += sign * item.tokens;
  return amount(total.requests) && amount(total.cost) && amount(total[field]);
}

export function chargeTotals(
  project: string,
  dataVersion: () => unknown,
  rows: () => Iterable<Record<string, unknown>>,
  previous: (id: string) => Charge | undefined,
) {
  let version: unknown;
  let totals: ProductUsage | undefined;
  function invalidate() {
    totals = undefined;
  }
  function read(): ProductUsage {
    // SQLite changes data_version for commits on other connections. Our
    // own writes are accounted for below, including reads inside a transaction.
    const current = dataVersion();
    if (!totals || version !== current) {
      invalidate();
      const next = { project, tokens: 0, requests: 0, reserved: 0, unknown: 0, cost: 0 };
      for (const row of rows()) requireThat(apply(next, String(row['id']), decode(row['body']), 1), 'REVIEW');
      totals = next;
      version = current;
    }
    return { ...totals };
  }
  function replacing(id: string) {
    if (!totals) return;
    const next = totals;
    // A failed write, bad row or overflow discards only the derived value.
    // Keep the receipt itself available for recovery and reconciliation.
    invalidate();
    const old = previous(id);
    if (old !== undefined && !apply(next, id, old, -1)) return;
    return (body?: string) => {
      if (body === undefined || apply(next, id, decode(body), 1)) totals = next;
    };
  }
  return { read, replacing, invalidate };
}

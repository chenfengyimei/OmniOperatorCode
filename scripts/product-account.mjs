// One ledger for the full phase, separate from the disposable model workspace.
import assert from 'node:assert/strict';
import { join, isAbsolute } from 'node:path';
import { lstatSync, realpathSync } from 'node:fs';
import { openJournal } from '@omnioperator/product-store';
import { go } from '@omnioperator/rt-providers';
const ceilings = { requests: 120, tokens: 1_000_000, cost: 3_000_000 };
const dimensions = Object.keys(ceilings);
function validate(item, limits) {
  for (const field of dimensions)
    assert(Number.isSafeInteger(item[field]) && item[field] > 0 && item[field] <= limits[field], 'BUDGET');
}
export function account(directory, liveModel) {
  // Only the explicit Go engineering benchmark may exceed the original phase quota.
  // Outstanding reservations and every run's approved bounds still apply.
  const limits =
    liveModel === go.model && go.model === 'deepseek-v4.1-flash'
      ? Object.fromEntries(dimensions.map((k) => [k, Number.MAX_SAFE_INTEGER]))
      : ceilings;
  assert(directory && isAbsolute(directory) && realpathSync(directory) === directory, 'DENIED');
  const stat = lstatSync(directory);
  assert(
    stat.isDirectory() &&
      (process.platform === 'win32' || (stat.uid === process.getuid() && !(stat.mode & 0o077))),
    'DENIED',
  );
  const db = openJournal(join(directory, 'product-phase6.sqlite'), 'product-phase6');
  try {
    // The first successful planning probe preceded the ledger. Never grant its allowance again.
    if (db.generation === 1)
      db.atomic(() =>
        db.put('reservation', 'planning-2026-12-13', {
          requests: 1,
          tokens: 225,
          cost: 225,
          state: 'settled',
        }),
      );
    db.need('reservation', 'planning-2026-12-13');
    function totals() {
      const used = { requests: 0, tokens: 0, cost: 0, pending: 0 };
      for (const row of db.list('reservation')) {
        validate(row, limits);
        assert(['settled', 'held'].includes(row.state), 'REVIEW');
        if (row.state === 'held') used.pending++;
        for (const field of dimensions) used[field] += row[field];
      }
      return used;
    }
    validate(totals(), limits);
    function reserve(limit) {
      validate(limit, limits);
      const id = db.id();
      return db.atomic(() => {
        const used = totals();
        for (const field of dimensions) assert(used[field] + limit[field] <= limits[field], 'BUDGET');
        db.put('reservation', id, {
          requests: limit.requests,
          tokens: limit.tokens,
          cost: limit.cost,
          state: 'held',
        });
        return id;
      });
    }
    function settle(id, usage) {
      if (usage?.unknown !== 0 || usage.reserved !== 0) return false;
      validate(usage, limits);
      return db.atomic(() => {
        const held = db.need('reservation', id);
        for (const field of dimensions) assert(usage[field] <= held[field], 'REVIEW');
        if (held.state === 'settled') {
          for (const field of dimensions) assert(held[field] === usage[field], 'CONFLICT');
          return false;
        }
        db.put('reservation', id, {
          requests: usage.requests,
          tokens: usage.tokens,
          cost: usage.cost,
          state: 'settled',
        });
        return true;
      });
    }
    return {
      totals,
      reserve,
      settle,
      close: () => {
        try {
          db.checkpoint();
        } finally {
          db.close();
        }
      },
    };
  } catch (e) {
    db.close();
    throw e;
  }
}

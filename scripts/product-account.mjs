// One ledger for the full phase, separate from the disposable model workspace.
import assert from 'node:assert/strict';
import { join, isAbsolute } from 'node:path';
import { lstatSync, realpathSync } from 'node:fs';
import { openJournal } from '@omnioperator/product-store';
const ceilings = { requests: 120, tokens: 1_000_000, cost: 3_000_000 };
const dimensions = Object.keys(ceilings);
function validate(item) {
  for (const field of dimensions)
    assert(Number.isSafeInteger(item[field]) && item[field] > 0 && item[field] <= ceilings[field], 'BUDGET');
}
export function account(directory) {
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
        validate(row);
        assert(['settled', 'held'].includes(row.state), 'REVIEW');
        if (row.state === 'held') used.pending++;
        for (const field of dimensions) used[field] += row[field];
      }
      return used;
    }
    validate(totals());
    function reserve(limit) {
      validate(limit);
      const id = db.id();
      return db.atomic(() => {
        const used = totals();
        for (const field of dimensions) assert(used[field] + limit[field] <= ceilings[field], 'BUDGET');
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
      validate(usage);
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

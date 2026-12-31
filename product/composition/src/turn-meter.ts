import type { ProductUsage } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import type { Charge, Journal } from '@omnioperator/product-store';
import type { ModelBinding } from '@omnioperator/wb-contracts';
import { maxTeamSize } from '@omnioperator/wb-contracts';
import { auxiliaryTokens, extendHold, turnCost, unlimitedBudget } from './turn-budget.js';

export function projectUsage(db: Journal): ProductUsage {
  return db.chargeTotals();
}

// Called in the same transaction that recovers the corresponding run.
export function interruptCharge(db: Journal, id: string) {
  const charge = db.get<Charge>('charge', id);
  if (charge?.state === 'reserved') db.put('charge', id, { ...charge, state: 'unknown' });
}

type Options = {
  kind: 'change' | 'verify' | 'query' | 'consult';
  window: number;
  tokens: number;
  cost: number;
  valid: () => boolean;
};

// One serial provider lane (including the optional Main report) shares a
// durable project hold with individually keyed parallel Worker requests.
// begin and finish participate in the run's own state-change transaction.
export function turnMeter(db: Journal, id: string, model: ModelBinding, options: Options) {
  const { kind, window, valid } = options;
  const uncapped = unlimitedBudget(model);
  const charge: Charge = { id, requests: 0, tokens: options.tokens, cost: options.cost, state: 'reserved' };
  const protectedTokens = Math.min(81920, window + 8192);
  const auxiliary = new Set<string>();
  let requests = 0;
  let inFlight = false;
  let outstanding = 0;
  let spent = 0;
  let exhausted = false;

  const balance = () => charge.tokens - spent - outstanding;
  function grow(increment: number, allowPartial = true) {
    // Read other conversations' reservations under the same write lock.
    const extra = db.atomic(() => {
      const current = db.need<Charge>('charge', id);
      requireThat(
        current.state === 'reserved' &&
          current.tokens === charge.tokens &&
          current.cost === charge.cost &&
          current.requests === charge.requests,
        'CONFLICT',
      );
      const next = extendHold(model, projectUsage(db), charge, increment);
      if (!next || (!allowPartial && next.tokens - charge.tokens < increment)) return;
      db.put('charge', id, { ...charge, ...next });
      return next;
    });
    if (extra) Object.assign(charge, extra);
  }
  function remaining(room = kind === 'query' ? Math.min(options.tokens, window) : window) {
    if (exhausted) return 0;
    const free = balance();
    // The first query can already include the complete tool catalogue.
    const renewable = kind === 'change' || kind === 'query';
    if (free >= room || !renewable || !valid()) return free;
    // Retain settled and in-flight use, then top up only the missing
    // portion of this window. Recovery keeps the whole outstanding hold.
    grow(room - free);
    return balance();
  }
  // Model requests for a page can be smaller than the window when the
  // project has an explicit limit. Quote the largest usable continuation
  // without taking space away from other conversations during pagination.
  function queryRoom() {
    if (kind !== 'query' || exhausted || !valid()) return 0;
    const free = balance();
    if (uncapped || free >= window) return window;
    const quote = extendHold(model, projectUsage(db), charge, window - free);
    return (quote?.tokens ?? charge.tokens) - spent - outstanding;
  }
  function admit() {
    const next = { ...charge, requests: charge.requests + 1 };
    db.atomic(() => db.put('charge', id, next));
    charge.requests = next.requests;
  }
  function record(n: number, release: number) {
    requireThat(
      Number.isSafeInteger(n) && n >= 0 && Number.isSafeInteger(spent + n + (outstanding - release)),
      'DENIED',
    );
    spent += n;
    outstanding -= release;
  }
  function checkBalance(receipt?: number) {
    if (balance() >= 0) return;
    // Consultation and query holds are estimates, not spending caps.
    // Settle a larger receipt only within both project limits. Fixed
    // assignments do not gain extra authority from a parent's balance.
    const estimated = (kind === 'consult' || kind === 'query') && receipt !== undefined && receipt <= window;
    if ((uncapped || estimated) && !exhausted && valid()) {
      grow(-balance(), false);
      if (balance() >= 0) return;
    }
    exhausted = true;
    // Commit the actual exposure before returning the failure. Recovery
    // may see this hold before finish() runs. This is never new credit.
    const tokens = spent + outstanding;
    db.atomic(() => {
      const current = db.need<Charge>('charge', id);
      if (current.state === 'reserved' && tokens > current.tokens)
        db.put('charge', id, { ...current, tokens, cost: turnCost(tokens, model.rate) });
    });
    throw Error('BUDGET');
  }
  function usage(n: number) {
    requireThat(inFlight, 'DENIED');
    record(n, 0);
    inFlight = false;
    checkBalance(n);
  }
  function reserve(key: string, protect = 0, amount = auxiliaryTokens) {
    if (kind !== 'change' || exhausted || !valid() || auxiliary.has(key)) return;
    const need = protectedTokens + protect * auxiliaryTokens + amount;
    requireThat(
      Number.isSafeInteger(amount) &&
        amount > 0 &&
        Number.isSafeInteger(protect) &&
        protect >= 0 &&
        Number.isSafeInteger(need),
      'INVALID',
    );
    // A fixed-size child cannot use a partial grant. Never consume the
    // project's remaining credit on a request we will not start.
    const missing = need - balance();
    if (missing > 0) grow(missing, false);
    if (balance() < need) return;
    admit();
    // Retain settled keys too. A retry is a new, independently metered attempt.
    auxiliary.add(key);
    outstanding += amount;
    let settled = false;
    return {
      settle(n: number) {
        requireThat(!settled, 'DENIED');
        record(n, amount);
        settled = true;
        checkBalance();
      },
    };
  }
  return {
    begin: () => db.put('charge', id, charge),
    remaining,
    queryRoom,
    reserve,
    available() {
      // A quote must never extend the persistent reservation.
      if (kind !== 'change' || !valid() || exhausted) return 0;
      // Quote enough for a full context per Worker and one leaf batch each.
      // The real holds are acquired independently when each call starts.
      const team = maxTeamSize * (window + maxTeamSize * auxiliaryTokens) + protectedTokens;
      // Anchor the quote to settled usage. Extending an actual hold must
      // not make concurrent commitments disappear from the next quote.
      const increment = Math.max(0, spent + team - charge.tokens);
      const quote = extendHold(model, projectUsage(db), charge, increment);
      const free = (quote?.tokens ?? charge.tokens) - spent - outstanding;
      return Math.max(0, Math.floor((free - protectedTokens) / auxiliaryTokens));
    },
    started() {
      requireThat(valid(), 'DENIED');
      requireThat(
        !inFlight && kind !== 'verify' && (kind !== 'consult' || !requests) && remaining() > 0,
        'BUDGET',
      );
      admit();
      ++requests;
      inFlight = true;
    },
    usage,
    // Only the provider's confirmed pre-stream rejection may resolve this
    // lane without usage. It cannot settle any concurrent Worker.
    rejected() {
      if (inFlight) usage(0);
    },
    get contacted() {
      return requests > 0;
    },
    get pending() {
      return inFlight;
    },
    finish() {
      if (!charge.requests) return db.remove('charge', id);
      const unknown = inFlight || outstanding > 0;
      const tokens = unknown ? Math.max(charge.tokens, spent + outstanding) : spent;
      db.put('charge', id, {
        ...charge,
        state: unknown ? 'unknown' : 'settled',
        tokens,
        cost: turnCost(tokens, model.rate),
      });
    },
  };
}

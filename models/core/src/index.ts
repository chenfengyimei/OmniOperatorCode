import { digest } from '@omnioperator/protocols';
import {
  validate,
  type ModelDescriptor,
  type ModelProfile,
  type Price,
  type Provider,
  type Usage,
  type ModelPolicy,
  type Route,
} from '@omnioperator/md-contracts';

function requireRule(v: unknown, code = 'DENIED'): asserts v {
  if (!v) throw Error(code);
}
function safe(n: bigint) {
  const value = Number(n);
  requireRule(Number.isSafeInteger(value), 'LIMIT');
  return value;
}
export function estimateUsage(raw: Usage, rate: Price) {
  const p = validate('md10', rate),
    u = validate('md09', raw);
  requireRule(u.cached + u.cacheWrite <= u.input && u.reasoning <= u.output, 'INVALID');
  const amount =
    BigInt(u.input - u.cached - u.cacheWrite) * BigInt(p.input) +
    BigInt(u.cached) * BigInt(p.cached) +
    BigInt(u.cacheWrite) * BigInt(p.cacheWrite) +
    BigInt(u.output) * BigInt(p.output);
  return safe((amount + 999999n) / 1000000n);
}
export interface CatalogRecord {
  provider: Provider;
  model: ModelDescriptor;
  price: Price;
}
export interface UsageJournal {
  readonly project: string;
  read(): string | undefined;
  replace(expected: string | undefined, next: string): void;
}
export function createModelHost(raw: ModelPolicy, now: () => number, journal?: UsageJournal) {
  const policy = validate('md12', raw);
  const entries = new Map<string, CatalogRecord>();
  const id = (provider: string, model: string) => provider + '/' + model;
  const healthy = new Set<string>();
  let open = true,
    writing = false,
    uncertain = false;
  requireRule(!journal || journal.project === policy.project, 'DENIED');
  let checkpoint = journal?.read();
  let ledger: Reservation[] = [];
  function persist(next: Reservation[]) {
    if (journal) {
      requireRule(!uncertain, 'UNKNOWN');
      requireRule(!writing, 'CONFLICT');
      writing = true;
      try {
        const text = JSON.stringify({ format: 1, project: policy.project, rows: next });
        journal.replace(checkpoint, text);
        checkpoint = text;
      } catch (error) {
        // Replacement may have succeeded despite losing its receipt.
        // The next host must read back the journal before another attempt.
        open = false;
        uncertain = true;
        throw error;
      } finally {
        writing = false;
      }
    }
    ledger = next;
  }
  if (checkpoint !== undefined) {
    const state = JSON.parse(checkpoint);
    requireRule(
      state?.format === 1 && state.project === policy.project && Array.isArray(state.rows),
      'CORRUPT',
    );
    ledger = state.rows;
    requireRule(
      ledger.every(
        (r, i) =>
          r?.id === String(i + 1) &&
          Number.isSafeInteger(r.tokens) &&
          r.tokens >= 0 &&
          Number.isSafeInteger(r.cost) &&
          r.cost >= 0 &&
          ['unknown', 'reserved', 'settled'].includes(r.state),
      ),
      'CORRUPT',
    );
    if (ledger.some((r) => r.state === 'reserved'))
      persist(ledger.map((r) => (r.state === 'reserved' ? { ...r, state: 'unknown' } : r)));
  }
  function allowed() {
    const time = now();
    requireRule(
      open && policy.state === 'active' && Number.isSafeInteger(time) && time >= 0 && time < policy.expires,
    );
  }
  function registerProvider(record: CatalogRecord) {
    allowed();
    const p = validate('md02', record.provider),
      m = validate('md03', record.model),
      price = validate('md10', record.price);
    requireRule(
      policy.providers.includes(p.id) &&
        p.id === m.provider &&
        price.provider === p.id &&
        price.model === m.model &&
        m.priceVersion === price.version,
    );
    requireRule(
      p.local
        ? !p.credentialRef
        : !!p.credentialRef && m.privacy !== 'local' && price.input > 0 && price.output > 0,
    );
    const k = id(p.id, m.model);
    // An endpoint and its credential belong to the provider, not just one
    // model. Validate the entire update before evicting any old routes.
    const stale: string[] = [];
    for (const [key, e] of entries) {
      requireRule(e.price.currency === price.currency, 'CURRENCY');
      const old = e.provider;
      if (old.id !== p.id) continue;
      if (p.revision > old.revision) stale.push(key);
      else
        requireRule(
          p.revision === old.revision &&
            key !== k &&
            p.protocol === old.protocol &&
            p.endpoint === old.endpoint &&
            p.local === old.local &&
            p.enabled === old.enabled &&
            p.credentialRef === old.credentialRef,
          'STALE',
        );
    }
    for (const key of stale) {
      entries.delete(key);
      healthy.delete(key);
    }
    entries.set(k, { provider: p, model: m, price });
    if (p.enabled) healthy.add(k);
    else healthy.delete(k);
  }
  function resolveProfile(raw: ModelProfile, inputTokens: number): Route {
    allowed();
    const profile = validate('md04', raw);
    requireRule(Number.isSafeInteger(inputTokens) && inputTokens >= 0 && profile.project === policy.project);
    const room = ledger.reduce((n, row) => n - row.cost, policy.maxCost);
    let first: CatalogRecord | undefined;
    for (const provider of profile.providers)
      for (const model of profile.models) {
        const k = id(provider, model),
          e = entries.get(k);
        if (!e?.provider.enabled || !healthy.has(k) || (!e.provider.local && !profile.external)) continue;
        if (e.model.status !== 'verified' || !profile.required.every((f) => e.model.features.includes(f)))
          continue;
        if (
          profile.maxOutput > e.model.maxOutput ||
          inputTokens + profile.maxOutput > Math.min(e.model.context, policy.maxTokens)
        )
          continue;
        const maximum = Math.max(e.price.input, e.price.cached, e.price.cacheWrite);
        const cost = estimateUsage(
          { input: inputTokens, output: profile.maxOutput, cached: 0, cacheWrite: 0, reasoning: 0 },
          { ...e.price, input: maximum },
        );
        if (cost > policy.maxCost) continue;
        first ??= e;
        if (cost <= room) return quote(profile, e);
      }
    // Bindings can outlive a temporary hold. If no alternative is currently
    // affordable, keep the preferred quote. Only begin() authorizes spending.
    requireRule(first, 'UNAVAILABLE');
    return quote(profile, first);
  }
  function quote(profile: ModelProfile, e: CatalogRecord) {
    const seal = digest('md.binding', [policy, profile, e]);
    requireRule(seal.ok, 'INVALID');
    return validate('md11', {
      profile: profile.id,
      provider: e.provider.id,
      model: e.model.model,
      revision: e.provider.revision,
      priceVersion: e.price.version,
      binding: seal.value,
      reason: 'first verified match in profile order',
    });
  }
  function createBinding(profile: ModelProfile, inputTokens: number) {
    const captured = validate('md04', profile),
      route = resolveProfile(captured, inputTokens),
      k = id(route.provider, route.model),
      entry = entries.get(k);
    requireRule(entry);
    return Object.freeze({
      project: policy.project,
      route: Object.freeze(route),
      get entry() {
        return structuredClone(entry);
      },
      begin(input: number, output: number, tools: boolean) {
        allowed();
        requireRule(
          !writing &&
            typeof tools === 'boolean' &&
            Number.isSafeInteger(input) &&
            input >= 0 &&
            Number.isSafeInteger(output) &&
            output > 0,
          'INVALID',
        );
        requireRule(
          entries.get(k) === entry &&
            healthy.has(k) &&
            output <= captured.maxOutput &&
            input + output <= entry.model.context &&
            (!tools || (captured.role !== 'main' && entry.model.features.includes('tools'))),
        );
        const id = String(ledger.length + 1);
        const price = entry.price;
        const cost = estimateUsage(
          { input, output, cached: 0, cacheWrite: 0, reasoning: 0 },
          { ...price, input: Math.max(price.input, price.cached, price.cacheWrite) },
        );
        persist(reserve(policy, ledger, id, input + output, cost));
        return (usage?: Usage) => {
          persist(settle(ledger, id, price, usage));
        };
      },
      check() {
        allowed();
        requireRule(entries.get(k) === entry && healthy.has(k), 'STALE');
      },
    });
  }
  return {
    getUsage() {
      return structuredClone(ledger);
    },
    registerProvider,
    resolveProfile,
    createBinding,
    estimateUsage,
    listModels() {
      allowed();
      return [...entries.values()].filter((e) => e.provider.enabled).map((e) => structuredClone(e.model));
    },
    describeModel(provider: string, model: string) {
      allowed();
      return structuredClone(entries.get(id(provider, model))?.model);
    },
    setHealth(provider: string, model: string, ok: boolean) {
      allowed();
      const k = id(provider, model);
      const entry = entries.get(k);
      requireRule(entry && typeof ok === 'boolean' && (!ok || entry.provider.enabled));
      if (ok) healthy.add(k);
      else if (healthy.delete(k)) {
        // Re-enabling this model must not revive previously issued handles.
        entries.set(k, { ...entry });
      }
    },
    getHealth(provider: string, model: string) {
      allowed();
      return healthy.has(id(provider, model));
    },
    close() {
      open = false;
      healthy.clear();
      entries.clear();
    },
  };
}

/** Copy a persisted attempt ledger before updating. Unknown attempts keep their entire hold. */
export interface Reservation {
  id: string;
  tokens: number;
  cost: number;
  state: 'reserved' | 'unknown' | 'settled';
}
export function reserve(
  policy: ModelPolicy,
  rows: readonly Reservation[],
  id: string,
  tokens: number,
  cost: number,
) {
  const p = validate('md12', policy);
  requireRule(tokens > 0 && cost >= 0 && Number.isSafeInteger(tokens) && Number.isSafeInteger(cost));
  requireRule(!rows.some((r) => r.id === id), 'CONFLICT');
  const next: Reservation[] = [...rows, { id, tokens, cost, state: 'reserved' }];
  requireRule(
    next.length <= p.maxRequests &&
      next.reduce((t, r) => t + r.tokens, 0) <= p.maxTokens &&
      next.reduce((t, r) => t + r.cost, 0) <= p.maxCost,
    'LIMIT',
  );
  return next;
}
export function settle(rows: readonly Reservation[], id: string, price: Price, usage?: Usage): Reservation[] {
  const row = rows.find((r) => r.id === id);
  requireRule(row && row.state !== 'settled', 'CONFLICT');
  const next: Reservation = usage
    ? {
        id,
        state: 'settled',
        tokens: safe(BigInt(usage.input) + BigInt(usage.output)),
        cost: estimateUsage(usage, price),
      }
    : { ...row, state: 'unknown' };
  return rows.map((r) => (r === row ? next : r));
}

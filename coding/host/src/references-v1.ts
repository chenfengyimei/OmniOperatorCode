import { validate, type Integration } from '@omnioperator/cp-contracts';
import { validate as protocol } from '@omnioperator/protocols';
import { hash, must } from '@omnioperator/cp-core';
import type { EngineeringLedger } from './ledger.js';
import { stores } from './staging.js';

export interface ReferenceFact {
  plan: Integration;
  key: string;
  approval: string;
  state: 'prepared' | 'sent' | 'verified' | 'conflict' | 'review' | 'unchanged';
  operation?: string;
}
interface Entry {
  scope: string;
  deadline: number;
  fact: ReferenceFact;
  revision: number;
}
const pending = (state: ReferenceFact['state']) => state === 'sent' || state === 'review';
const targetOf = (plan: Integration) =>
  hash([plan.repository, plan.remote ?? null, plan.target.toLowerCase()]);

/** All reference intents for a repository share the existing single project writer. */
export function referenceJournal(ledger: EngineeringLedger, scope: string, deadline: number) {
  const store = stores.get(ledger);
  must(store && protocol('Digest', scope).ok && protocol('Pos', deadline).ok, 'DENIED');
  const db = store;
  const table = 'git-publications-v1',
    targets = 'git-targets-v1';
  function check(input: ReferenceFact) {
    const { key, approval, operation, state } = input;
    const plan = validate('cp19', input.plan);
    must(key === hash(['reference', scope, plan, deadline]) && approval === hash(['approve', key]), 'DENIED');
    if (operation !== undefined) must(protocol('Id', operation).ok, 'INVALID');
    return { plan, key, approval, state, ...(operation ? { operation } : {}) };
  }
  function load(key: string) {
    must(protocol('Digest', key).ok);
    const r = db.get<Entry>(table, key);
    if (!r) return;
    must(r.scope === scope && r.deadline === deadline && r.fact.key === key, 'DENIED');
    return { ...r, fact: check(r.fact) };
  }
  function save(input: ReferenceFact, expected: number) {
    const fact = check(input),
      key = fact.key,
      prior = load(key);
    // The CAS precedes the idempotent command lookup. Two concurrent senders must not
    // both receive a successful transition by replaying the same database command.
    must((prior?.revision ?? 0) === expected, 'STALE');
    if (!prior) must(fact.state === 'prepared' && !fact.operation, 'INVALID');
    else if (prior.fact.state === 'prepared')
      must((fact.state === 'sent' || fact.state === 'conflict') && !fact.operation, 'INVALID');
    else {
      must(
        pending(prior.fact.state) && ['verified', 'conflict', 'unchanged', 'review'].includes(fact.state),
        'INVALID',
      );
      must(!prior.fact.operation || prior.fact.operation === fact.operation, 'CONFLICT');
      if (fact.state !== 'review') must(fact.operation, 'UNCONFIRMED');
    }
    const target = targetOf(fact.plan),
      revision = expected + 1;
    db.command('reference', hash([key, revision]), { key, revision, digest: hash(fact) }, (emit) => {
      const lock = db.get<string>(targets, target);
      if (fact.state === 'sent') {
        must(!lock, 'BLOCKED');
        db.put(targets, target, key);
      } else if (prior && pending(prior.fact.state)) {
        must(lock === key, 'BLOCKED');
        if (!pending(fact.state)) db.put(targets, target, null);
      }
      db.put(table, key, { scope, deadline, fact, revision });
      emit('reference-' + fact.state, key, revision);
    });
    return revision;
  }
  function list() {
    return db
      .list<Entry>(table)
      .filter((r) => r.scope === scope && r.deadline === deadline)
      .map((r) => check(r.fact));
  }
  return Object.freeze({ load, save, list });
}

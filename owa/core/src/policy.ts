import { validate } from '@omnioperator/ow-contracts/record-v1';
import { transition, type Domain, type Policy, type Task, type Governance } from '@omnioperator/ow-contracts';
import type { Unit } from './registry.js';
import { ensure } from './graph.js';
import { fingerprint } from './scheduler.js';
export const layers = ['system', 'global', 'organization', 'project', 'workstream', 'task'];
export function evaluate(input: Policy[], action: string) {
  const applicable = input
    .map((p) => validate('ow15', p))
    .filter((p) => p.state === 'active')
    .sort((a, b) => layers.indexOf(a.level) - layers.indexOf(b.level) || a.id.localeCompare(b.id));
  let decision: Governance['decision'] = 'allow',
    preference: string | undefined,
    override = true;
  const reasons = new Set<string>(),
    checks = new Set<string>();
  let maxTokens = Number.MAX_SAFE_INTEGER;
  for (const rule of applicable) {
    if (rule.deny.includes(action) || (rule.allow && !rule.allow.includes(action))) {
      decision = 'deny';
      reasons.add(rule.id);
    } else if (rule.approval.includes(action) && decision !== 'deny') {
      decision = 'require-approval';
      reasons.add(rule.id);
    } else if (rule.review.includes(action) && decision === 'allow') {
      decision = 'require-review';
      reasons.add(rule.id);
    }
    maxTokens = Math.min(maxTokens, rule.maxTokens);
    for (const name of rule.checks) checks.add(name);
    if (rule.preference && override) {
      preference = rule.preference;
      override = rule.override === true;
    }
  }
  const rules = applicable.map(fingerprint);
  return {
    decision: validate('ow16', { action, decision, rules, reasons: [...reasons] }),
    checks: [...checks],
    maxTokens,
    preference,
  };
}
export function governance(db: Unit, trustedDomains: readonly Domain[] = []) {
  const { owner } = db;
  const trusted = new Map(
    trustedDomains.map((domain) => {
      const value = validate('ow17', domain);
      return [value.id + '/' + value.version, fingerprint({ ...value, state: 'registered' })] as const;
    }),
  );
  function stage(key: string, input: Policy, author: string) {
    const rule = validate('ow15', input);
    ensure(rule.state === 'draft');
    return db.command(author, key, ['stage', rule], (emit) => {
      const name = rule.id + '/' + rule.version;
      ensure(!db.get('policy', name), 'EXISTS');
      db.put('policy', name, { rule, author });
      emit('PolicyProposed', rule.id);
      return rule;
    });
  }
  function update(
    key: string,
    id: string,
    version: string,
    state: Policy['state'],
    expected: Policy['state'],
    emergency = false,
  ) {
    return db.command(owner, key, ['policy', id, version, state, expected, emergency], (emit) => {
      const name = id + '/' + version,
        record = db.need<{ rule: Policy; author: string }>('policy', name);
      const rule = record.rule;
      ensure(rule.state === expected, 'STALE');
      transition('PolicyState', expected, state);
      if (state === 'approved') ensure(record.author !== owner, 'SELF_APPROVAL');
      if (state === 'active') {
        const prior = db.get<Policy>('active', id);
        if (prior) {
          ensure(prior.level === rule.level && prior.scope === rule.scope, 'SCOPE');
          const ref = id + '/' + prior.version,
            old = db.need<{ rule: Policy; author: string }>('policy', ref);
          db.put('policy', ref, { ...old, rule: { ...prior, state: 'deprecated' } });
          if (emergency) db.put('revoked', fingerprint(prior), true);
        }
        db.put('active', id, { ...rule, state });
      }
      if (state === 'deprecated') {
        ensure(db.need<Policy>('active', id).version === version);
        if (emergency) db.put('revoked', fingerprint(rule), true);
        db.put('active', id, { ...rule, state });
      }
      rule.state = state;
      db.put('policy', name, record);
      emit(emergency ? 'PolicyRevoked' : 'PolicyChanged', id);
      return rule;
    });
  }
  function rules(t: Task) {
    return db
      .list<Policy>('active')
      .map(
        (r): Policy =>
          r.state === 'deprecated' && db.get('revoked', fingerprint({ ...r, state: 'active' }))
            ? { ...r, state: 'active', allow: [] }
            : r,
      )
      .filter(
        (r) =>
          r.state === 'active' &&
          (r.level === 'task'
            ? r.scope === t.id
            : r.level === 'workstream'
              ? r.scope === t.workstream
              : r.level === 'project'
                ? r.scope === db.projectId
                : true),
      );
  }
  function domain(key: string, spec: Domain) {
    const d = validate('ow17', spec);
    const builtin = ['acceptance', 'contracts'].includes(d.id) && !d.capabilities.length;
    const trustedManifest = trusted.get(d.id + '/' + d.version);
    ensure(builtin || trustedManifest === fingerprint({ ...d, state: 'registered' }), 'DENIED');
    return db.command(owner, key, ['domain', d], (emit) => {
      const old = db.get<Domain>('domain', d.id);
      if (!old) ensure(d.state === 'registered');
      else if (old.version === d.version) {
        ensure(fingerprint({ ...old, state: d.state }) === fingerprint(d), 'IMMUTABLE');
        transition('DomainState', old.state, d.state);
      } else
        ensure(
          old.state === 'disabled' && d.state === 'registered' && !db.get('manifest', d.id + '/' + d.version),
          'DRAIN',
        );
      if (d.state === 'registered') db.put('manifest', d.id + '/' + d.version, d);
      db.put('domain', d.id, d);
      emit('DomainChanged', d.id);
      return d;
    });
  }
  const enabled = (id: string, topic: string) => {
    const d = db.get<Domain>('domain', id);
    return d?.state === 'enabled' && d.triggers.includes(topic);
  };
  return { stage, update, rules, domain, enabled };
}

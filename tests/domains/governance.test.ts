import { it, expect } from 'vitest';
import { openStore } from '@omnioperator/project-store';
import { governance, layers, evaluate, fingerprint } from '@omnioperator/owa-core';
import { assess, manifest } from '@omnioperator/contract-governance';
import { assess as evidence, manifest as acceptance } from '@omnioperator/acceptance-governance';
import { validate, type Policy } from '@omnioperator/ow-contracts';
import { validate as ar } from '@omnioperator/ar-contracts';
import { fixtures as ow } from '../owa/fixtures.js';
import { fixtures } from '../arcs/fixtures.js';
import { project } from '../owa/common.js';
it('six layers cannot restore denied capabilities or enlarge limits', () => {
  const rules = layers.map((level, i) =>
    validate('ow15', { ...ow.ow15, level, id: 'p' + i, state: 'active', maxTokens: i + 1, allow: ['x'] }),
  );
  expect(evaluate(rules, 'x').decision.decision).toBe('deny');
  expect(evaluate(rules, 'write').decision.decision).toBe('deny');
  expect(evaluate(rules, 'x').maxTokens).toBe(1);
  expect(() => evaluate([{ ...rules[0], shell: 'bad' } as unknown as Policy], 'x')).toThrow();
});
it('policy activation has separate reviewer, locks older versions and propagates revocation', () => {
  const db = openStore(project),
    g = governance(db);
  const draft = validate('ow15', ow.ow15);
  for (const version of ['1.0.0', '1.1.0']) {
    let r = g.stage(db.id(), { ...draft, version }, 'reviewer');
    for (const state of ['validating', 'proposed', 'approved', 'active'] as const)
      r = g.update(db.id(), r.id, version, state, r.state, version === '1.1.0');
  }
  expect(db.get('revoked', fingerprint({ ...draft, state: 'active' }))).toBe(true);
  db.close();
});
it('domains drain and re-enable independently, incomplete contract and stale evidence fail closed', () => {
  const db = openStore(project),
    g = governance(db);
  for (const d of [manifest, acceptance]) {
    for (const state of ['registered', 'enabled', 'paused', 'draining', 'disabled', 'enabled'] as const)
      g.domain(db.id(), { ...d, state });
    expect(g.enabled(d.id, d.triggers[0] ?? '')).toBe(true);
  }
  expect(() => assess(ar('ar05', fixtures.ar05), [])).toThrow('OBLIGATIONS');
  expect(assess(ar('ar05', { ...fixtures.ar05, participants: ['a', 'b'] }), []).result).toBe('unknown');
  const e = validate('ow22', ow.ow22);
  expect(evidence(validate('ow21', ow.ow21), [e], { ...e, versions: { x: '1.0.0' } }, 2).accepted).toBe(
    false,
  );
  db.close();
});
it('only explicitly trusted domain manifests can extend the OWA domain registry', () => {
  const db = openStore(project);
  const manifest = validate('ow17', {
    id: 'custom-review',
    version: '1.0.0',
    mode: 'hybrid',
    state: 'registered',
    triggers: ['review'],
    capabilities: ['review.read'],
    validators: ['custom'],
  });
  try {
    expect(() => governance(db).domain(db.id(), manifest)).toThrow('DENIED');
    const g = governance(db, [manifest]);
    g.domain(db.id(), manifest);
    g.domain(db.id(), { ...manifest, state: 'enabled' });
    expect(g.enabled(manifest.id, 'review')).toBe(true);
  } finally {
    db.close();
  }
});
it('emergency withdrawal keeps the same scope closed until a replacement is independently approved', () => {
  const db = openStore(project),
    g = governance(db);
  try {
    const task = validate('ow09', ow.ow09);
    function install(version: string) {
      let r = g.stage(
        db.id(),
        validate('ow15', { ...ow.ow15, version, scope: task.workstream, level: 'workstream' }),
        'reviewer',
      );
      for (const state of ['validating', 'proposed', 'approved', 'active'] as const)
        r = g.update(db.id(), r.id, version, state, r.state);
      return r;
    }
    const prior = install('1.0.0');
    g.update(db.id(), prior.id, prior.version, 'deprecated', 'active', true);
    expect(evaluate(g.rules(task), 'dispatch').decision.decision).toBe('deny');
    expect(evaluate(g.rules({ ...task, workstream: 'another' }), 'dispatch').decision.decision).toBe('allow');
    install('1.1.0');
    expect(evaluate(g.rules(task), 'dispatch').decision.decision).toBe('allow');
    expect(db.get('revoked', fingerprint(prior))).toBe(true);
  } finally {
    db.close();
  }
});

import { openStore, type Store, type StoreOptions } from '@omnioperator/project-store';
import {
  type Subject,
  type Relationship,
  type Change,
  type Query,
  type Group,
  type Integration,
  type Opinion,
  type Dependency,
  type Agreement,
  type ContractVersion,
  type Sync,
  type Obligation,
  type Validation,
  validate,
  transition,
} from '@omnioperator/ar-contracts';
import { checkWaits, selectDependencies } from './dependencies.js';
import { changeView, evaluateContract, terminal } from './governance.js';
import { graph, assert, stamp, stages } from '@omnioperator/arcs-core';
export { levels, templates, compatibility } from '@omnioperator/arcs-core';
export interface Governance {
  evaluate?(candidate: Agreement, checks: Validation[]): Validation['result'];
  check?(item: Agreement): Validation[];
  verify?(input: Integration, group: Group): boolean;
  canClose?(r: Relationship): boolean;
}
type RelSpec = Omit<Relationship, 'projectId' | 'id' | 'revision' | 'state'>;
export function bindArcs(db: Store, actor: string, governance: Governance = {}) {
  const { projectId, owner, now } = db;
  const admin = () => assert(actor === owner, 'DENIED');
  const subject = (id: string) => db.need<Subject>('ar.subject', id);
  const rel = (id: string) => db.need<Relationship>('ar.relation', id);
  const active = (r: Relationship) => r.state === 'active' && r.from <= now() && now() < r.until;
  const member = (id: string) => actor === owner || subject(id).owner === actor;
  const view = (r: Relationship) => member(r.source) || member(r.target);
  const changes = () => db.list<Change>('ar.change').map((c) => changeView(db, c));
  function getContract(id: string, version?: string) {
    const c = version
      ? db.need<ContractVersion>('ar.version', id + '/' + version)
      : db.need<ContractVersion>('ar.current', id);
    assert(c.agreement.participants.some(member), 'DENIED');
    return c;
  }
  function store(r: Relationship) {
    const value = validate('ar02', r);
    db.put('ar.relation', r.id, value);
    db.put('ar.history', r.id + '/' + r.revision, value);
    db.edge(r.id, r.source, r.target);
    return value;
  }
  function registerSubject(key: string, input: Subject) {
    admin();
    return db.command(actor, key, ['ar.subject', input], (emit) => {
      const s = validate('ar01', input);
      assert(s.projectId === projectId && !db.get('ar.subject', s.id), 'SCOPE');
      db.put('ar.subject', s.id, s);
      emit('SubjectRegistered', s.id);
      return s;
    });
  }
  function proposeRelationship(key: string, input: RelSpec) {
    return db.command(actor, key, ['ar.propose', input], (emit) => {
      const r = validate('ar02', { ...input, id: db.id(), state: 'proposed', projectId, revision: 1 });
      assert(
        subject(r.source) &&
          subject(r.target) &&
          member(r.source) &&
          r.source !== r.target &&
          r.from < r.until,
        'SCOPE',
      );
      for (const c of r.contracts) {
        const v = getContract(c);
        assert(
          [r.source, r.target].every((x) => v.agreement.participants.includes(x)),
          'PARTICIPANTS',
        );
      }
      emit('RelationshipProposed', r.id, 1);
      return store(r);
    });
  }
  function lifecycle(key: string, id: string, expected: number, to: Relationship['state']) {
    admin();
    return db.command(actor, key, ['ar.transition', id, expected, to], (emit) => {
      const r = rel(id);
      assert(r.revision === expected, 'STALE');
      function step(next: Relationship['state']) {
        r.state = transition('RelationState', r.state, next);
        r.revision++;
        store(r);
        emit('RelationshipChanged', id, r.revision);
      }
      if (to === 'active') {
        assert(r.from <= now() && now() < r.until, 'EXPIRED');
        if (r.state === 'proposed') step('negotiating');
      }
      if (to === 'closed') {
        if (r.state !== 'closing') step('closing');
        for (const n of db.list<Sync>('ar.sync'))
          if (n.relationship === id && n.state === 'pending')
            db.put('ar.sync', n.id, { ...n, state: 'revoked' });
        const pending = db
          .list<Obligation>('ar.obligation')
          .some((o) => o.relationship === id && o.state === 'open');
        if (pending || (governance.canClose && governance.canClose(structuredClone(r)) !== true)) return r;
      }
      step(to);
      if (to === 'active') checkWaits(db, rel, active, id);
      return r;
    });
  }
  function neighbors(id: string, direction: Query['direction'], visible: boolean) {
    const result: string[] = [];
    for (const edge of db.adjacent(id, 'both')) {
      const r = rel(edge);
      if (!active(r) || (visible && !view(r))) continue;
      const from = r.source === id;
      if (r.direction === 'both' || direction === 'both' || (direction === 'down') === from)
        result.push(from ? r.target : r.source);
    }
    return result;
  }
  function queryGraph(input: Query) {
    const q = validate('ar04', input);
    subject(q.subject);
    assert(member(q.subject), 'DENIED');
    const g = graph([q.subject], (n) => neighbors(n, q.direction, true), q.depth, 4096);
    const end = q.offset + q.limit;
    return {
      subjects: g.subjects.slice(q.offset, end),
      paths: g.paths.slice(q.offset, end),
      complete: g.complete && end >= g.subjects.length,
      more: end < g.subjects.length,
    };
  }
  function impact(candidate: Agreement) {
    const old = db.get<ContractVersion>('ar.current', candidate.id);
    const ids = new Set([...candidate.participants, ...(old?.agreement.participants ?? [])]);
    for (const r of db.list<Relationship>('ar.relation'))
      if (r.state !== 'closed' && r.contracts.includes(candidate.id)) {
        ids.add(r.source);
        ids.add(r.target);
      }
    for (const g of db.list<Group>('ar.group'))
      if (g.contracts.includes(candidate.id)) for (const m of g.members) ids.add(m);
    for (const id of ids) subject(id);
    return graph([...ids], (n) => neighbors(n, 'down', false), 32, 1024);
  }
  function validateContract(a: Agreement) {
    const candidate = validate('ar05', a);
    const base = db.get<ContractVersion>('ar.current', candidate.id);
    assert(
      candidate.participants.some(member) && (!base || base.agreement.participants.some(member)),
      'DENIED',
    );
    return evaluateContract(candidate, base?.agreement, governance);
  }
  function proposeChange(key: string, input: Agreement, until: number) {
    return db.command(actor, key, ['ar.change', input, until], (emit) => {
      const a = validate('ar05', input),
        base = db.get<ContractVersion>('ar.current', a.id);
      assert(until > now(), 'DENIED');
      const result = validateContract(a).result;
      const candidate = validate('ar06', {
        contract: a.id,
        version: a.version,
        digest: stamp(a),
        agreement: a,
      });
      const analysis = impact(a);
      assert(analysis.complete, 'INCOMPLETE');
      const affected = analysis.subjects.sort();
      const change = validate('ar09', {
        id: db.id(),
        candidate,
        ...(base ? { base: base.digest } : {}),
        impact: affected,
        fingerprint: stamp([candidate.digest, affected, base?.digest ?? null]),
        result,
        state: 'proposed',
        until,
      });
      db.put('ar.change', change.id, change);
      emit('ContractChangeProposed', change.id);
      return change;
    });
  }
  function current(id: string, fingerprint: string) {
    const c = db.need<Change>('ar.change', id);
    assert(c.fingerprint === fingerprint && c.until > now(), 'EXPIRED');
    assert(db.get<ContractVersion>('ar.current', c.candidate.contract)?.digest === c.base, 'STALE');
    assert(changeView(db, c).state === 'proposed', 'CONFLICT');
    const g = impact(c.candidate.agreement);
    assert(g.complete && stamp(g.subjects.sort()) === stamp(c.impact), 'IMPACT_CHANGED');
    return c;
  }
  function submitOpinion(key: string, input: Omit<Opinion, 'author'>) {
    return db.command(actor, key, ['ar.vote', input], (emit) => {
      const opinion = validate('ar10', { ...input, author: actor }),
        c = current(opinion.change, opinion.fingerprint);
      assert(c.impact.includes(opinion.subject) && subject(opinion.subject).owner === actor, 'DENIED');
      const name = c.id + '/' + opinion.subject;
      assert(!db.get('ar.opinion', name), 'VOTED');
      db.put('ar.opinion', name, opinion);
      emit('OpinionSubmitted', c.id);
      if (opinion.decision === 'reject') {
        terminal(db, c, 'rejected');
        emit('ChangeRejected', c.id);
      }
      return opinion;
    });
  }
  function consent(c: Change) {
    for (const s of c.impact)
      assert(db.get<Opinion>('ar.opinion', c.id + '/' + s)?.decision === 'agree', 'CONSENT');
  }
  function approve(key: string, id: string, fingerprint: string) {
    admin();
    return db.command(actor, key, ['ar.approve', id, fingerprint], (emit) => {
      const c = current(id, fingerprint);
      consent(c);
      db.put('ar.approval', id, fingerprint);
      emit('ChangeApproved', id);
      return true;
    });
  }
  function publishVersion(key: string, id: string, fingerprint: string) {
    admin();
    return db.command(actor, key, ['ar.publish', id, fingerprint], (emit) => {
      const c = current(id, fingerprint),
        v = c.candidate,
        a = v.agreement;
      assert(stamp(a) === v.digest && validateContract(a).result === c.result, 'VALIDATION_CHANGED');
      if (c.result !== 'compatible') {
        consent(c);
        assert(db.get('ar.approval', id) === fingerprint, 'APPROVAL');
      }
      const name = a.id + '/' + v.version;
      assert(!db.get('ar.version', name), 'IMMUTABLE');
      for (const other of db.list<Change>('ar.change')) {
        if (
          other.id === c.id ||
          other.state !== 'proposed' ||
          other.candidate.contract !== v.contract ||
          other.base !== c.base
        )
          continue;
        const expired = changeView(db, other).state === 'expired';
        terminal(db, other, expired ? 'expired' : 'rejected');
        emit(expired ? 'ChangeExpired' : 'ChangeSuperseded', other.id);
      }
      assert(c.until > now(), 'EXPIRED');
      db.put('ar.version', name, v);
      db.put('ar.current', a.id, v);
      db.put('ar.change', id, { ...c, state: transition('ChangeState', c.state, 'published') });
      for (const target of c.impact)
        db.put('ar.outbox', id + '/' + target, {
          target,
          contract: a.id,
          digest: v.digest,
          change: id,
          state: 'pending',
        });
      emit('ContractPublished', a.id);
      return v;
    });
  }
  function dependency(key: string, input: Dependency) {
    admin();
    return db.command(actor, key, ['ar.dependency', input], (emit) => {
      const d = validate('ar07', input),
        r = rel(d.relationship);
      assert(
        active(r) && r.types.includes('dependency') && r.source === d.provider && r.target === d.consumer,
        'SCOPE',
      );
      if (r.contracts.length) {
        assert(r.contracts.includes(d.object), 'CONTRACT');
        getContract(d.object, d.version);
      }
      const previous = db.get<Dependency>('ar.dep', r.id);
      if (previous)
        assert(
          previous.version === d.version &&
            previous.object === d.object &&
            previous.required === d.required &&
            previous.mode === d.mode &&
            previous.alternatives.length === d.alternatives.length &&
            previous.alternatives.every((p) => d.alternatives.includes(p)) &&
            stages.indexOf(d.readiness) >= stages.indexOf(previous.readiness),
          'STALE',
        );
      for (const alt of d.alternatives) {
        assert(alt !== d.consumer && alt !== d.provider, 'SCOPE');
        subject(alt);
      }
      db.put('ar.dep', r.id, d);
      checkWaits(db, rel, active, r.id);
      emit('DependencyChanged', r.id);
      return d;
    });
  }
  function getDependencies(id: string, final = false) {
    assert(member(id), 'DENIED');
    const rows = db.list<Dependency>('ar.dep').filter((d) => d.consumer === id);
    return selectDependencies(
      rows,
      rel,
      active,
      final,
      (object) => db.get<ContractVersion>('ar.current', object)?.version,
    );
  }
  function synchronize(key: string, input: Omit<Sync, 'id' | 'state'>) {
    return db.command(actor, key, ['ar.sync', input], (emit) => {
      const n = validate('ar08', { ...input, id: db.id(), state: 'pending' }),
        r = rel(n.relationship);
      assert(
        active(r) &&
          ((member(r.source) && r.target === n.recipient) ||
            (r.direction === 'both' && member(r.target) && r.source === n.recipient)) &&
          r.topics.includes(n.topic) &&
          r.types.includes('synchronization') &&
          n.deadline > now(),
        'DENIED',
      );
      db.put('ar.sync', n.id, n);
      db.put('ar.sync-revision', n.id, r.revision);
      emit('SyncQueued', n.id);
      return n;
    });
  }
  function ack(key: string, id: string) {
    return db.command(actor, key, ['ar.ack', id], (emit) => {
      const n = db.need<Sync>('ar.sync', id);
      assert(subject(n.recipient).owner === actor && n.state === 'pending', 'DENIED');
      const r = rel(n.relationship);
      // Before revision pins the first activation was always revision 3.
      const revision = db.get<number>('ar.sync-revision', id) ?? 3;
      n.state =
        n.deadline <= now() ? 'expired' : active(r) && r.revision === revision ? 'accepted' : 'revoked';
      db.put('ar.sync', id, n);
      emit('SyncFinalized', id);
      return n.state;
    });
  }
  function membership(key: string, input: Group, expected: number) {
    admin();
    return db.command(actor, key, ['ar.group', input, expected], (emit) => {
      const g = validate('ar11', input),
        old = db.get<Group>('ar.group', g.id);
      assert(
        (old?.revision ?? 0) === expected &&
          g.revision === expected + 1 &&
          g.members.length === g.order.length &&
          g.members.every((m) => g.order.includes(m)),
        'STALE',
      );
      g.members.forEach(subject);
      for (const ref of g.contracts) getContract(ref);
      if (old)
        for (const prior of old.members)
          if (!g.members.includes(prior)) {
            assert(
              !db.list<Obligation>('ar.obligation').some((o) => o.subject === prior && o.state === 'open') &&
                !changes().some((c) => c.state === 'proposed' && c.impact.includes(prior)),
              'OBLIGATION',
            );
          }
      db.put('ar.group', g.id, g);
      db.put('ar.group-log', g.id + '/' + g.revision, g);
      emit('GroupChanged', g.id, g.revision);
      return g;
    });
  }
  function integrate(key: string, input: Omit<Integration, 'accepted'>, revision: number) {
    admin();
    return db.command(actor, key, ['ar.integrate', input, revision], (emit) => {
      const g = db.need<Group>('ar.group', input.group);
      assert(g.revision === revision, 'STALE');
      const v = validate('ar12', { ...input, accepted: false });
      const versions = new Map(g.contracts.map((id) => [id, getContract(id).version]));
      const required = new Set(versions.values());
      v.accepted =
        v.inputs.length === g.members.length &&
        v.evidence.length >= g.members.length &&
        (!required.size ||
          (v.versions.length === required.size && v.versions.every((version) => required.has(version)))) &&
        g.members.every((m) =>
          getDependencies(m, true).every(
            (d) => d.ready && (!versions.has(d.object) || versions.get(d.object) === d.version),
          ),
        ) &&
        governance.verify?.(structuredClone(v), structuredClone(g)) === true;
      db.put('ar.integration', db.id(), v);
      emit(v.accepted ? 'IntegrationAccepted' : 'IntegrationRejected', g.id, revision);
      return v;
    });
  }
  function obligation(key: string, input: Obligation) {
    admin();
    return db.command(actor, key, ['ar.obligation', input], (emit) => {
      const o = validate('ar14', input),
        r = rel(o.relationship);
      const name = stamp([o.relationship, o.subject, o.reference]);
      assert(
        [r.source, r.target].includes(o.subject) &&
          (o.state === 'open'
            ? active(r) && !db.get('ar.obligation', name)
            : db.need<Obligation>('ar.obligation', name).state === 'open'),
        'OBLIGATION',
      );
      db.put('ar.obligation', name, o);
      emit('ObligationChanged', r.id);
      return o;
    });
  }
  return Object.freeze({
    registerSubject,
    proposeRelationship,
    queryGraph,
    getContract,
    proposeChange,
    validateContract,
    submitOpinion,
    approve,
    publishVersion,
    analyzeImpact: (a: Agreement) => {
      admin();
      return impact(validate('ar05', a));
    },
    activateRelationship: (k: string, id: string, v: number) => lifecycle(k, id, v, 'active'),
    suspendRelationship: (k: string, id: string, v: number) => lifecycle(k, id, v, 'suspended'),
    resumeRelationship: (k: string, id: string, v: number) => lifecycle(k, id, v, 'active'),
    closeRelationship: (k: string, id: string, v: number) => lifecycle(k, id, v, 'closed'),
    getRelationship: (id: string) => {
      const r = rel(id);
      assert(view(r), 'DENIED');
      return r;
    },
    getHistory: (id: string) =>
      db
        .list<Relationship>('ar.history')
        .filter((r) => r.id === id && view(r))
        .sort((a, b) => a.revision - b.revision),
    getChanges: () => changes().filter((c) => c.impact.some(member)),
    getDependencies,
    dependency,
    synchronize,
    ack,
    obligation,
    integrate,
    createGroup: (key: string, g: Group) => membership(key, g, 0),
    changeMembership: membership,
    getGroup: (id: string) => {
      const g = db.need<Group>('ar.group', id);
      assert(g.members.some(member), 'DENIED');
      return g;
    },
  });
}
export function createArcs(options: StoreOptions, governance?: Governance) {
  const db = openStore(options);
  return Object.freeze({
    bind: (actor: string) => bindArcs(db, actor, governance),
    close: db.close,
    checkpoint: db.checkpoint,
  });
}

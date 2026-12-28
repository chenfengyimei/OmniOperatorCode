import type { Store } from '@omnioperator/project-store';
import type {
  Intervention,
  Notice,
  Handoff,
  Task,
  Allocation,
  WorkerOutput,
  Acceptance,
  Requirement,
  Goal,
} from '@omnioperator/ow-contracts';
import type { Subject, Change } from '@omnioperator/ar-contracts';
import { ensure, fingerprint } from '@omnioperator/owa-core';
import type { evidence } from './evidence.js';
export interface Knowledge {
  id: string;
  version: number;
  kind: 'decision' | 'module' | 'solution' | 'milestone';
  summary: string;
  tags: string[];
  visibility: string[];
  artifacts: string[];
  until: number;
}
export interface Publication {
  change: string;
  target: string;
  contract: string;
  digest: string;
  state: 'pending' | 'acknowledged';
}
const proofs = new WeakMap<Store, ReturnType<typeof evidence>>();
export function proofFor(db: Store) {
  const proof = proofs.get(db);
  ensure(proof, 'DENIED');
  return proof;
}
export function bindControls(db: Store, proof: ReturnType<typeof evidence>) {
  proofs.set(db, proof);
  const { owner, now } = db;
  function remember(key: string, row: Knowledge, expected: number) {
    return db.command(owner, key, ['remember', row, expected], (emit) => {
      const valid = (id: string) => typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id);
      ensure(
        valid(row.id) &&
          ['decision', 'module', 'solution', 'milestone'].includes(row.kind) &&
          row.version === expected + 1 &&
          (db.get<Knowledge>('knowledge', row.id)?.version ?? 0) === expected,
        'STALE',
      );
      ensure(
        row.until > now() &&
          row.tags.length <= 16 &&
          row.tags.every(valid) &&
          row.visibility.length > 0 &&
          row.visibility.every(valid) &&
          typeof row.summary === 'string' &&
          Buffer.byteLength(row.summary) <= 2048 &&
          row.summary.trim() &&
          !/(?:bearer\s+|oc_sk_|password\s*=|-----BEGIN)/i.test(row.summary),
        'INVALID',
      );
      for (const actor of row.visibility) for (const ref of row.artifacts) proof.artifact(ref, actor);
      const note: Knowledge = {
        id: row.id,
        kind: row.kind,
        version: row.version,
        tags: row.tags,
        visibility: row.visibility,
        summary: row.summary,
        until: row.until,
        artifacts: row.artifacts,
      };
      db.put('knowledge', row.id, note);
      db.put('knowledge-history', row.id + '/' + row.version, note);
      emit('KnowledgeRecorded', row.id, row.version);
      return fingerprint(note);
    });
  }
  function find(actor: string, tag: string) {
    return db
      .list<Knowledge>('knowledge')
      .filter((n) => {
        if (n.until <= now() || !n.visibility.includes(actor) || !n.tags.includes(tag)) return false;
        try {
          return n.artifacts.every((id) => !!proof.artifact(id, actor));
        } catch {
          return false;
        }
      })
      .map(({ summary, kind, version, id, artifacts }) => ({ summary, kind, version, id, artifacts }));
  }
  function pending(actor: string, target: string) {
    const s = db.need<Subject>('ar.subject', target);
    ensure(s.owner === actor, 'DENIED');
    return db.list<Publication>('ar.outbox').filter((n) => n.target === target && n.state === 'pending');
  }
  function acknowledge(actor: string, key: string, input: Publication) {
    return db.command(actor, key, ['publication', input], (emit) => {
      const n = pending(actor, input.target).find((row) => row.change === input.change);
      ensure(n && fingerprint(n) === fingerprint(input), 'STALE');
      const c = db.need<Change>('ar.change', n.change);
      ensure(c.state === 'published' && c.candidate.digest === n.digest, 'INVALID');
      db.put('ar.outbox', n.change + '/' + n.target, { ...n, state: 'acknowledged' });
      emit('PublicationReceived', n.change);
      return n.digest;
    });
  }
  function explain(id: string) {
    const t = db.need<Task>('task', id),
      g = db.need<Goal>('revision', t.goalId + '/' + t.goalRevision);
    const attempts = db
      .list<Allocation>('allocation')
      .filter((a) => a.taskId === id)
      .sort((a, b) => a.generation - b.generation);
    return {
      task: t,
      requirement: db.need<Requirement>('requirement', g.requirement),
      attempts,
      decisions: db.list<Acceptance>('decision-history').filter((a) => a.taskId === id),
      interventions: db.list<Intervention>('intervention').filter((i) => i.taskId === id),
      handoffs: db.list<Handoff>('handoff').filter((h) => h.taskId === id),
      suggestions: t.assignment ? (db.get<WorkerOutput>('output', t.assignment)?.requests ?? []) : [],
    };
  }
  function health() {
    const alerts = db.list<string | null>('alert').filter((v): v is string => v !== null),
      pending = db
        .list<Notice>('notice')
        .filter((n) => ['queued', 'delivered'].includes(n.state) && now() < n.until);
    const unknown = db
      .list<{ id: string; used?: unknown; unknown?: boolean }>('meter')
      .filter((m) => !m.used || m.unknown);
    return {
      sequence: db.tail(),
      generation: db.generation,
      alerts,
      pendingMessages: pending.map((n) => n.id),
      reservedOrUnknown: unknown.map((m) => m.id),
      stopped: !!db.get('control', 'stop'),
    };
  }
  return Object.freeze({ remember, find, pending, acknowledge, explain, health });
}
export const controls = new WeakMap<object, ReturnType<typeof bindControls>>();

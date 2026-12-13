import { preparePublication, reconcileRemotes, type Publication } from '@omnioperator/git-governance';
import { validate, transition, type Delivery } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';

export interface PublicationIntent {
  repository: string;
  target: string;
  candidate: string;
  expected: string;
  remotes: readonly [string, string];
  scope: string;
  deadline: number;
}
export interface PublicationPort {
  now(): number;
  approved(approval: string): boolean;
  ancestor(from: string, to: string): boolean;
  read(remote: string, target: string): Promise<string | undefined>;
  // Approval references and request keys must go to a pre-bound execution client.
  submit(rows: readonly Publication[]): Promise<void>;
  inspect(key: string): Promise<'stopped' | 'unsubmitted' | 'unknown'>;
}
export interface Slot<T> {
  read(): T | undefined;
  compareAndSet(previous: T | undefined, next: T): void;
}
type Batch = { rows: Publication[]; attempt: number };
export function publication(spec: PublicationIntent, port: PublicationPort, store: Slot<Batch>) {
  const { repository, target, candidate, expected, scope, deadline, remotes } = structuredClone(spec);
  requireThat(
    remotes.length === 2 &&
      new Set(remotes).size === 2 &&
      remotes.every((n) => /^[a-z][a-z0-9-]{0,31}$/.test(n)),
  );
  function create(remote: string, attempt: number) {
    return preparePublication(
      { action: 'push', repository, target, candidate, expected, remote },
      scope + '-' + attempt,
      deadline,
      remotes,
    );
  }
  const initial = remotes.map((name) => create(name, 0));
  function current() {
    const value = store.read() ?? { attempt: 0, rows: initial };
    requireThat(value.rows.length === 2 && [0, 1].includes(value.attempt), 'CONFLICT');
    for (const [i, row] of value.rows.entries()) {
      const remote = remotes[i];
      requireThat(remote && row.plan.remote === remote, 'CONFLICT');
      const valid = [0, value.attempt].some((n) => {
        const original = create(remote, n);
        return (
          original.key === row.key &&
          original.approval === row.approval &&
          Object.entries(original.plan).every(([k, v]) => row.plan[k as keyof Publication['plan']] === v)
        );
      });
      requireThat(valid, 'CONFLICT');
    }
    return structuredClone(value);
  }
  async function inspect() {
    const stored = store.read();
    const prior = current(),
      next = structuredClone(prior);
    if (!stored) return reconcileRemotes(next.rows, remotes);
    for (const row of next.rows) {
      if (!['sent', 'review', 'verified', 'unchanged'].includes(row.state)) continue;
      const remote = row.plan.remote;
      requireThat(remote);
      let state: Awaited<ReturnType<PublicationPort['inspect']>>, actual: string | undefined;
      try {
        state = await port.inspect(row.key);
        actual = await port.read(remote, target);
      } catch {
        row.state = 'review';
        continue;
      }
      if (!actual || state === 'unknown') row.state = 'review';
      else if (actual === candidate && state === 'stopped') row.state = 'verified';
      else if (actual === expected && state === 'unsubmitted') row.state = 'unchanged';
      else row.state = actual === expected ? 'review' : 'conflict';
    }
    store.compareAndSet(prior, next);
    return reconcileRemotes(next.rows, remotes);
  }
  function propose(repair = false) {
    const prior = current();
    if (!repair) return prior.rows;
    requireThat(
      prior.attempt === 0 &&
        prior.rows.filter((r) => r.state === 'verified').length === 1 &&
        prior.rows.some((r) => r.state === 'unchanged'),
      'REVIEW',
    );
    return prior.rows.map((r) => (r.state === 'unchanged' ? create(r.plan.remote ?? '', 1) : r));
  }
  async function publish(repair = false) {
    const before = store.read(),
      rows = propose(repair);
    requireThat(!before || repair, 'CONFLICT');
    const pending = rows.filter((r) => r.state === 'prepared');
    if (repair && before) {
      const failed = before.rows.find((r) => r.state === 'unchanged');
      requireThat(failed && (await port.inspect(failed.key)) === 'unsubmitted', 'REVIEW');
    }
    requireThat(pending.length === (repair ? 1 : 2) && port.ancestor(expected, candidate), 'DENIED');
    for (const row of rows) {
      requireThat(row.plan.remote);
      requireThat(
        (await port.read(row.plan.remote, target)) === (row.state === 'verified' ? candidate : expected),
        'CONFLICT',
      );
    }
    requireThat(port.now() < deadline && pending.every((r) => port.approved(r.approval)), 'DENIED');
    const intent = {
      attempt: repair ? 1 : 0,
      rows: rows.map((r) => (r.state === 'prepared' ? { ...r, state: 'sent' as const } : r)),
    };
    store.compareAndSet(before, intent);
    try {
      await port.submit(structuredClone(pending));
    } catch {
      // A missing reply cannot establish failure. Reconcile the same references without resubmission.
    }
    return inspect();
  }
  return Object.freeze({ propose, publish, inspect, current });
}

export interface WritePort {
  authorized(record: Delivery, action: 'apply' | 'undo'): boolean;
  observe(): Promise<{ identity: string; tree: string; index: string; references: string }>;
  submit(record: Delivery, action: 'apply' | 'undo'): Promise<void>;
  stopped(id: string, action: 'apply' | 'undo'): Promise<boolean>;
}
export type Baseline = Awaited<ReturnType<WritePort['observe']>>;
export function delivery(raw: Delivery, baseline: Baseline, port: WritePort, store: Slot<Delivery>) {
  const original = validate('pd20', raw);
  const base = structuredClone(baseline);
  requireThat(
    original.state === 'prepared' && base.tree === original.base && original.base !== original.candidate,
  );
  function current() {
    const r = validate('pd20', store.read() ?? original);
    requireThat(
      r.project === original.project &&
        r.id === original.id &&
        r.approval === original.approval &&
        r.base === original.base &&
        r.candidate === original.candidate,
      'CONFLICT',
    );
    return r;
  }
  async function matches(tree: string) {
    const actual = await port.observe();
    return (
      actual.identity === base.identity &&
      actual.index === base.index &&
      actual.references === base.references &&
      actual.tree === tree
    );
  }
  async function inspect() {
    const r = current();
    if (r.state !== 'applying' && r.state !== 'restoring') return r;
    const apply = r.state === 'applying';
    const stopped = await port.stopped(r.id, apply ? 'apply' : 'undo');
    if (!stopped) return r;
    const known = await matches(apply ? r.candidate : r.base);
    const next = {
      ...r,
      state: transition('DeliveryStatus', r.state, known ? (apply ? 'applied' : 'restored') : 'review'),
    };
    store.compareAndSet(r, next);
    return next;
  }
  async function execute(action: 'apply' | 'undo') {
    const previous = store.read(),
      r = current();
    requireThat(action === 'apply' ? r.state === 'prepared' : r.state === 'applied', 'CONFLICT');
    requireThat(await matches(action === 'apply' ? r.base : r.candidate), 'CONFLICT');
    requireThat(port.authorized(structuredClone(r), action), 'DENIED');
    const next = {
      ...r,
      state: transition('DeliveryStatus', r.state, action === 'apply' ? 'applying' : 'restoring'),
    };
    store.compareAndSet(previous, next);
    try {
      await port.submit(structuredClone(next), action);
    } catch {
      return current();
    }
    return inspect();
  }
  return { execute, inspect, current };
}

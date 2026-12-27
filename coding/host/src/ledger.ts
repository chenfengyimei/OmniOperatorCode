import { stores, staging, type Material, type Staging } from './staging.js';
import { join } from 'node:path';
import { openStore } from '@omnioperator/project-store';
import { hash, must, textDigest } from '@omnioperator/cp-core';
import { validate, type View } from '@omnioperator/protocols';

interface Intent {
  key: string;
  kind: 'read' | 'edit' | 'test' | 'worktree' | 'stdio' | 'command';
  scope: string;
  workspace: string;
  actor: string;
  request: string;
  input: string;
  before: string;
  after: string;
}
interface Fact extends Intent {
  state: 'pending' | 'settled' | 'rejected';
  operationId?: string;
  receipt?: string;
}
export function openEngineeringLedger(project: string, owner: string, privateRoot?: string) {
  must(validate('Id', project).ok && validate('Id', owner).ok);
  const db = openStore({
    projectId: hash(['engineering-v1', project]),
    owner: hash(owner),
    ...(privateRoot ? { directory: join(privateRoot, 'engineering-v1') } : {}),
  });
  const stage: Staging = {
    lookup(key) {
      const row = db.get<Fact>('invocations', key),
        material = db.get<Material>('material', key);
      if (
        row?.state !== 'settled' ||
        !['edit', 'worktree'].includes(row.kind) ||
        !row.operationId ||
        !row.receipt ||
        !material
      )
        return;
      must(
        row.scope === material.scope &&
          row.actor === material.actor &&
          row.workspace === material.workspace &&
          (row.kind === 'worktree' ? row.after === row.before : row.after === material.after) &&
          row.before === material.before,
        'CORRUPT',
      );
      return { material, head: row.after, operation: row.operationId, receipt: row.receipt };
    },
    blobs: () => new Set(db.list<Material>('material').flatMap((m) => [m.blob, ...(m.pages ?? [])])),
  };
  const accounts = new Set<string>();
  function usageJournal(id: string) {
    must(validate('Id', id).ok && !accounts.has(id), 'CONFLICT');
    accounts.add(id);
    const read = () => db.get<string>('usage', id);
    return Object.freeze({
      project,
      read,
      replace(expected: string | undefined, next: string) {
        must(read() === expected, 'STALE');
        const version = textDigest(next),
          prior = expected === undefined ? null : textDigest(expected);
        db.command('usage', hash([id, version, prior]), { id, version, prior }, (emit) => {
          must(read() === expected, 'STALE');
          db.put('usage', id, next);
          emit('modelUsage', id);
        });
        must(read() === next, 'STALE');
      },
    });
  }
  const pending = (workspace: string) =>
    db.list<Fact>('invocations').filter((r) => r.workspace === workspace && r.state === 'pending');
  function check(workspace: string, current: string) {
    const head = db.get<string>('snapshot', workspace);
    must(!pending(workspace).length, 'BLOCKED');
    must(!head || head === current, 'STALE');
  }
  function begin(raw: Intent) {
    const { key, kind, scope, workspace, actor, request, input, before, after } = raw;
    const r = { key, kind, scope, workspace, actor, request, input, before, after };
    must(
      [key, scope, request, input, before, after].every((v) => validate('Digest', v).ok) &&
        validate('Id', workspace).ok &&
        validate('Id', actor).ok &&
        ['read', 'edit', 'test', 'worktree', 'stdio', 'command'].includes(kind),
    );
    must(kind === 'edit' || before === after);
    must(!db.get('invocations', key), 'CONFLICT');
    check(workspace, before);
    const candidate = stage.pending;
    delete stage.pending;
    db.command('worker', key, r, (emit) => {
      if (stage.prepare && (kind === 'edit' || kind === 'worktree')) {
        must(
          candidate &&
            candidate.key === key &&
            candidate.workspace === workspace &&
            candidate.scope === scope &&
            candidate.actor === actor &&
            candidate.before === before &&
            (kind === 'worktree' ? candidate.after !== after : candidate.after === after),
          'MISSING_MATERIAL',
        );
        db.put('material', key, candidate);
      }
      db.put('invocations', key, { ...r, state: 'pending' });
      emit('intent', key);
    });
  }
  function finish(
    key: string,
    scope: string,
    state: 'rejected' | 'settled',
    op?: string,
    receipt?: string,
    current?: string,
  ) {
    const r = db.need<Fact>('invocations', key);
    must(r.scope === scope && (!op || validate('Id', op).ok));
    if (state === 'settled')
      must(op && receipt && validate('Digest', receipt).ok && current === r.after, 'UNKNOWN');
    const fact = { ...r, state, ...(op ? { operationId: op } : {}), ...(receipt ? { receipt } : {}) };
    db.command('settlement', key, fact, (emit) => {
      must(r.state === 'pending', 'CONFLICT');
      db.put('invocations', key, fact);
      db.put('snapshot', r.workspace, state === 'settled' ? r.after : r.before);
      emit(state, key);
    });
  }
  const settle = (key: string, scope: string, op: string, receipt: string, current: string) =>
    finish(key, scope, 'settled', op, receipt, current);
  const reject = (key: string, scope: string, op?: string) => finish(key, scope, 'rejected', op);
  /** The inspector is bound by the trusted host to the original subject. Never submit on missing or held receipts. */
  async function recover(
    workspace: string,
    inspect: (actor: string, key: string) => Promise<View | undefined>,
    verify: (intent: Readonly<Intent>, receiptDigest: string) => Promise<string | undefined>,
  ) {
    for (const row of pending(workspace)) {
      const v = await inspect(row.actor, row.key);
      if (
        !v ||
        !validate('View', v).ok ||
        v.phase !== 'settled' ||
        v.cleanup !== 'clear' ||
        !v.receipt ||
        v.id !== v.receipt.operationId ||
        v.receipt.effect === 'unknown'
      )
        continue;
      if (v.receipt.reason !== 'succeeded') {
        if (v.receipt.effect === 'none') reject(row.key, row.scope, v.id);
        continue;
      }
      if (row.kind === 'edit' && v.receipt.effect !== 'applied') continue;
      const d = v.receipt.result;
      if (typeof d !== 'string' || !validate('Digest', d).ok) continue;
      const actual = await verify(structuredClone(row), d);
      if (actual === row.after) settle(row.key, row.scope, v.id, d, actual);
    }
    return pending(workspace);
  }
  const ledger = {
    project,
    usageJournal,
    check,
    begin,
    settle,
    reject,
    pending,
    recover,
    checkpoint: db.checkpoint,
    events: db.events,
    close: db.close,
  };
  staging.set(ledger, stage);
  stores.set(ledger, db);
  return ledger;
}
export type EngineeringLedger = ReturnType<typeof openEngineeringLedger>;

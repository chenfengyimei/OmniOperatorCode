import { lstatSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { staging, observations } from './staging.js';
import { readResult } from './result.js';
export { prepareIsolatedAction, type IsolatedAction } from './actions.js';
import * as P from '@omnioperator/protocols';
import { validate } from '@omnioperator/cp-contracts';
import {
  treeDigest,
  textDigest,
  openTree,
  must,
  pathOf,
  hash,
  bindScope,
  type FileEntry,
  type Change,
} from '@omnioperator/cp-core';

import { bindDevelopment } from '@omnioperator/rt-adapters/coding-v2';

export { openEngineeringLedger, type EngineeringLedger } from './ledger.js';
export type { Options } from './options.js';
import type { Options } from './options.js';
type Proof = { key: string; operationId: string; digest: string };
type Pending = {
  kind: string;
  binding: string;
  files: FileEntry[];
  file?: string;
  suite?: string;
  compact?: boolean;
  change?: Change;
  patch?: string;
  revision: number;
};
const hex = /^[a-f0-9]{64}$/;
function exact(a: unknown, b: unknown) {
  must(hash(a) === hash(b), 'UNKNOWN');
}
const fields = {
  read: ['file'],
  edit: ['file', 'expected', 'before', 'after'],
  test: ['suite'],
};
type Name = keyof typeof fields;
function spec(name: Name) {
  const keys = fields[name];
  return {
    name,
    description: {
      read: 'Read a relative UTF-8 file and its current digest.',
      edit: 'Replace unique text after a read. Supply its expected digest.',
      test: 'Run a named test suite against the current candidate.',
    }[name],
    parameters: JSON.stringify({
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(
        keys.map((k) => [k, { type: 'string', maxLength: 2048, minLength: k === 'after' ? 0 : 1 }]),
      ),
      required: keys,
    }),
  };
}
/** Trusted assembly for one worker and one bounded candidate. Never return this object to a model. */
export function createCodingHost(input: Options) {
  const { host, client, grantId, targetId, current, now, outputs } = input;
  const [scope, subject, suites] = structuredClone([input.scope, input.subject, input.suites] as const);
  must(scope.actor === subject.principalId && scope.project === subject.spaceId);
  const ledger = input.ledger;
  if (ledger) must(ledger.project === scope.project);
  const guard = bindScope(scope, now, current);
  const root = lstatSync(outputs);
  must(root.isDirectory() && outputs === realpathSync(outputs) && !process.platform.startsWith('win'));
  const id = root.dev + '/' + root.ino;
  const matches = (p: string, w: boolean) =>
    (w ? scope.write : scope.read).some((r) => r === '.' || p === r || p.startsWith(r + '/'));
  const live = () => current() === guard.binding && now() < scope.expires;
  must(input.entries.every(([path]) => matches(pathOf(path), false)));
  const tree = openTree(scope.workspace, scope.actor, input.entries, (p, w) => live() && matches(p, w));
  if (ledger) ledger.check(scope.workspace, tree.digest());
  const targets = new Map<string, string>();
  const pending = new Map<string, Pending>(),
    results = new Map<string, Proof & { view: string; kind: Name }>();
  const fileEntries = () => tree.list().map((p) => [p, tree.read(p)] as const);
  function build(kind: Name, key: string, raw: Readonly<Record<string, unknown>>): P.Result<P.Request> {
    try {
      must(live() && hex.test(key) && !pending.size && !results.has(key));
      must(
        fields[kind].length === Object.keys(raw).length &&
          fields[kind].every((k) => Object.hasOwn(raw, k) && typeof raw[k] === 'string'),
      );
      const args = raw as Record<string, string>;
      const files = fileEntries();
      const requested = kind === 'test' ? files.map((f) => f[0]) : [pathOf(args['file'] ?? '')];
      const auth = guard.authorize({
        tool: kind,
        mode: kind === 'edit' ? 'write' : 'read',
        paths: requested,
        inputDigest: hash([raw, tree.digest()]),
      });
      const info: Pending = { kind, binding: auth.digest, files, revision: tree.revision() };
      const plan: Record<string, unknown> = { key, kind };
      if (kind === 'test') {
        const suite = args['suite'] ?? '';
        must(Object.hasOwn(suites, suite));
        info.suite = suite;
        const command = validate('cp12', suites[suite]);
        must(
          command.cwd === '.' &&
            command.timeoutMs <= 3500 &&
            !command.shell &&
            !command.environmentRefs.length &&
            ['node', 'python', 'go', 'rustc', 'gcc'].includes(command.program),
        );
        plan['command'] = command;
        plan['files'] = files;
      } else {
        const file = pathOf(args['file'] ?? ''),
          old = tree.read(file);
        info.file = file;
        plan['file'] = file;
        plan['files'] = [[file, old]];
        if (kind === 'edit') {
          const change: Change = {
            kind: 'edit',
            value: validate('cp10', {
              path: file,
              expected: args['expected'],
              before: args['before'],
              after: args['after'],
            }),
          };
          const preview = tree.preview(key, [change]);
          info.change = change;
          info.patch = preview.digest;
          info.files = preview.files;
          plan['old'] = old;
          plan['updated'] = new Map(preview.files).get(file);
        }
      }
      if (kind !== 'test') {
        const file = info.file;
        must(file);
        const text = new Map(info.files).get(file);
        must(text !== undefined);
        if (Buffer.byteLength(JSON.stringify({ key, result: { file, text } })) > 4000) {
          // A compact stopped receipt must still agree with the exact authorized snapshot.
          if (kind === 'read')
            must(
              Buffer.byteLength(JSON.stringify({ file, digest: textDigest(text), text })) <= 8192,
              'LIMIT',
            );
          plan['receipt'] = 'sha256-v1';
          info.compact = true;
        }
      }
      const arg = JSON.stringify(plan);
      must(Buffer.byteLength(arg) < 24000, 'LIMIT');
      const chunks = arg.match(/.{1,1800}/gu);
      must(chunks && chunks.join('') === arg);
      const accepted = host.register({
        subject,
        key,
        generation: scope.generation,
        assignment: scope.assignment,
        scope: guard.binding,
        timeoutMs: 8000,
        expires: scope.expires,
        args: chunks,
      });
      if (accepted.ok) {
        try {
          if (ledger && kind === 'edit') {
            const stage = staging.get(ledger);
            if (stage?.prepare)
              stage.pending = stage.prepare(
                {
                  key,
                  scope: guard.binding,
                  actor: scope.actor,
                  workspace: scope.workspace,
                  before: tree.digest(),
                  after: treeDigest(info.files),
                },
                info.files,
              );
          }
          ledger?.begin({
            key,
            kind,
            scope: guard.binding,
            workspace: scope.workspace,
            actor: scope.actor,
            request: hash(accepted.value),
            input: info.binding,
            before: tree.digest(),
            after: treeDigest(info.files),
          });
        } catch {
          host.retire(key);
          return P.fail('BLOCKED');
        }
        pending.set(key, info);
      }
      return accepted;
    } catch {
      return P.fail('DENIED');
    }
  }
  function capture(kind: Name, proof: Proof) {
    const { key, digest } = proof;
    const prior = results.get(key);
    if (prior) {
      must(prior.digest === digest && prior.operationId === proof.operationId);
      return;
    }
    const p = pending.get(key);
    must(live() && p?.kind === kind && p.revision === tree.revision());
    const raw = readResult(outputs, id, key, digest);
    let view: string;
    if (kind === 'test') {
      must(['passed', 'failed', 'inconclusive'].includes(raw.status) && hex.test(raw.outputDigest));
      must(
        (raw.exit === null || Number.isInteger(raw.exit)) &&
          (raw.status === 'inconclusive' || (raw.status === 'passed') === (raw.exit === 0)),
      );
      exact(raw, { status: raw.status, exit: raw.exit, outputDigest: raw.outputDigest });
      view = JSON.stringify({ ...raw, candidate: tree.digest() });
    } else {
      const file = p.file;
      must(file);
      const text = new Map(p.files).get(file);
      must(text !== undefined);
      exact(
        raw,
        p.compact
          ? { file, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') }
          : { file, text },
      );
      if (p.change && p.patch) tree.commit(key, [p.change], p.revision, p.patch);
      const observation = tree.observe(file);
      view = JSON.stringify({
        file,
        digest: observation.digest,
        ...(kind === 'read' ? { text: tree.read(file) } : { candidate: tree.digest() }),
      });
    }
    ledger?.settle(key, guard.binding, proof.operationId, proof.digest, tree.digest());
    const target = p.file ?? p.suite;
    must(target);
    targets.set(key, target);
    results.set(key, { ...proof, view, kind });
    pending.delete(key);
    host.retire(key);
  }
  const bindings = (Object.keys(fields) as Name[])
    .filter((n) => scope.tools.includes(n))
    .map((kind) =>
      bindDevelopment({
        client,
        grantId,
        bindingDigest: hash([guard.binding, targetId, grantId]),
        workspace: scope.workspace,
        targetId,
        spec: spec(kind),
        admit: (key, raw) => build(kind, key, raw),
        collect(key, op) {
          if (op.result?.status === 'ok') {
            must(op.operationId && op.result.digest);
            capture(kind, { key, operationId: op.operationId, digest: op.result.digest });
          } else if (op.result?.effect === 'none') {
            ledger?.reject(key, guard.binding, op.operationId);
            pending.delete(key);
            host.retire(key);
          } else throw Error('UNKNOWN');
        },
        read(ref) {
          must(live(), 'STALE');
          const row = results.get(ref.key);
          must(row?.operationId === ref.operationId && row.digest === ref.digest, 'UNKNOWN');
          return row.view;
        },
      }),
    );
  const job = {
    bindings,
    facts(): {
      test?: { status: string; candidate: string; exit: number | null; outputDigest: string };
      key: string;
      operationId: string;
      digest: string;
      kind: 'read' | 'edit' | 'test';
    }[] {
      must(live());
      return [...results.values()].map(({ key, operationId, digest, kind, view }) => ({
        key,
        operationId,
        digest,
        kind,
        ...(kind === 'test'
          ? {
              test: JSON.parse(view) as {
                status: string;
                candidate: string;
                exit: number | null;
                outputDigest: string;
              },
            }
          : {}),
      }));
    },
    inspect: () => ({ pending: [...pending.keys()], settled: [...results.keys()] }),
    candidate() {
      must(!pending.size && live());
      ledger?.check(scope.workspace, tree.digest());
      return { files: fileEntries(), digest: tree.digest(), revision: tree.revision() };
    },
  };
  observations.set(job, targets);
  return job;
}

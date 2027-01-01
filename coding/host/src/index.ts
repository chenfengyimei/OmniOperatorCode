import { lstatSync, realpathSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { candidateScope } from './candidate-scope.js';
import { staging, observations, snapshots, type ObservedTarget } from './staging.js';
import { readCandidateState, readResult } from './result.js';
export { prepareIsolatedAction, type IsolatedAction } from './actions.js';
import * as P from '@omnioperator/protocols';
import { validate } from '@omnioperator/cp-contracts';
import {
  developmentLimits,
  isFixedProgram,
  treeDigest,
  textDigest,
  openTree,
  must,
  pathOf,
  hash,
  type FileEntry,
  type Change,
} from '@omnioperator/cp-core';

import { bindDevelopment } from '@omnioperator/rt-adapters/coding-v2';

export { openEngineeringLedger, type EngineeringLedger } from './ledger.js';
export type { Options } from './options.js';
import type { Options } from './options.js';
import { diagnosticBinding, diagnosticView } from './diagnostics.js';
type Proof = { key: string; operationId: string; digest: string };
type CandidateOptions = Options & {
  extendedChecks?: boolean;
  diagnosticBytes?: number;
  diagnosticOutput?: (value: string) => string;
  observeDiagnostic?: Parameters<typeof diagnosticBinding>[5];
  emptyDiagnostic?: boolean;
  additionalChecks?: (files: string[]) => { covers: string[]; commands: Options['suites'][string][] };
};
type Pending = {
  kind: Name;
  binding: string;
  files: FileEntry[];
  file?: string;
  suite?: string;
  covers?: string[];
  compact?: boolean;
  change?: Change;
  patch?: string;
  read?: { offset: number; limit: number; total: number };
  revision: number;
};
const hex = /^[a-f0-9]{64}$/;
// Keep the projected JSON envelope within RT04's 65536 character ceiling even
// when source text contains many quotes and backslashes. Callers can page
// through a file with the returned `next` cursor.
const maxReadWindow = 16 * 1024;
const defaultReadWindow = 12 * 1024;
const continuation = (value: number) => (value & 0xc0) === 0x80;
function readWindow(
  text: string,
  offset = 0,
  limit = defaultReadWindow,
  pageBytes?: number,
): { value: string; offset: number; limit: number; end: number; total: number } {
  const bytes = Buffer.from(text, 'utf8');
  must(Number.isSafeInteger(offset) && offset >= 0 && offset <= bytes.length, 'INVALID');
  must(Number.isSafeInteger(limit) && limit > 0 && limit <= maxReadWindow, 'INVALID');
  // Cursors are byte offsets. Normalize both ends so a page never splits a
  // UTF-8 code point. If the requested page is smaller than one code point,
  // return that code point so a caller can still make progress.
  let start = offset;
  while (start > 0 && start < bytes.length && continuation(bytes[start] ?? 0)) start--;
  let end = Math.min(bytes.length, start + limit);
  while (end > start && end < bytes.length && continuation(bytes[end] ?? 0)) end--;
  if (end === start && start < bytes.length) {
    end++;
    while (end < bytes.length && continuation(bytes[end] ?? 0)) end++;
  }
  const value = bytes.subarray(start, end).toString('utf8');
  // RT09 counts the serialized message, including the two nested JSON
  // strings. Apply the model's page budget before sending the guest a byte
  // range. The same range must be used when authenticating its receipt.
  const view = JSON.stringify({ text: value });
  if (
    limit > 4 &&
    (Buffer.byteLength(view) > 12 * 1024 ||
      (pageBytes !== undefined &&
        Buffer.byteLength(JSON.stringify({ content: JSON.stringify({ untrustedData: view }) })) > pageBytes))
  )
    return readWindow(text, start, Math.floor(limit / 2), pageBytes);
  return { value, offset: start, limit, end, total: bytes.length };
}
function exact(actual: unknown, expected: unknown) {
  must(hash(actual) === hash(expected), 'UNKNOWN');
}
const fields = {
  read: ['file'],
  edit: ['file', 'expected', 'before', 'after'],
  create: ['file', 'text'],
  test: ['suite'],
};
type Name = keyof typeof fields;
function spec(name: Name, pinned: boolean) {
  const keys = fields[name];
  return {
    name,
    description: {
      read: 'Read a UTF-8 file and its digest. Use next as the byte offset of the next page, until next reaches total.',
      edit: 'Replace unique text after a read. Supply its expected digest.',
      create: 'Create a new UTF-8 file inside the worker module root.',
      test: 'Run a named test suite against the current candidate.',
    }[name],
    parameters: JSON.stringify({
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries([
        ...keys.map((k) => [
          k,
          {
            type: 'string',
            // A pinned job sends only fragments. Keep the previous declaration
            // for inline jobs which also send the original file.
            // CP10 requires a full digest. Reject unbound provider shorthand
            // during pure argument validation, before issuing an intent.
            // RT07 counts 16,384 code points including escaped JSON, the
            // path, digest and old fragment. Check the complete call too.
            maxLength:
              k === 'expected' ? 64 : k === 'after' ? (pinned ? 14000 : 12000) : k === 'text' ? 12000 : 4096,
            minLength: k === 'expected' ? 64 : k === 'after' ? 0 : 1,
          },
        ]),
        ...(name === 'read'
          ? [
              ['offset', { type: 'integer', minimum: 0, maximum: developmentLimits.fileBytes }],
              ['limit', { type: 'integer', minimum: 1, maximum: maxReadWindow }],
            ]
          : []),
      ]),
      required: keys,
    }),
  };
}
/** Trusted assembly for one worker and one bounded candidate. Never return this object to a model. */
export function createCodingHost(input: Options) {
  const { host, client, grantId, targetId, current, now, outputs } = input;
  const snapshot = snapshots.get(input.entries);
  if (snapshot) must(treeDigest(input.entries) === snapshot.tree, 'CONFLICT');
  const extendedChecks = !!snapshot && (input as CandidateOptions).extendedChecks === true;
  // All fixed checks use the same ten-minute ceiling. The previous 3.5-second
  // default made ordinary compilers fail before the isolated guest could run.
  const commandLimit = developmentLimits.checkMs;
  const { additionalChecks, diagnosticOutput, observeDiagnostic, emptyDiagnostic }: CandidateOptions = input;
  const diagnosticBytes = (input as CandidateOptions).diagnosticBytes ?? 3200;
  must(
    Number.isSafeInteger(diagnosticBytes) &&
      diagnosticBytes >= 3200 &&
      diagnosticBytes <= developmentLimits.diagnosticBytes &&
      (diagnosticBytes === 3200 || (diagnosticOutput && snapshot && diagnosticBytes <= snapshot.pageBytes)),
    'LIMIT',
  );
  const [scope, subject, suites] = structuredClone([input.scope, input.subject, input.suites] as const);
  must(scope.actor === subject.principalId && scope.project === subject.spaceId);
  const ledger = input.ledger;
  if (ledger) must(ledger.project === scope.project);
  const guard = candidateScope(scope, now, current);
  const root = lstatSync(outputs);
  must(root.isDirectory() && outputs === realpathSync(outputs));
  const id = root.dev + '/' + root.ino;
  const live = () => current() === guard.binding && now() < scope.expires;
  must(input.entries.every(([path]) => guard.original(pathOf(path))));
  const tree = openTree(scope.workspace, scope.actor, input.entries, (p, w) => live() && guard.allowed(p, w));
  if (ledger) ledger.check(scope.workspace, tree.digest());
  const targets = new Map<string, ObservedTarget>();
  const pending = new Map<string, Pending>(),
    results = new Map<string, Proof & { view: string; projected?: string; kind: Name }>();
  // A container invocation starts from immutable inputs. Persisting this
  // private state file in the bound output directory carries the current
  // candidate to the next invocation without putting a whole source tree in
  // every request frame.
  const stateFile = snapshot ? 'candidate-state.json' : undefined;
  let stateDigest: string | undefined;
  const fileEntries = () => tree.list().map((p) => [p, tree.read(p)] as const);
  function sameEntries(actual: unknown, expected: readonly FileEntry[]) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    const map = new Map<string, string>();
    for (const item of actual) {
      if (
        !Array.isArray(item) ||
        item.length !== 2 ||
        typeof item[0] !== 'string' ||
        typeof item[1] !== 'string' ||
        map.has(item[0])
      )
        return false;
      map.set(item[0], item[1]);
    }
    return expected.every(([name, text]) => map.get(name) === text) && map.size === expected.length;
  }
  function verifyState(changed?: readonly FileEntry[]) {
    if (!snapshot) return;
    // Only an admitted edit or creation may establish a new state digest.
    const state = readCandidateState(outputs, id, changed ? undefined : (stateDigest ?? snapshot.digest));
    if (changed) must(sameEntries(state.files, changed), 'CONFLICT');
    stateDigest = state.digest;
  }
  function build(kind: Name, key: string, raw: Readonly<Record<string, unknown>>): P.Result<P.Request> {
    try {
      must(live() && hex.test(key) && !pending.size && !results.has(key));
      const keys = Object.keys(raw);
      const validReadKeys =
        kind === 'read' &&
        keys.length >= 1 &&
        keys.length <= 3 &&
        keys.every((k) => ['file', 'offset', 'limit'].includes(k));
      must(
        kind === 'read'
          ? validReadKeys &&
              typeof raw['file'] === 'string' &&
              (raw['offset'] === undefined ||
                (Number.isSafeInteger(raw['offset']) && (raw['offset'] as number) >= 0)) &&
              (raw['limit'] === undefined ||
                (Number.isSafeInteger(raw['limit']) && (raw['limit'] as number) > 0))
          : fields[kind].length === keys.length &&
              fields[kind].every((k) => Object.hasOwn(raw, k) && typeof raw[k] === 'string'),
      );
      const args = raw as Record<string, string | number>;
      const files = fileEntries();
      const requested = kind === 'test' ? files.map((f) => f[0]) : [pathOf(String(args['file'] ?? ''))];
      const auth = guard.authorize({
        tool: kind,
        mode: kind === 'read' || kind === 'test' ? 'read' : 'write',
        paths: requested,
        inputDigest: hash([textDigest(JSON.stringify(raw)), tree.digest()]),
      });
      const info: Pending = { kind, binding: auth.digest, files, revision: tree.revision() };
      const plan: Record<string, unknown> = { key, kind };
      let operationTimeout = snapshot ? 60000 : 8000;
      if (stateFile && stateDigest) {
        plan['state'] = { file: stateFile, digest: stateDigest };
      } else if (snapshot) {
        plan['snapshot'] = { file: 'candidate.json', digest: snapshot.digest };
      }
      if (kind === 'test') {
        const suite = String(args['suite'] ?? '');
        must(Object.hasOwn(suites, suite));
        info.suite = suite;
        const command = validate('cp12', suites[suite]);
        must(
          command.cwd === '.' &&
            command.timeoutMs <= commandLimit &&
            !command.shell &&
            !command.environmentRefs.length &&
            isFixedProgram(command.program),
        );
        plan['command'] = command;
        // The sandbox policy and kernel each reserve ten seconds around the
        // guest window. Keep the full receipt margin instead of truncating it
        // at the guest's own timeout.
        operationTimeout =
          (extendedChecks ? developmentLimits.testWindowMs : command.timeoutMs) +
          developmentLimits.receiptMarginMs;
        if (extendedChecks) {
          plan['testWindowMs'] = developmentLimits.testWindowMs;
          if (diagnosticOutput && suite === 'unit') {
            plan['failureOutput'] = true;
            if (diagnosticBytes > 3200) plan['excerptBytes'] = diagnosticBytes;
          }
        }
        const extra = additionalChecks?.(requested);
        if (extra?.covers.length) {
          const authorized = new Set(requested);
          must(extra.commands.length && extra.covers.every((file) => authorized.has(file)), 'DENIED');
          plan['checks'] = extra.commands.map((raw) => {
            const item = validate('cp12', raw);
            must(
              item.cwd === '.' &&
                item.timeoutMs <= commandLimit &&
                !item.shell &&
                !item.environmentRefs.length &&
                isFixedProgram(item.program),
              'DENIED',
            );
            return item;
          });
          info.covers = [...extra.covers];
        }
        // The first invocation receives the authenticated candidate snapshot.
        // Subsequent invocations receive the state written by the prior guest.
        // Neither path should duplicate the complete tree in the request frame.
        if (!snapshot) plan['files'] = files;
      } else {
        const file = pathOf(String(args['file'] ?? '')),
          old = kind === 'create' ? undefined : tree.read(file);
        if (kind === 'create') must(guard.dynamic(file), 'DENIED');
        info.file = file;
        plan['file'] = file;
        if (kind === 'read') {
          must(old !== undefined);
          const window = readWindow(
            old,
            typeof args['offset'] === 'number' ? args['offset'] : 0,
            typeof args['limit'] === 'number' ? args['limit'] : defaultReadWindow,
            snapshot?.pageBytes,
          );
          info.read = { offset: window.offset, limit: window.limit, total: window.total };
          plan['offset'] = window.offset;
          plan['limit'] = window.limit;
        }
        if (!snapshot)
          plan['files'] = kind === 'create' ? files.slice(0, 1) : old !== undefined ? [[file, old]] : [];
        if (kind === 'edit') {
          const change: Change = {
            kind: 'edit',
            // The tree validates every CP10 fragment before registration.
            value: {
              path: file,
              expected: raw['expected'] as string,
              before: raw['before'] as string,
              after: raw['after'] as string,
            },
          };
          const preview = tree.preview(key, [change]);
          info.change = change;
          info.patch = preview.digest;
          info.files = preview.files;
          // The candidate snapshot already carries the original file. Send
          // only the exact edit fragment to the guest instead of duplicating
          // both the old and the complete updated file in the execution frame.
          plan['before'] = args['before'];
          plan['after'] = args['after'];
        } else if (kind === 'create') {
          const text = args['text'];
          must(typeof text === 'string' && text.length > 0);
          const change: Change = { kind: 'create', path: file, text };
          const preview = tree.preview(key, [change]);
          info.change = change;
          info.patch = preview.digest;
          info.files = preview.files;
          plan['text'] = text;
          info.compact = Buffer.byteLength(JSON.stringify({ key, result: { file, text } })) > 4000;
          if (info.compact) plan['receipt'] = 'sha256-v1';
        }
      }
      if (kind !== 'test') {
        const file = info.file;
        must(file);
        const fullText = new Map(info.files).get(file);
        const text =
          kind === 'read' && info.read && fullText !== undefined
            ? readWindow(fullText, info.read.offset, info.read.limit).value
            : fullText;
        must(text !== undefined);
        if (Buffer.byteLength(JSON.stringify({ key, result: { file, text } })) > 4000) {
          // A compact stopped receipt must still agree with the exact authorized snapshot.
          // Large file results use the bounded digest receipt. The full text is
          // rehydrated from the immutable host tree after the guest proves that
          // the exact bytes were observed. Do not reject a valid source merely
          // because the compact receipt was selected.
          plan['receipt'] = 'sha256-v1';
          info.compact = true;
        }
      }
      let arg = JSON.stringify(plan);
      // Large compiler plans repeat the fixed program for many files. Keep
      // the transport frame bounded and verify the decoded plan in the guest.
      if (extendedChecks && kind === 'test' && Buffer.byteLength(arg) > 60000) {
        must(Buffer.byteLength(arg) <= 64 * 1024 * 1024, 'LIMIT');
        const pack = (text: string) =>
          JSON.stringify({ key, kind, checksGzip: gzipSync(text).toString('base64') });
        const compressed = pack(arg);
        if (Buffer.byteLength(compressed) <= 60000) arg = compressed;
        else {
          // Random file names compress poorly. The guest has the same sealed
          // tree, so use its sorted path indices and verify the expanded bytes.
          const slots = new Map(requested.toSorted().map((f, i) => ['./' + f, i]));
          const checksSha256 = createHash('sha256').update(arg).digest('hex');
          arg = pack(
            JSON.stringify({ ...plan, checksSha256 }, (key, value) =>
              key === 'args' && Array.isArray(value) ? value.map((item) => slots.get(item) ?? item) : value,
            ),
          );
        }
      }
      must(Buffer.byteLength(arg) <= 60000, 'LIMIT');
      const chunks = arg.match(/.{1,1800}/gsu);
      must(chunks && chunks.join('') === arg);
      const accepted = host.register({
        subject,
        key,
        generation: scope.generation,
        assignment: scope.assignment,
        scope: guard.binding,
        // A large managed tree may need to be materialized even for a one-line
        // edit. Tests use the fixed command or extended suite window.
        timeoutMs: operationTimeout,
        expires: scope.expires,
        args: chunks,
      });
      if (accepted.ok) {
        try {
          if (ledger && (kind === 'edit' || kind === 'create')) {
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
            kind: kind === 'create' ? 'edit' : kind,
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
    } catch (e) {
      const reason = e instanceof Error ? e.message : '';
      if (reason === 'STALE' || reason === 'AMBIGUOUS' || reason === 'CONFLICT') return P.fail('CONFLICT');
      if (reason === 'LIMIT' || reason === 'INVALID') return P.fail(reason);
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
    const raw = readResult(outputs, id, key, digest, kind === 'test' && diagnosticBytes > 3200);
    let view: string;
    let projected: string | undefined;
    if (kind === 'test') {
      const { status, exit, outputDigest, output, truncated } = raw;
      must(typeof outputDigest === 'string' && hex.test(outputDigest));
      must(
        exit === null
          ? status === 'inconclusive'
          : Number.isInteger(exit) &&
              exit >= 0 &&
              exit <= 255 &&
              status === (exit === 0 ? 'passed' : 'failed'),
      );
      const fact = { status, exit, outputDigest };
      const candidate = tree.digest();
      // Never persist stdout in facts or a model transcript. Only the same
      // live binding can rehydrate a screened failure from the sealed result.
      if (
        extendedChecks &&
        diagnosticOutput &&
        p.suite === 'unit' &&
        status === 'failed' &&
        Object.hasOwn(raw, 'output')
      ) {
        must(
          typeof output === 'string' &&
            output.isWellFormed() &&
            Buffer.byteLength(JSON.stringify(output)) <= diagnosticBytes &&
            typeof truncated === 'boolean',
          'UNKNOWN',
        );
        exact(raw, { ...fact, output, truncated });
        projected = diagnosticView(
          { ...fact, candidate, output: diagnosticOutput(output), truncated },
          diagnosticBytes,
        );
      } else exact(raw, fact);
      // Tests also run against the candidate snapshot. Verify the state file
      // before accepting their receipt so a tampered or stale state cannot be
      // carried into the next read/edit invocation.
      verifyState();
      view = JSON.stringify({ ...fact, candidate });
    } else {
      const file = p.file;
      must(file);
      const fullText = new Map(p.files).get(file);
      must(fullText !== undefined);
      const text =
        kind === 'read' && p.read ? readWindow(fullText, p.read.offset, p.read.limit).value : fullText;
      exact(
        raw,
        p.compact
          ? { file, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') }
          : { file, text },
      );
      // The guest must have persisted exactly the candidate that this host
      // operation authorizes.  This check prevents a stale initial snapshot
      // or an unrelated output file from being accepted as current state.
      verifyState(p.change ? p.files : undefined);
      if (p.change && p.patch) tree.commit(key, [p.change], p.revision, p.patch);
      const observation = tree.observe(file);
      const next = p.read ? Math.min(p.read.total, p.read.offset + Buffer.byteLength(text)) : undefined;
      view = JSON.stringify({
        file,
        digest: observation.digest,
        ...(kind === 'read'
          ? {
              ...(p.read && p.read.total > Buffer.byteLength(text)
                ? {
                    offset: p.read.offset,
                    next,
                    total: p.read.total,
                    partDigest: createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex'),
                  }
                : {}),
              text,
            }
          : { candidate: tree.digest() }),
      });
    }
    ledger?.settle(key, guard.binding, proof.operationId, proof.digest, tree.digest());
    const target = p.file ?? p.suite;
    must(target);
    targets.set(key, { target, kind, ...(p.covers && { covers: p.covers }) });
    results.set(key, { ...proof, view, kind, ...(projected && { projected }) });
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
        spec: spec(kind, !!snapshot),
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
          return row.projected ?? row.view;
        },
      }),
    );
  if (diagnosticOutput) {
    must(
      snapshot &&
        stateFile &&
        (process.platform === 'linux' || process.platform === 'win32') &&
        scope.tools.includes('read') &&
        (scope.tools.includes('edit') ||
          (!!observeDiagnostic && !scope.write.length && !scope.tools.includes('create'))),
      'DENIED',
    );
    bindings.push(
      diagnosticBinding(
        input,
        guard,
        id,
        () => {
          must(live() && !pending.size, 'STALE');
          if (stateDigest) verifyState();
          return {
            candidate: tree.digest(),
            paths: tree.list(),
            source: stateDigest
              ? { state: { file: stateFile, digest: stateDigest } }
              : { snapshot: { file: 'candidate.json', digest: snapshot.digest } },
          };
        },
        diagnosticOutput,
        observeDiagnostic,
        emptyDiagnostic,
        diagnosticBytes,
      ),
    );
  }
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
        // The frozen host projection predates the private create verb. A
        // created file is an edit of the candidate from the perspective of
        // this legacy read-only facts view. Internal worker evidence retains
        // the original create operation before projection.
        kind: kind === 'create' ? 'edit' : kind,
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

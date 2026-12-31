import {
  diagnosticArguments,
  type FileEntry,
  replaceExact,
  textDigest,
  treeDigest,
} from '@omnioperator/cp-core';
import { cleanText, publicPath, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import type { ModelSource } from '@omnioperator/rt-gateway';
import { matchesCommandObservation, matchesObservation } from '@omnioperator/rt-gateway/observation-v1';
import {
  type WorkerStep,
  type WorkerThread,
  workerPageSize,
  workerStep37 as workerStep,
} from '@omnioperator/wb-contracts';
import {
  behaviorTest,
  checkSuite,
  type creationTarget,
  creationTargets,
  extendedRegression,
  fitsEditArguments,
  groupSuite,
  hasComponents,
  maxBuildFileBytes,
  nodeTest,
  nodeTestSuite,
  nodeTestSyntax,
  type Regression,
  starterContent,
  testLabel,
  timedSuite,
  withinRoots,
} from './build-files.js';
import { isDiagnosticShell, isDigest, validCheck, validCode } from './diagnostics.js';
import { checksum } from './link.js';
import { hunk, recentReviews, reviewChange } from './review.js';
import { observationSnapshot, proofSnapshot } from './verification.js';
import { callPage, detailKey, detailSize, pageStart, storedMessages } from './worker-pages.js';
import { sourceText } from './workspace.js';

type Scope = Parameters<typeof creationTarget>[0] & {
  project: string;
  files: string[];
  writable: string[];
  createRoots?: string[];
  suite: unknown;
  diagnostic?: string;
  verification?: string;
  commandOnly?: 'command' | 'test';
  regression?: Regression;
  checkBase?: string[];
};
type Call = WorkerThread['calls'][number];
type Request = Parameters<ModelSource['stream']>[0];
type Recorded = {
  binding: string;
  source?: string;
  patch?: string;
  created?: true;
  test?: string;
  testExit?: number | null;
  regressions?: string[];
  auxiliary?: true;
  bash?: { command: string; commandDigest?: string; exit: number | null };
};
type History = { project: string; run: string; offset?: number; steps: Record<number, Recorded> };

function safe(text: string, limit: number) {
  requireThat(typeof text === 'string' && text.length <= limit);
  if (text.trim()) return cleanText(text);
  requireThat(/^[\t\n\r ]*$/.test(text));
  return text;
}

// Code receipts may contain CRLF and can be larger than the web projection's
// display field. Validate untrusted text while retaining line endings and
// return a deterministic excerpt when a fallback view is too large.
function codeExcerpt(text: string, limit: number) {
  requireThat(typeof text === 'string' && text.isWellFormed());
  // Screen the full value before cutting an excerpt so a sensitive
  // assignment crossing the cut cannot leak a prefix.
  const normalized = text.replaceAll('\r\n', '\n');
  safe(normalized, normalized.length);
  if (text.length <= limit) return text;
  const suffix = '\n[truncated]';
  const end = limit - suffix.length;
  const prefix = text.slice(0, end);
  const value = (prefix.isWellFormed() ? prefix : prefix.slice(0, -1)) + suffix;
  return value;
}

// Join the NEXT tool response to the exact call made by this developer.
// Keep bounded file views and screened Bash commands. IDs, raw output and system messages
// are never part of the saved detail. A display failure cannot block work.
export function stepRecorder(db: Journal, run: string, base?: readonly FileEntry[]) {
  let history: History = { project: db.project, run, offset: 0, steps: {} };
  function record(ordinal: number, detail: Recorded) {
    const offset = pageStart(ordinal, detailSize);
    if (history.offset !== offset) history = { project: db.project, run, offset, steps: {} };
    history.steps[ordinal] = detail;
  }
  // Never reconstruct a page from a live workspace. Keep an in-memory view
  // of the approved snapshot and advance it only on matching edit receipts.
  const current = new Map(base);
  const reads = new Map<string, string>();
  let pending:
    | {
        id: string;
        hash: string;
        ordinal: number;
        call: Call;
        name: Call['name'] | 'create' | 'bash';
        original?: string;
      }
    | undefined;
  return {
    sent(ordinal: number, call: Call, id: string, raw: string, rawName?: string) {
      pending = undefined;
      // Providers can reuse IDs in a later batch. Only the immediately
      // following exchange can answer this ordinal, even when the ID repeats.
      if (!id) return;
      try {
        const name = rawName === 'create' || rawName === 'bash' ? rawName : call.name;
        pending = {
          id,
          ordinal,
          call,
          name,
          hash: digest(JSON.parse(raw)),
          // Keep one bounded original in memory until the next exchange.
          // Neither stdin nor the raw arguments are journalled here.
          ...(((name === 'edit' && fitsEditArguments(raw)) ||
            (name === 'bash' && raw.length >= 1024 && Array.from(raw).length <= 16384)) && { original: raw }),
        };
      } catch {
        // Invalid or incomplete calls have no attributable result.
      }
    },
    received(request: Request) {
      const ref = pending;
      pending = undefined;
      if (!ref) return false;
      try {
        const output = request.messages.at(-1);
        const previous = request.messages.at(-2);
        const call = previous?.calls?.[0];
        if (
          output?.role !== 'tool' ||
          previous?.role !== 'assistant' ||
          previous.calls?.length !== 1 ||
          !call ||
          call.id !== ref.id ||
          output.callId !== ref.id ||
          (call.name !== ref.name && !(call.name === 'definition' && ref.name === 'symbols'))
        )
          return false;
        let args = JSON.parse(call.arguments);
        const receipt = JSON.parse(output.content);
        if (
          receipt.callId !== ref.id ||
          receipt.status !== 'ok' ||
          !['none', 'applied'].includes(receipt.effect)
        )
          return false;
        if (digest(args) !== ref.hash) {
          const matches = ref.name === 'bash' ? matchesCommandObservation : matchesObservation;
          if (!ref.original || !matches(ref.original, call.arguments)) return false;
          args = JSON.parse(ref.original);
        }
        const detail: Recorded = { binding: digest(ref.call) };
        const file = ref.call.file;
        const name = ref.name;
        if (['symbols', 'definition', 'skill', 'mcp_query'].includes(name)) {
          // Results and arguments from extensions can contain arbitrary
          // private text. Record only that the original invocation returned.
          detail.auxiliary = true;
          record(ref.ordinal, detail);
          return true;
        }
        const result = JSON.parse(receipt.untrustedData);
        const spec = db.get<{ spec: Scope }>('disclosure', run)?.spec;
        const inCreateRoots = (path: string) =>
          !spec?.files.includes(path) && withinRoots(path, spec?.createRoots);
        if (name === 'bash') {
          if (
            !isDiagnosticShell(spec?.diagnostic) ||
            typeof args.command !== 'string' ||
            !validCheck('bash', result)
          )
            return false;
          // Only the screened command and its exit are retained. Never save stdout, stderr or environment variables.
          const input = diagnosticArguments(args);
          const context = [
            ...(input.cwd !== undefined ? ['cwd=' + JSON.stringify(input.cwd)] : []),
            ...(input.timeoutMs !== undefined ? ['timeoutMs=' + input.timeoutMs] : []),
            ...(input.stdin !== undefined ? ['stdin=…'] : []),
          ];
          const label = context.length ? '# ' + context.join(' · ') + '\n' : '';
          detail.bash = {
            command: codeExcerpt(label + input.command.replaceAll('\r\n', '\n'), 3072),
            // Keep the full command identity for recovery matching without
            // exposing the command itself in Main's bounded projection.
            commandDigest: digest(context.length ? input : input.command),
            exit: result.exit,
          };
        } else if (name === 'test') {
          if (
            args.suite !== 'unit' ||
            !validCheck('test', result) ||
            (result.output !== undefined &&
              (!isDiagnosticShell(spec?.diagnostic) ||
                spec?.verification ||
                !extendedRegression(spec?.regression)))
          )
            return false;
          detail.test = digest([result.candidate, result.status, result.exit, result.outputDigest]);
          detail.testExit = result.exit;
          if (spec?.regression && current.size && treeDigest([...current]) === result.candidate) {
            const tests = [...current.keys()].filter((f) => behaviorTest(f, spec.regression));
            if (tests.length) detail.regressions = tests;
          }
        } else if (file && publicPath(file) && args.file === file && result.file === file) {
          if (name === 'create') {
            if (!spec || !inCreateRoots(file) || spec.files.includes(file) || current.has(file)) return false;
            const text = args.text;
            if (
              typeof text !== 'string' ||
              !text.length ||
              text.includes('\0') ||
              !text.isWellFormed() ||
              result.digest !== textDigest(text)
            )
              return false;
            cleanText(text);
            detail.created = true;
            detail.patch = codeExcerpt(hunk('', text), 65536);
            current.set(file, text);
          } else if (name === 'read') {
            const source = codeExcerpt(result.text, 65536);
            reads.delete(file);
            if (result.partDigest !== undefined) {
              if (
                !Number.isSafeInteger(result.offset) ||
                result.offset < 0 ||
                !Number.isSafeInteger(result.total) ||
                result.total > maxBuildFileBytes ||
                result.next !== result.offset + Buffer.byteLength(source) ||
                result.next > result.total ||
                result.offset > (args.offset ?? 0) ||
                (args.offset ?? 0) - result.offset > 3 ||
                checksum(source) !== result.partDigest ||
                !/^[a-f0-9]{64}$/.test(result.digest)
              )
                return false;
              const pinned = current.get(file);
              if (pinned !== undefined) {
                const bytes = Buffer.from(pinned);
                if (
                  bytes.length !== result.total ||
                  textDigest(pinned) !== result.digest ||
                  !bytes.subarray(result.offset, result.next).equals(Buffer.from(source))
                )
                  return false;
                // A page boundary can split a sensitive assignment. Screen
                // the original before saving any substring for display.
                codeExcerpt(pinned, pinned.length);
                reads.set(file, pinned);
              }
              detail.source = source;
            } else {
              if (textDigest(source) !== result.digest || (current.has(file) && current.get(file) !== source))
                return false;
              reads.set(file, source);
              current.set(file, source);
              detail.source = source;
            }
          } else if (name === 'edit') {
            const left = reads.get(file);
            reads.delete(file);
            if (left === undefined) return false;
            const right = replaceExact(left, {
              path: file,
              expected: args.expected,
              before: args.before,
              after: args.after,
            });
            if (textDigest(right) !== result.digest) return false;
            codeExcerpt(right, right.length);
            if (!spec || (!spec.writable.includes(file) && !inCreateRoots(file))) return false;
            if (creationTargets(spec).includes(file) && left === starterContent(file)) detail.created = true;
            detail.patch = codeExcerpt(hunk(detail.created ? '' : left, right), 65536);
            current.set(file, right);
          } else return false;
        } else return false;
        record(ref.ordinal, detail);
        return true;
      } catch {
        return false;
      }
    },
    save() {
      db.put(...detailKey(run, history.offset ?? 0), {
        payload: history,
        seal: digest(history),
      });
    },
  };
}

// Only render a pinned check when it exactly matches a known product template.
// Custom suites can contain sensitive arguments and are never echoed.
function commandFor(spec: Scope, tests?: string[]) {
  const primary = spec.checkBase ?? spec.files;
  const jsx = hasComponents(spec.files);
  const group = primary.every(publicPath) ? groupSuite(primary, jsx) : undefined;
  for (const file of spec.files) {
    if (!publicPath(file)) continue;
    try {
      const cmd =
        group && digest(timedSuite(group, spec.regression)) === digest(spec.suite)
          ? group
          : spec.regression && nodeTest(file) && !primary.length
            ? nodeTestSyntax(file)
            : checkSuite(file, spec.writable.includes(file), spec.target?.lines, jsx);
      if (digest(timedSuite(cmd, spec.regression)) !== digest(spec.suite)) continue;
      if (extendedRegression(spec.regression) && tests?.length && !tests.every(nodeTest)) {
        const labels = tests.map(testLabel);
        return safe([...new Set(labels)].join(' + ') + ' · ' + tests.join(', '), 3072);
      }
      // Report the reproducible regression command for a matching candidate.
      // Its exit status is always that of the complete unit suite.
      const shown = tests?.length && spec.regression ? nodeTestSuite(tests) : cmd;
      const quoted = shown.args.map((arg) =>
        /^[a-z0-9_./=-]+$/i.test(arg) ? arg : "'" + arg.replaceAll("'", "'\\''") + "'",
      );
      return safe([shown.program, ...quoted].join(' '), 3072);
    } catch {
      // A different entry may be the selected test.
    }
  }
  return null;
}

// An old operation can identify a snapshot by its original result digest.
// Never substitute a file from the current working directory for that read.
function matches(op: { key: string; digest: string }, file: string, text: string) {
  const full = JSON.stringify({ key: op.key, result: { file, text } });
  const compact = JSON.stringify({
    key: op.key,
    result: { file, bytes: Buffer.byteLength(text), sha256: checksum(text) },
  });
  return op.digest === checksum(full) || op.digest === checksum(compact);
}

function detailPage(db: Journal, run: string, offset: number, legacy: boolean) {
  type Entry = { payload: History; seal: string };
  const block = db.get<Entry>(...detailKey(run, offset));
  // Older single-record histories had no offset. Never take a record from
  // another step page to fill a gap in a new history.
  const stored = block ?? (offset && legacy ? db.get<Entry>('worker-steps', run) : undefined);
  if (stored)
    requireThat(
      (block ? (stored.payload.offset ?? 0) === offset : !stored.payload.offset) &&
        stored.payload.run === run &&
        stored.payload.project === db.project &&
        digest(stored.payload) === stored.seal,
      'REVIEW',
    );
  return block || stored?.payload.offset === undefined ? stored?.payload.steps : undefined;
}

function recordedStep(db: Journal, run: string, call: Call, ordinal: number, legacy: boolean) {
  const item = detailPage(db, run, pageStart(ordinal, detailSize), legacy)?.[ordinal];
  if (item) requireThat(item.binding === digest(call), 'CONFLICT');
  return item;
}

// Decorate the public list only. Sealed calls, detail reads and Worker
// activity retain their original identities and do not depend on WB versions.
export function terminalCalls(
  db: Journal,
  run: string,
  page: { calls: Call[]; terminals?: number[] },
  offset: number,
  legacy: boolean,
): Call[] {
  const { calls, terminals } = page;
  if (!calls.some((call) => call.name === 'other')) return calls;
  const spec = db.get<{ spec: Scope }>('disclosure', run)?.spec;
  if (spec?.project !== db.project || spec.verification || !isDiagnosticShell(spec.diagnostic)) return calls;
  const shell = spec.diagnostic === 'powershell-v1' ? 'powershell' : 'bash';
  const indices = terminals && new Set(terminals);
  if (indices)
    for (const i of indices) requireThat(Number.isSafeInteger(i) && calls[i]?.name === 'other', 'REVIEW');
  // Before the index existed only a bound, returned command identifies
  // the tool. Don't infer a shell from the file or the current engine.
  let block = -1;
  let details: ReturnType<typeof detailPage>;
  return calls.map((call, i) => {
    if (call.name !== 'other') return call;
    if (indices) return indices.has(i) ? { ...call, shell } : call;
    const ordinal = offset + i + 1;
    const start = pageStart(ordinal, detailSize);
    if (block !== start) {
      block = start;
      details = detailPage(db, run, start, legacy);
    }
    const item = details?.[ordinal];
    if (!item?.bash) return call;
    requireThat(item.binding === digest(call) && !item.test, 'CONFLICT');
    return { ...call, shell };
  });
}

// Inspect each sealed detail page once per snapshot. Recency limits only
// the sample, never the assignment history. File anchors and command
// identities are for host-side matching only.
export function workerActivity(
  db: Journal,
  thread: NonNullable<ReturnType<typeof storedMessages>>,
  recent: boolean,
) {
  const total = thread.count ?? thread.calls.length;
  const first = recent ? Math.max(0, total - 12) : total;
  const events = [];
  let block = -1;
  let details: ReturnType<typeof detailPage>;
  for (let offset = 0; offset < total; offset += workerPageSize) {
    for (const [i, call] of callPage(db, thread, offset).entries()) {
      const ordinal = offset + i + 1;
      const start = pageStart(ordinal, detailSize);
      if (block !== start) {
        details = detailPage(db, thread.run, start, false);
        block = start;
      }
      const item = details?.[ordinal];
      if (item) requireThat(item.binding === digest(call), 'CONFLICT');
      const name = item?.bash ? 'bash' : item?.created ? 'create' : call.name;
      requireThat(
        ['read', 'edit', 'create', 'bash', 'test', 'skill', 'symbols', 'mcp_query', 'other'].includes(name) &&
          (!item?.created || (call.name === 'edit' && !item.bash)),
        'CONFLICT',
      );
      const exit = item?.bash ? item.bash.exit : item?.testExit;
      if (item?.bash) requireThat(call.name === 'other' && !item.test, 'CONFLICT');
      if (item?.test) requireThat(call.name === 'test' && isDigest(item.test), 'CONFLICT');
      if (exit !== undefined) requireThat((item?.bash || item?.test) && validCode(exit), 'CONFLICT');
      // A clipped preview cannot identify a command. Keep digests on
      // the host, separate from the model-facing activity and WB response.
      const command = item?.bash?.commandDigest;
      const key = isDigest(command) ? command : name === 'test' && item?.test ? 'unit' : undefined;
      events.push({
        file: call.file,
        key,
        recent: ordinal > first,
        activity: { ordinal, name, returned: !!item, ...(exit !== undefined && { exit }) },
      });
    }
  }
  return events;
}

// A single developer has no module step. Only look up explicitly requested
// names, joining a successful create to its original call across page breaks.
export function createdByDeveloper(db: Journal, run: string, paths: string[]) {
  const index = storedMessages(db, run);
  if (!index) return [];
  const missing = new Set(paths);
  const total = index.count ?? index.calls.length;
  for (let start = pageStart(total, workerPageSize); start >= 0 && missing.size; start -= workerPageSize) {
    for (const [i, call] of callPage(db, index, start).entries()) {
      if (call.name !== 'edit' || !call.file || !missing.has(call.file)) continue;
      if (recordedStep(db, run, call, start + i + 1, false)?.created) missing.delete(call.file);
    }
  }
  return paths.filter((path) => !missing.has(path));
}

export function readWorkerStep(db: Journal, thread: WorkerThread, ordinal: number) {
  const { project, trust, generation, session, run, cursor, calls, operations } = thread;
  const call = calls[ordinal - 1 - (thread.page?.offset ?? 0)];
  requireThat(call && Number.isSafeInteger(ordinal) && ordinal >= 1, 'DENIED');
  const result: WorkerStep = {
    project,
    trust,
    generation,
    session,
    run,
    cursor,
    ordinal,
    ...call,
    status: 'requested',
    source: null,
    patch: null,
    command: null,
    exit: null,
    aggregate: false,
    created: false,
  };
  const item = recordedStep(db, run, call, ordinal, !thread.page);
  const spec = db.get<{ spec: Scope }>('disclosure', run)?.spec;
  if (!spec || spec.project !== project || spec.verification) return workerStep(result);
  const file = call.file;
  const inCreateRoots = (path: string) => !spec.files.includes(path) && withinRoots(path, spec.createRoots);
  if (file) requireThat(publicPath(file) && (spec.files.includes(file) || inCreateRoots(file)), 'DENIED');
  if (spec.commandOnly && db.get('observation-seal', run)) {
    // Only an operation paired by readWorkerThread may confirm a historical
    // exit. Never trust an isolated, stale step page on its own.
    requireThat(thread.page?.operations ?? operations.length, 'REVIEW');
    const proof = observationSnapshot(db, run, trust).observations[ordinal - 1];
    requireThat(proof, 'REVIEW');
    if (spec.commandOnly === 'test') {
      requireThat(call.name === 'test' && (!item || (item.test && item.testExit === proof.exit)), 'REVIEW');
      result.command = commandFor(spec, item?.regressions);
      if (proof.exit !== null) result.status = proof.exit === 0 ? 'passed' : 'failed';
    } else {
      requireThat(call.name === 'other' && (!item || item.bash?.exit === proof.exit), 'REVIEW');
      if (item?.bash) result.command = cleanText(item.bash.command);
      result.status = 'returned';
    }
    result.exit = proof.exit;
    return workerStep(result);
  }
  if (item?.auxiliary && ['symbols', 'skill', 'mcp_query'].includes(call.name)) result.status = 'returned';
  if (call.name === 'other' && item?.bash && isDiagnosticShell(spec.diagnostic)) {
    result.command = cleanText(item.bash.command);
    result.exit = item.bash.exit;
    result.status = 'returned';
  }
  if (call.name === 'test') result.command = commandFor(spec, item?.regressions);
  if (file && call.name === 'read' && item?.source !== undefined) {
    result.source = codeExcerpt(item.source, 65536);
    result.status = 'returned';
  }
  if (file && call.name === 'edit' && item?.patch && (spec.writable.includes(file) || inCreateRoots(file))) {
    result.patch = codeExcerpt(item.patch, 65536);
    result.created = !!item.created;
    result.status = 'returned';
  }
  // readWorkerThread has already checked the original receipt set. A single
  // matching test or an exact returned test digest is required for an exit.
  if (!(thread.page?.operations ?? operations.length) || result.status === 'returned')
    return workerStep(result);
  if (spec.commandOnly) return workerStep(result);
  const proof = proofSnapshot(db, run);
  const sameKind = proof.operations.filter((op) => op.kind === call.name);
  const single =
    !thread.page && calls.filter((c) => c.name === call.name).length === 1 && sameKind.length === 1;
  if (call.name === 'test') {
    const tests = sameKind.filter(
      ({ test }) =>
        test &&
        (item?.test
          ? item.test === digest([test.candidate, test.status, test.exit, test.outputDigest])
          : single),
    );
    const checked = tests.length === 1 && tests[0]?.test;
    if (
      checked &&
      (checked.status === 'passed' || checked.status === 'failed') &&
      checked.exit !== null &&
      Number.isSafeInteger(checked.exit) &&
      checked.exit >= 0 &&
      checked.exit <= 255 &&
      (checked.status === 'passed') === (checked.exit === 0)
    ) {
      result.exit = checked.exit;
      result.status = checked.status;
    }
  } else if (file && !item && single && call.name === 'read') {
    const undo = db.get<{ original: FileEntry[]; candidate: string }>('undo', run);
    const original = undo?.candidate === proof.candidate ? new Map(undo.original).get(file) : undefined;
    const final = new Map(db.need<{ files: FileEntry[] }>('candidate', run).files).get(file);
    const old = creationTargets(spec).includes(file)
      ? starterContent(file)
      : original !== undefined
        ? sourceText(Buffer.from(original, 'base64'))
        : undefined;
    for (const text of [old, final]) {
      if (text === undefined || !sameKind[0] || !matches(sameKind[0], file, text)) continue;
      result.source = codeExcerpt(text, 65536);
      result.status = 'returned';
      break;
    }
  } else if (file && !item && call.name === 'edit' && (spec.writable.includes(file) || inCreateRoots(file))) {
    const review = recentReviews(db, trust, run)[0];
    const change = review && reviewChange(db, review, file);
    if (change) {
      result.patch = codeExcerpt(change.patch, 65536);
      result.created = !!review && (review.create === file || !!review.creates?.includes(file));
      const text = new Map(db.need<{ files: FileEntry[] }>('candidate', run).files).get(file);
      result.aggregate = !(single && text !== undefined && sameKind[0] && matches(sameKind[0], file, text));
      if (!result.aggregate) result.status = 'returned';
    }
  }
  return workerStep(result);
}

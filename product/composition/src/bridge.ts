import { spawn } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { type FileEntry, hash, treeDigest } from '@omnioperator/cp-core';
import { validate } from '@omnioperator/pd-contracts';
import { caps, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import type { ModelBinding as ModelSettings } from '@omnioperator/wb-contracts';
import { creationTargets } from './build-files.js';
import { type Delta, receiveDelta } from './candidate-transfer.js';
import { type CaseView, readCases } from './cases.js';
import { diagnostics } from './diagnostics.js';
import {
  BuildStopped,
  checkReference,
  type Instrument,
  inputBinding,
  outputBinding,
  type Plan,
  pinnedEntries,
  prepareTeam,
} from './engineering.js';
import { declaration, projectPins } from './environment.js';
import { channel, checksum, executionRenewals, type pins, receiveReceipt, sendExecution } from './link.js';
import { engineeringOutputLimit, engineeringSource } from './main.js';
import { matchObservations, observationTool, type ExecutionObservation } from './execution-receipts.js';
import { projectMcp } from './mcp.js';
import { observeTask, observeWorker } from './observed-work.js';
import { recordReview, type Suite } from './review.js';
import { sendSnapshot } from './snapshot.js';
import { approvalDigest } from './turn-approval.js';
import { bridgeWindow } from './turn-budget.js';
import { type FailedTest, proofSnapshot } from './verification.js';
import {
  type CandidateReport,
  developerAssignment,
  type Issued,
  indexReceipts,
  matchReport,
  type StopProof,
} from './worker-receipts.js';
import { approvedWorkerHistory, observeMessages } from './worker-thread.js';

type Config = ReturnType<typeof pins>;
type Wire = Awaited<ReturnType<typeof channel>>;
function launch(cfg: Config) {
  const { program, home, instance, profile } = cfg;
  requireThat(
    typeof program === 'string' &&
      isAbsolute(program) &&
      realpathSync(program) === program &&
      lstatSync(program).isFile() &&
      checksum(readFileSync(program)) === cfg.launcher,
    'DENIED',
  );
  // Only a pinned lower-case SHA-256 can select a side-by-side kit.
  // No project paths or model data are used to construct the command.
  requireThat(typeof cfg.packageDigest === 'string' && /^[a-f0-9]{64}$/.test(cfg.packageDigest), 'DENIED');
  const kit = cfg.versioned ? 'omnicode-v2-' + cfg.packageDigest : 'omnicode-v2';
  const enter =
    'exec "$HOME/omnicode-v2/bin/node" "$HOME/' +
    kit +
    '/lib/node_modules/@omnioperator/product-host/dist/guest.js"';
  const args = ['/usr/bin/sg', 'docker', '-c', enter];
  const env: NodeJS.ProcessEnv = {};
  if (cfg.environment.platform === 'vz') {
    requireThat(
      basename(program) === 'limactl' &&
        typeof home === 'string' &&
        isAbsolute(home) &&
        realpathSync(home) === home,
      'DENIED',
    );
    const meta = join(home, instance, 'lima.yaml');
    requireThat(
      realpathSync(meta) === meta &&
        lstatSync(home).uid === process.getuid?.() &&
        !(lstatSync(home).mode & 0o022),
      'DENIED',
    );
    const raw = readFileSync(meta);
    const yaml = raw.toString('utf8');
    requireThat(
      checksum(raw) === profile &&
        /^vmType: vz$/m.test(yaml) &&
        /^mounts: \[\]$/m.test(yaml) &&
        /^ {2}forwardAgent: false$/m.test(yaml) &&
        (/^ {2}ignore: true$/m.test(yaml) ||
          /^portForwards:\n {2}- guestPortRange: \[1, 65535\]\n {4}guestIP: "0\.0\.0\.0"\n {4}ignore: true$/m.test(
            yaml,
          )),
      'DENIED',
    );
    env['HOME'] = homedir();
    env['LIMA_HOME'] = home;
    env['PATH'] = [dirname(program), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':');
    args.unshift('shell', '--workdir', '/tmp', instance, '--');
  } else {
    const root = process.env['SystemRoot'];
    requireThat(root && program.toLowerCase() === join(root, 'System32', 'wsl.exe').toLowerCase(), 'DENIED');
    env['SystemRoot'] = root;
    // WSL can expose read-only Windows driver mounts even with automount disabled.
    // Build a private root from explicit Linux directories. The guest repeats its
    // mount, interop and identity checks before accepting the first frame.
    args.splice(
      0,
      args.length,
      '--distribution',
      instance,
      '--user',
      'omnicode',
      '--cd',
      '/tmp',
      '--exec',
      '/usr/bin/bwrap',
      '--die-with-parent',
      '--unshare-pid',
      '--unshare-ipc',
      '--unshare-net',
      '--new-session',
      '--clearenv',
      '--setenv',
      'HOME',
      '/home/omnicode',
      '--setenv',
      'PATH',
      '/usr/bin:/bin',
      '--setenv',
      'LANG',
      'C',
      '--setenv',
      'TMPDIR',
      '/home/omnicode/.omnicode-v2',
      '--ro-bind',
      '/usr/bin',
      '/usr/bin',
      '--ro-bind',
      '/usr/lib/x86_64-linux-gnu',
      '/usr/lib/x86_64-linux-gnu',
      '--ro-bind',
      '/usr/lib64',
      '/usr/lib64',
      '--symlink',
      'usr/bin',
      '/bin',
      '--symlink',
      'usr/lib',
      '/lib',
      '--symlink',
      'usr/lib64',
      '/lib64',
      '--ro-bind',
      '/etc',
      '/etc',
      '--dev',
      '/dev',
      '--proc',
      '/proc',
      '--tmpfs',
      '/tmp',
      '--bind',
      '/home/omnicode',
      '/home/omnicode',
      '--bind',
      '/run/docker.sock',
      '/run/docker.sock',
      '--symlink',
      '/run',
      '/var/run',
      '--chdir',
      '/tmp',
      '/home/omnicode/omnicode-v2/bin/node',
      '/home/omnicode/omnicode-v2/lib/node_modules/@omnioperator/product-host/dist/guest.js',
    );
  }
  return spawn(program, args, { env, windowsHide: true, cwd: dirname(program), stdio: 'pipe' });
}
async function exchange<T>(
  cfg: Config,
  signal: AbortSignal,
  timeoutMs: number,
  run: (wire: Wire, info: Record<string, unknown>) => Promise<T>,
) {
  signal.throwIfAborted();
  const child = launch(cfg);
  const stop = () => {
    child.stdin.destroy();
    child.stdout.destroy();
    child.kill();
  };
  const exit = new Promise<number | null>((resolve) => {
    child.once('error', () => resolve(null));
    child.once('close', resolve);
  });
  // A wedged launcher has no active Worker or renewable heartbeat.
  // Do not leave it waiting for the full project grant.
  const hello = setTimeout(stop, 60_000);
  const timeout = setTimeout(stop, timeoutMs);
  child.stderr.resume();
  child.stdin.on('error', stop);
  signal.addEventListener('abort', stop, { once: true });
  try {
    const wire = await channel(child.stdout, child.stdin, cfg.secret, 'host');
    const info = await wire.read();
    clearTimeout(hello);
    requireThat(
      info['version'] === 2 &&
        info['platform'] === cfg.environment.platform &&
        info['machine'] === cfg.machine &&
        info['boot'] === cfg.boot &&
        info['packageDigest'] === cfg.packageDigest,
      'DENIED',
    );
    const result = await run(wire, info);
    child.stdin.end();
    requireThat((await exit) === 0, 'REVIEW');
    return result;
  } finally {
    clearTimeout(hello);
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
    if (child.exitCode === null) stop();
  }
}
type Receipt = {
  summaries?: CaseView[];
  ref: { binding: string; ref: Parameters<typeof checkReference>[0] };
  evidence: { binding: string; proofs: StopProof[]; observations?: ExecutionObservation[] };
  review?: { payload: { tests: Suite[] } };
  dependencies?: {
    task: string;
    run: string;
    goalRevision: number;
    planId: string;
    workstream: string;
    requires: string[];
  }[];
  tasks: { id: string; run: string; profile: string; state: string }[];
  workers: { id: string; run: string; taskId: string; state: string; generation: number }[];
  operations: (Issued & { assignment: string })[];
};
type Outcome = Receipt &
  (
    | { failure: BuildStopped['reason'] }
    | { observed: true }
    | {
        answer: string | FailedTest;
        candidate: {
          files: FileEntry[];
          report: CandidateReport;
          base: string;
        };
      }
  );
function saveReceipt(db: Journal, id: string, result: Receipt) {
  const { ref, evidence, operations, tasks, workers } = result;
  db.put('execution-ref', id, ref);
  db.put('execution-evidence', id, evidence);
  for (const op of operations) db.put('operation', op.key, op);
  if (result.summaries) {
    requireThat(
      result.summaries.length === tasks.length &&
        new Set(result.summaries.map((s) => s.task)).size === tasks.length,
      'REVIEW',
    );
    for (const item of result.summaries) {
      requireThat(
        tasks.some((t) => t.id === item.task),
        'REVIEW',
      );
      db.put('case-view', item.task, { task: item.task, ...readCases(item) });
    }
  }
  for (const task of tasks) {
    requireThat(task.run === id, 'REVIEW');
    observeTask(db, task);
  }
  if (result.dependencies !== undefined) {
    const ids = new Set(tasks.map((t) => t.id));
    requireThat(
      result.dependencies.length === ids.size &&
        new Set(result.dependencies.map((d) => d.task)).size === ids.size,
      'REVIEW',
    );
    for (const { task, run, goalRevision, planId, workstream, requires } of result.dependencies) {
      requireThat(
        ids.has(task) &&
          run === id &&
          Number.isSafeInteger(goalRevision) &&
          goalRevision > 0 &&
          typeof planId === 'string' &&
          typeof workstream === 'string' &&
          Array.isArray(requires) &&
          requires.length <= tasks.length &&
          requires.every((req) => ids.has(req) && req !== task),
        'REVIEW',
      );
      db.put('web-dependencies', task, { task, run, goalRevision, planId, workstream, requires });
    }
  }
  for (const worker of workers) {
    requireThat(worker.run === id, 'REVIEW');
    observeWorker(db, worker);
  }
  db.put('bridge-stop', id, { digest: digest(result), binding: ref.binding });
}
function accept(db: Journal, id: string, plan: Plan, approval: string, result: Outcome) {
  const { ref, evidence, review, workers, tasks, operations } = result;
  const version = ref.ref;
  const { spec } = plan;
  requireThat(
    checkReference(version) === ref.binding &&
      evidence.binding === ref.binding &&
      version.project === db.project &&
      version.job === id &&
      version.snapshot === spec.base &&
      version.manifest === spec.manifest &&
      version.workspaceRevision === spec.workspaceRevision &&
      version.approval === approval &&
      version.toolchain === hash([spec.image, spec.executableDigest, spec.suite]) &&
      version.inputs === inputBinding(spec) &&
      version.outputs === outputBinding(spec) &&
      version.delivery === hash(['candidate-only', id]),
    'REVIEW',
  );
  // A planning refusal is the only outcome without a developer. It must
  // carry neither allocations nor issued operations.
  const assignment =
    tasks.length || workers.length || operations.length ? developerAssignment(id, tasks, workers) : undefined;
  const receipts = indexReceipts(id, operations, evidence.proofs, assignment);
  for (const { key } of receipts.values()) requireThat(!db.get('operation', key), 'REVIEW');
  if ('failure' in result) {
    if (result.failure === 'PLAN_REJECTED' || (result.failure === 'BUDGET' && !tasks.length)) {
      requireThat(
        !spec.verification &&
          !spec.independentReview &&
          !spec.direct &&
          !review &&
          !('answer' in result) &&
          !('candidate' in result) &&
          !tasks.length &&
          !workers.length &&
          !operations.length,
        'REVIEW',
      );
      db.atomic(() => saveReceipt(db, id, result));
      throw new BuildStopped(result.failure);
    }
    const [task] = tasks;
    const [worker] = workers;
    requireThat(
      (result.failure === 'NO_CHANGE' ||
        result.failure === 'NO_PROGRESS' ||
        (result.failure === 'BUDGET' && task?.state === 'failed')) &&
        !spec.verification &&
        !spec.independentReview &&
        !spec.extras.length &&
        !spec.https &&
        !review &&
        !('answer' in result) &&
        !('candidate' in result) &&
        tasks.length === 1 &&
        task?.profile === 'developer' &&
        (task.state === 'failed' || task.state === 'replanning') &&
        workers.length === 1 &&
        worker?.taskId === task.id &&
        worker.state === 'settled',
      'REVIEW',
    );
    db.atomic(() => saveReceipt(db, id, result));
    throw new BuildStopped(result.failure);
  }
  if ('observed' in result) {
    requireThat(
      result.observed === true &&
        !review &&
        !('answer' in result) &&
        !('candidate' in result) &&
        tasks.length === 1 &&
        tasks[0]?.state === 'completed' &&
        workers.length === 1 &&
        assignment,
      'REVIEW',
    );
    matchObservations(spec, receipts, evidence.observations);
    db.atomic(() => saveReceipt(db, id, result));
    return 'Observed isolated execution';
  }
  requireThat(!spec.commandOnly && !evidence.observations, 'REVIEW');
  const { candidate, answer } = result;
  // A negative observation carries no PD19 review. The host also re-derives
  // the sole result from the original receipt before sealing it in runs.ts.
  const failed = typeof answer !== 'string';
  if (failed)
    requireThat(
      answer?.status === 'failed' &&
        !review &&
        spec.verification &&
        !spec.independentReview &&
        !spec.mandate &&
        !spec.writable.length &&
        !spec.extras.length &&
        candidate.report.candidate === spec.base &&
        operations.length === 1 &&
        operations[0]?.operation === answer.operation,
      'REVIEW',
    );
  else
    requireThat(review && answer === 'Verified isolated candidate ' + candidate.report.candidate, 'REVIEW');
  const requested = spec.mandate?.kinds ?? [];
  const takeover = requested.includes('takeover');
  const reviewer = tasks.find((t) => t.profile === 'reviewer');
  if (requested.length) {
    const summaries = result.summaries;
    requireThat(reviewer && summaries && summaries.length === 2, 'REVIEW');
    const cases = summaries.flatMap((s) => s.cases.map((i) => ({ ...i, task: s.task })));
    requireThat(
      cases.length === requested.length &&
        new Set(cases.map((i) => i.basis)).size === requested.length &&
        cases.every((i) => i.basis && /^[0-9a-f]{64}$/.test(i.basis)) &&
        requested.every((k) =>
          cases.some(
            (i) => i.kind === k && i.state === 'resolved' && (i.task === reviewer.id) === (k === 'takeover'),
          ),
        ),
      'REVIEW',
    );
    const handoffs = summaries.flatMap((s) => s.transfers);
    requireThat(handoffs.length === Number(takeover), 'REVIEW');
    if (takeover) {
      const cancelled = workers.filter((w) => w.state === 'cancelled');
      requireThat(
        cancelled.length === 1 &&
          cancelled[0]?.generation === 1 &&
          cancelled[0].taskId === reviewer.id &&
          workers.some(
            (w) =>
              w.taskId === reviewer.id &&
              w.generation === 2 &&
              w.state === 'settled' &&
              w.id !== cancelled[0]?.id,
          ) &&
          summaries
            .find((s) => s.task === reviewer.id)
            ?.transfers.some((h) => h.generation === 1 && h.checkpoint && h.operations === 0),
        'REVIEW',
      );
    }
  }
  requireThat(
    tasks.length === (spec.independentReview ? 2 : 1) &&
      workers.length === tasks.length + Number(takeover) &&
      tasks.every(
        (task) =>
          task.state === (failed ? 'replanning' : 'completed') &&
          workers.some((w) => w.state === 'settled' && w.taskId === task.id),
      ) &&
      tasks.some((t) => t.profile === 'developer') &&
      (!spec.independentReview || tasks.some((t) => t.profile === 'reviewer')) &&
      candidate.base === spec.base &&
      treeDigest(candidate.files) === candidate.report.candidate &&
      operations.length > 0,
    'REVIEW',
  );
  const source: FileEntry[] = plan.content.map((entry, i) => {
    const name = spec.files[i],
      bytes = plan.chunks.get(entry.name);
    requireThat(name && bytes, 'REVIEW');
    return [name, new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(bytes)];
  });
  requireThat(treeDigest(source) === spec.base, 'REVIEW');
  const tests = failed ? [answer] : review?.payload.tests;
  requireThat(tests, 'REVIEW');
  matchReport(receipts, candidate.report, tests, spec);
  let unchanged = false;
  db.atomic(() => {
    saveReceipt(db, id, result);
    db.put('candidate', id, candidate);
    if (!failed) {
      const changes = recordReview(
        db,
        id,
        source,
        candidate.files,
        spec.writable,
        candidate.report.candidate,
        evidence.proofs.map((p) => p.operation),
        tests,
        creationTargets(spec),
        spec.createRoots,
      );
      unchanged = !spec.verification && changes === 0;
    }
    if (failed) {
      const observed = proofSnapshot(db, id, true).failure;
      requireThat(observed && digest(answer) === digest(observed), 'REVIEW');
    }
  });
  // Older guests can report success for the unmodified baseline. Keep the
  // authenticated receipt but do not allow the host to seal that build.
  if (unchanged) throw new BuildStopped('NO_CHANGE');
  return answer;
}

export async function remoteBuild(
  directory: string,
  db: Journal,
  id: string,
  objective: string,
  s: ModelSettings,
  plan: Plan,
  meter: Instrument,
  signal: AbortSignal,
) {
  const trust = db.need<{ trust: number }>('binding', id).trust;
  const currentPins = () => projectPins(directory, declaration(directory, db.project), trust);
  const cfg = currentPins();
  const { spec, content } = plan;
  requireThat(
    spec.bridge?.proof === cfg.environment.proof &&
      (s.provider === 'local' ||
        ('disclose' in spec && spec.disclose === (s.provider === 'go' ? 'go' : 'remote'))),
    'DENIED',
  );
  const run = validate('pd10', db.need('run', id));
  const ticket = validate('pd12', db.need('approval', id));
  const live = () =>
    !signal.aborted &&
    meter.valid() &&
    Date.now() < Math.min(spec.expires, ticket.expires) &&
    db.get('workspace', 'revision') === spec.workspaceRevision;
  const started = Date.now();
  const source = engineeringSource(
    s,
    db.project,
    id,
    spec.extras,
    spec,
    meter.credential,
    meter.failure,
    spec.verification
      ? undefined
      : observeMessages(db, id, spec.files, false, meter.assigned, pinnedEntries(plan)),
    db.get<{ text: string }>('input', id)?.text ?? objective,
    !spec.verification
      ? approvedWorkerHistory(db, id, objective.slice(spec.context?.historyUnits ?? 0))
      : undefined,
    prepareTeam(db, id, plan, meter, s, live),
    meter,
  );
  const timeout = bridgeWindow(started, spec.expires, ticket.expires);
  const binding = await exchange(cfg, signal, timeout, async (wire, info) => {
    requireThat(
      live() && run.id === id && ticket.digest === approvalDigest(run, objective, s, trust, spec),
      'DENIED',
    );
    const binding = digest([ticket.digest, info, db.generation]);
    db.atomic(() => {
      requireThat(!db.get('bridge-intent', id), 'CONFLICT');
      db.put('bridge-intent', id, { binding, info, started, proof: spec.bridge?.proof });
    });
    sendExecution(wire, {
      version: 2,
      action: 'execute',
      delta: true,
      ...(!spec.verification && { buildReady: true }),
      project: db.project,
      id,
      binding,
      boot: cfg.boot,
      generation: db.generation,
      run,
      approval: ticket,
      settings: s,
      trust,
      spec,
      content,
      objective,
    });
    if (spec.mirror) {
      const stats = await sendSnapshot(wire, db, spec.mirror, live);
      db.atomic(() => db.put('materialized', id, { ...stats, trust, run: id }));
    }
    // A digest can be shared by several files or repeated within a file.
    // Serve the exact approved block once, not the containing file.
    const pending = new Map<string, Uint8Array>();
    for (const entry of content) {
      const bytes = plan.chunks.get(entry.name);
      requireThat(
        bytes && bytes.length === entry.size && entry.parts.length === Math.ceil(entry.size / caps.chunk),
        'DENIED',
      );
      for (const [index, part] of entry.parts.entries()) {
        pending.set(part, bytes.subarray(index * caps.chunk, (index + 1) * caps.chunk));
      }
    }
    const renewals = executionRenewals(id, binding, !!spec.verification, live, wire.send);
    try {
      while (live()) {
        const m = await wire.read();
        requireThat(live(), 'DENIED');
        if (m['type'] === 'committed') {
          requireThat(m['id'] === id && m['binding'] === binding, 'REVIEW');
          return binding;
        }
        if (m['type'] === 'need') {
          const part = m['part'];
          requireThat(!renewals.started && typeof part === 'string', 'DENIED');
          const bytes = pending.get(part);
          pending.delete(part);
          requireThat(bytes && checksum(bytes) === part, 'DENIED');
          wire.send({ part, data: Buffer.from(bytes).toString('base64') });
          continue;
        }
        if (!renewals.accept(m)) {
          // Exactly one readiness frame, outside the original model budget.
          continue;
        }
        const req = m['req'] as Parameters<typeof source.stream>[0];
        requireThat(
          req.model === s.model &&
            req.maxTokens > 0 &&
            req.maxTokens <= engineeringOutputLimit(s.provider) &&
            req.tools.every((t) =>
              spec.commandOnly
                ? t.name === observationTool(spec)
                : [
                    'read',
                    'edit',
                    ...(spec.createRoots?.length ? ['create'] : []),
                    'test',
                    ...spec.extras,
                    ...diagnostics(spec),
                  ].includes(t.name),
            ),
          'DENIED',
        );
        const frames = [];
        const prepared = await projectMcp(req, spec, db, id, live, signal);
        requireThat(live(), 'DENIED');
        for await (const frame of source.stream(prepared, signal)) {
          requireThat(live(), 'DENIED');
          frames.push(frame);
        }
        const calls = frames.filter((f) => f.kind === 'call');
        const name = calls.map((f) => f.name ?? '').join('');
        const finish = frames.find((f) => f.kind === 'end')?.finish;
        const reviewer = req.messages.some(
          (m) => m.role === 'system' && m.content.includes('Independent reviewer.'),
        );
        const step =
          finish === 'length' || finish === 'content_filter'
            ? finish
            : ['edit', 'read', 'test', ...spec.extras].includes(name)
              ? name
              : calls.length
                ? 'other'
                : req.tools.length
                  ? 'response'
                  : reviewer
                    ? 'reviewer'
                    : 'plan';
        db.atomic(() =>
          db.event({
            kind: 'model.' + step,
            subject: id,
            run: id,
            session: run.session,
            revision: run.revision,
          }),
        );
        wire.send({ type: 'frames', frames });
      }
      throw Error('DENIED');
    } finally {
      renewals.close();
      pending.clear();
    }
  }).catch((reason: unknown) => {
    // Never resubmit, even when the transport failed before a reply. Only
    // reconcile the previously journaled key if the environment is still bound.
    const intent = db.get<{ binding: string; proof: string }>('bridge-intent', id);
    if (!intent || intent.proof !== cfg.environment.proof || !live()) throw reason;
    db.atomic(() => db.put('bridge-lost', id, { binding: intent.binding, at: db.now() }));
    return intent.binding;
  });
  requireThat(live() && currentPins().environment.proof === cfg.environment.proof, 'DENIED');
  // Reconnect with a fresh nonce. This second endpoint can only inspect the
  // durable result, never send another execution or call the model.
  const bound = () =>
    live() &&
    currentPins().environment.proof === cfg.environment.proof &&
    db.get<{ binding: string }>('bridge-intent', id)?.binding === binding;
  const result = await inspectReceipt(signal, bound, () =>
    exchange(
      cfg,
      signal,
      Math.min(300000, bridgeWindow(Date.now(), spec.expires, ticket.expires)),
      async (wire) => {
        requireThat(bound(), 'DENIED');
        wire.send({
          version: 2,
          action: 'inspect',
          project: db.project,
          id,
          binding,
          boot: cfg.boot,
          paged: true,
          delta: true,
        });
        const packet = (await receiveReceipt(wire, id, binding)) as Outcome & { delta?: Delta };
        if (!packet.delta) return packet;
        requireThat('candidate' in packet && !Object.hasOwn(packet.candidate, 'files'), 'DENIED');
        const base = new Map<string, Uint8Array>();
        for (const [index, entry] of content.entries()) {
          const name = spec.files[index],
            bytes = plan.chunks.get(entry.name);
          requireThat(name && bytes, 'DENIED');
          base.set(name, bytes);
        }
        const files = await receiveDelta(wire, packet.delta, base);
        return { ...packet, candidate: { ...packet.candidate, files } };
      },
    ),
  );
  requireThat(bound(), 'DENIED');
  return accept(db, id, plan, ticket.digest, result);
}

// Never include execution, result acceptance, or model calls in this loop.
// A disconnect can race the final durable receipt. Each read authenticates
// independently, and cancellation, denial or a changed binding ends the wait.
export async function inspectReceipt<T>(signal: AbortSignal, bound: () => boolean, read: () => Promise<T>) {
  for (const wait of [0, 250, 1000]) {
    signal.throwIfAborted();
    if (wait) await delay(wait, undefined, { signal });
    requireThat(bound(), 'DENIED');
    try {
      return await read();
    } catch (e) {
      if ((e instanceof Error && e.message === 'DENIED') || !bound() || wait === 1000) throw e;
    }
  }
  throw Error('REVIEW');
}

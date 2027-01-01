// Invoked only by the pinned launcher in a dedicated Linux guest.

import { createHmac } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { validate } from '@omnioperator/pd-contracts';
import { extendedCandidateFileLimit } from '@omnioperator/wb-contracts';
import { candidateBytes, maxBuildFileBytes } from './build-files.js';
import { caps, requireThat } from '@omnioperator/product-core';
import { digest, openJournal } from '@omnioperator/product-store';
import type { ModelSource } from '@omnioperator/rt-gateway';
import { BuildStopped, build, type Plan } from './engineering.js';
import {
  channel,
  checksum,
  executionReady,
  guestLease,
  guestWatchdog,
  restricted,
  receiptLimit,
  receiveRequest,
  sendReceipt,
} from './link.js';
import { candidateDelta, type Delta, sendDelta } from './candidate-transfer.js';
import { checkedSettings } from './settings.js';
import { receiveSnapshot } from './snapshot.js';
import { approvalDigest } from './turn-approval.js';
import type { FailedTest } from './verification.js';

const base = resolve(import.meta.dirname, '../../../../..');
const state = join(homedir(), '.omnicode-v2');
function identify() {
  requireThat(
    process.platform === 'linux' && process.getuid?.() !== 0 && realpathSync(base) === base,
    'DENIED',
  );
  const wsl = /microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease', 'utf8'));
  const mounts = readFileSync('/proc/self/mountinfo', 'utf8');
  requireThat(!/ - (?:9p|virtiofs|drvfs|fuse.sshfs) |aname=drvfs/.test(mounts), 'DENIED');
  if (wsl)
    requireThat(
      !existsSync('/proc/sys/fs/binfmt_misc/WSLInterop') &&
        !process.env['WSL_INTEROP'] &&
        !process.env['PATH']?.includes('/mnt/'),
      'DENIED',
    );
  const manifest = readFileSync(join(base, 'manifest.json'));
  const original = join(homedir(), 'omnicode-v2');
  requireThat(base === original || (!wsl && base === original + '-' + checksum(manifest)), 'DENIED');
  const { files, platform, node } = JSON.parse(manifest.toString('utf8')) as {
    files: Record<string, string>;
    platform: string;
    node: string;
  };
  requireThat(node === process.versions.node && platform === 'linux-' + process.arch, 'DENIED');
  for (const [file, sha] of Object.entries(files)) {
    const path = join(base, file);
    requireThat(
      path.startsWith(base + '/') &&
        realpathSync(path) === path &&
        lstatSync(path).isFile() &&
        checksum(readFileSync(path)) === sha,
      'DENIED',
    );
  }
  const st = lstatSync(state);
  requireThat(
    realpathSync(state) === state && st.isDirectory() && st.uid === process.getuid?.() && !(st.mode & 0o077),
    'DENIED',
  );
  return {
    version: 2,
    platform: wsl ? 'wsl2' : 'vz',
    machine: checksum(readFileSync('/etc/machine-id')),
    boot: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
    packageDigest: checksum(manifest),
  };
}
async function run() {
  const info = identify();
  const secret = restricted(join(state, 'bridge.key'), 32);
  const wire = await channel(process.stdin, process.stdout, secret, 'guest');
  wire.send(info);
  const request = await receiveRequest(wire);
  const { id, project, action, binding } = request;
  requireThat(
    request['version'] === 2 &&
      request['boot'] === info.boot &&
      typeof id === 'string' &&
      /^[a-f0-9-]{36}$/.test(id) &&
      typeof project === 'string' &&
      /^[a-f0-9-]{36}$/.test(project) &&
      typeof binding === 'string' &&
      /^[a-f0-9]{64}$/.test(binding),
    'DENIED',
  );
  const dir = join(state, project, id),
    receipt = join(dir, 'receipt.json');
  const seal = (result: unknown) =>
    createHmac('sha256', secret)
      .update(digest([project, id, binding, info, result]))
      .digest('hex');
  if (action === 'inspect') {
    requireThat(realpathSync(dir) === dir, 'REVIEW');
    const saved = JSON.parse(restricted(receipt, receiptLimit).toString('utf8')) as Record<string, unknown>;
    requireThat(saved['seal'] === seal(saved['result']), 'REVIEW');
    const result = saved['result'] as { delta?: Delta };
    requireThat(!result.delta || request['delta'] === true, 'DENIED');
    sendReceipt(wire, id, binding, result, request['paged'] === true);
    if (result.delta)
      await sendDelta(wire, result.delta, (index, size) => restricted(join(dir, 'change-' + index), size));
    return;
  }
  requireThat(action === 'execute', 'DENIED');
  const ticket = validate('pd12', request['approval']),
    settings = checkedSettings(request['settings']),
    record = validate('pd10', request['run']);
  const { trust, objective } = request;
  const spec = request['spec'] as Plan['spec'],
    content = request['content'] as Plan['content'];
  requireThat(
    record.id === id &&
      record.project === project &&
      settings.project === project &&
      record.state === 'running' &&
      record.mode === 'build' &&
      spec.project === project &&
      (settings.provider === 'local' ||
        ('disclose' in spec &&
          ((settings.provider === 'go' && spec.disclose === 'go') ||
            (settings.provider !== 'go' && spec.disclose === 'remote')))) &&
      spec.bridge?.platform === info.platform &&
      Number.isSafeInteger(trust) &&
      typeof trust === 'number' &&
      trust > 0 &&
      typeof objective === 'string' &&
      ticket.digest === approvalDigest(record, objective, settings, trust, spec) &&
      ticket.action === 'execute' &&
      ticket.state === 'approved' &&
      Math.min(ticket.expires, spec.expires) > Date.now() &&
      ticket.run === id &&
      ticket.project === project &&
      binding === digest([ticket.digest, info, request['generation']]) &&
      Array.isArray(content) &&
      content.length === spec.files.length &&
      content.length <= extendedCandidateFileLimit &&
      content.reduce((n, f) => n + f.size, 0) <= candidateBytes,
    'DENIED',
  );
  mkdirSync(join(state, project), { mode: 0o700, recursive: true });
  requireThat(realpathSync(join(state, project)) === join(state, project), 'DENIED');
  // A job key is a single-use claim, including after a crash before the reply.
  mkdirSync(dir, { mode: 0o700 });
  const chunks = new Map<string, Uint8Array>();
  if (spec.mirror)
    await receiveSnapshot(
      wire,
      join(state, project, 'snapshots', String(trust)),
      id,
      spec.mirror,
      () => Date.now() < Math.min(ticket.expires, spec.expires),
    );
  const cache = join(state, project, 'cache', String(trust));
  mkdirSync(cache, { mode: 0o700, recursive: true });
  requireThat(realpathSync(cache) === cache, 'DENIED');
  for (const entry of content) {
    requireThat(
      Number.isSafeInteger(entry.size) &&
        entry.size >= 0 &&
        entry.size <= maxBuildFileBytes &&
        Array.isArray(entry.parts) &&
        entry.parts.length === Math.ceil(entry.size / caps.chunk),
      'DENIED',
    );
    const blocks: Buffer[] = [];
    for (const [index, part] of entry.parts.entries()) {
      requireThat(typeof part === 'string' && /^[0-9a-f]{64}$/.test(part));
      const size = Math.min(caps.chunk, entry.size - index * caps.chunk);
      const path = join(cache, part);
      if (!existsSync(path)) {
        wire.send({ type: 'need', part });
        const reply = await wire.read();
        requireThat(reply['part'] === part && typeof reply['data'] === 'string');
        const value = Buffer.from(reply['data'], 'base64');
        requireThat(value.length === size && checksum(value) === part, 'DENIED');
        writeFileSync(path, value, { flag: 'wx', mode: 0o600, flush: true });
      }
      const bytes = restricted(path, size);
      requireThat(bytes.length === size && checksum(bytes) === part, 'DENIED');
      blocks.push(bytes);
    }
    chunks.set(entry.name, Buffer.concat(blocks, entry.size));
  }
  const db = openJournal(join(dir, 'ledger.sqlite'), project);
  const abort = new AbortController();
  let response: ReturnType<typeof Promise.withResolvers<unknown>> | undefined;
  const stop = () => {
    abort.abort();
    response?.reject(Error('REVIEW'));
  };
  const lease = guestLease(ticket.expires, spec.expires, stop);
  const live = () => !abort.signal.aborted && lease.live();
  async function receive() {
    while (live()) {
      const m = await wire.read();
      requireThat(live(), 'DENIED');
      if (m['type'] === 'renew') {
        lease.renew();
        continue;
      }
      requireThat(m['type'] === 'frames' && response);
      response.resolve(m['frames']);
    }
  }
  // No more content replies are outstanding. Slow isolation qualification
  // can precede the first model frame even on a normal build.
  const ready = executionReady(id, binding, !!spec.verification, request['buildReady']);
  if (ready) wire.send(ready);
  void receive().catch(stop);
  const source: ModelSource = {
    model: settings.model,
    async *stream(req, signal) {
      requireThat(live() && !response, 'DENIED');
      response = Promise.withResolvers();
      signal.throwIfAborted();
      signal.addEventListener('abort', stop, { once: true });
      try {
        wire.send({ type: 'model', req });
        const frames = await response.promise;
        requireThat(live() && Array.isArray(frames), 'REVIEW');
        for (const f of frames) yield f;
      } finally {
        signal.removeEventListener('abort', stop);
        response = undefined;
      }
    },
  };
  try {
    requireThat(live(), 'DENIED');
    db.atomic(() => {
      db.put('approval', id, ticket);
      db.put('run', id, record);
      db.put('workspace', 'revision', spec.workspaceRevision);
    });
    let outcome:
      | { failure: BuildStopped['reason'] }
      | { observed: true }
      | { answer: string | FailedTest; candidate: unknown; review?: unknown };
    try {
      const answer = await build(
        dir,
        db,
        id,
        objective,
        settings,
        { spec, content, chunks },
        { valid: live, started: () => {}, usage: () => {} },
        abort.signal,
        source,
      );
      if (spec.commandOnly) {
        requireThat(
          answer === 'Observed isolated execution' && !db.get('candidate', id) && !db.get('review', id),
          'REVIEW',
        );
        outcome = { observed: true };
      } else {
        const candidate = db.need<{ files: [string, string][]; report: unknown; base: string }>(
          'candidate',
          id,
        );
        const transfer = request['delta'] === true;
        const original = new Map<string, Uint8Array>();
        if (transfer) {
          for (const [index, entry] of content.entries()) {
            const name = spec.files[index],
              bytes = chunks.get(entry.name);
            requireThat(name && bytes, 'DENIED');
            original.set(name, bytes);
          }
        }
        outcome = {
          answer,
          ...(transfer
            ? {
                candidate: { report: candidate.report, base: candidate.base },
                delta: candidateDelta(candidate.files, original, (index, bytes) =>
                  writeFileSync(join(dir, 'change-' + index), bytes, {
                    flag: 'wx',
                    mode: 0o600,
                    flush: true,
                  }),
                ),
              }
            : { candidate }),
          // The receiving host reconstructs the patch from the pinned baseline
          // and returned candidate. Avoid transporting the entire diff twice.
          ...(typeof answer === 'string'
            ? {
                review: {
                  payload: { tests: db.need<{ payload: { tests: unknown[] } }>('review', id).payload.tests },
                },
              }
            : {}),
        };
      }
    } catch (error) {
      if (!(error instanceof BuildStopped) || spec.verification) throw error;
      outcome = { failure: error.reason };
    }
    requireThat(live(), 'REVIEW');
    const result = {
      ...outcome,
      ref: db.need('execution-ref', id),
      evidence: db.need('execution-evidence', id),
      summaries: db.list('case-view'),
      workers: db.list('worker-view'),
      tasks: db.list('task-view'),
      dependencies: db.list('web-dependencies'),
      operations: db.list('operation'),
    };
    const saved = JSON.stringify({ result, seal: seal(result) });
    requireThat(Buffer.byteLength(saved) <= receiptLimit, 'BUDGET');
    writeFileSync(receipt, saved, { flag: 'wx', mode: 0o600, flush: true });
    wire.send({ type: 'committed', id, binding });
  } finally {
    lease.close();
    db.close();
  }
}
process.stdout.on('error', () => process.exit(3));
const cancelWatchdog = guestWatchdog(() => process.exit(4));
try {
  await run();
  process.stdin.destroy();
  process.stdout.end();
} catch {
  process.exitCode = 3;
  process.stdin.destroy();
} finally {
  cancelWatchdog();
}

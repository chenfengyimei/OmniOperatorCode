import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { digest, fail, ok, validate, type Result } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';
import { inputLimits } from './input-limits.js';
import { directoryIdentity } from './workspace.js';
import { openCandidate, type NativeOptions, type NativeCandidate, type ReadonlySession } from './native.js';

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
export interface InputFile {
  readonly name: string;
  readonly integrity: string;
  readonly bytes: Uint8Array;
}

function sealed(root: string, name: string, dev: number) {
  const path = join(root, name);
  const file = lstatSync(path);
  if (
    !file.isFile() ||
    file.nlink !== 1 ||
    file.dev !== dev ||
    file.uid !== process.getuid?.() ||
    file.size > inputLimits.file ||
    (file.mode & 0o777) !== 0o400
  )
    throw Error('unsealed file');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const s = fstatSync(fd);
    if (s.dev !== file.dev || s.ino !== file.ino || s.size !== file.size || s.nlink !== 1)
      throw Error('changed input');
    return sha(readFileSync(fd));
  } finally {
    closeSync(fd);
  }
}

function pagedManifest(manifest: [string, string][]) {
  const pages = [];
  for (let i = 0; i < manifest.length; i += 128) {
    const page = digest('sb.files.page.v1', manifest.slice(i, i + 128));
    if (!page.ok) return page;
    pages.push(page.value);
  }
  return digest('sb.files.pages.v1', pages);
}

export interface SealedInputs {
  readonly manifestDigest: string;
  readonly lockDigest: string;
  verify(): Result<{ identity: string; manifestDigest: string; lockDigest: string }>;
}

// The trusted host supplies explicit bytes, never an ambient package store or a source path.
// A failed write leaves the private candidate for its owner to discard, never an executable grant.
export function stageInputs(
  root: string,
  lockName: string,
  files: readonly InputFile[],
): Result<SealedInputs> {
  try {
    const identity = directoryIdentity(root);
    const base = lstatSync(root);
    if (base.uid !== process.getuid?.() || (base.mode & 0o077) !== 0) return fail('DENIED');
    if (!files.length || files.length > inputLimits.count) return fail('LIMIT');
    const existing = readdirSync(root);
    if (existing.some((name) => name !== 'out')) return fail('DENIED');
    const output = existing.length ? directoryIdentity(join(root, 'out')) : undefined;
    const names = new Set<string>();
    let total = 0;
    const manifest: [string, string][] = [];
    for (const f of files) {
      const key = f.name.toLowerCase();
      if (
        !/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,119}$/.test(f.name) ||
        names.has(key) ||
        key === 'out' ||
        f.name.endsWith('.') ||
        !(f.bytes instanceof Uint8Array)
      )
        return fail('INVALID');
      names.add(key);
      total += f.bytes.byteLength;
      if (total > inputLimits.total || f.bytes.byteLength > inputLimits.file) return fail('LIMIT');
      if (sha(f.bytes) !== f.integrity) return fail('STALE');
      manifest.push([f.name, f.integrity]);
    }
    const lock = manifest.find(([key]) => key === lockName)?.[1];
    if (!lock) return fail('INVALID');
    const lockDigest = lock;
    manifest.sort(([a], [b]) => (a < b ? -1 : 1));
    // Preserve existing seals. Only larger input lists use a paged
    // manifest so the canonical codec never sees an oversized array.
    const hashed = manifest.length <= 128 ? digest('sb.files.v1', manifest) : pagedManifest(manifest);
    if (!hashed.ok) return hashed;
    const manifestDigest = hashed.value;
    for (const f of files) writeFileSync(join(root, f.name), f.bytes, { mode: 0o400, flag: 'wx' });
    function verify() {
      try {
        const current = lstatSync(root);
        if (directoryIdentity(root) !== identity || (current.mode & 0o077) !== 0 || current.uid !== base.uid)
          return fail('STALE');
        const entries = new Set(readdirSync(root));
        if (output && (directoryIdentity(join(root, 'out')) !== output || !entries.delete('out')))
          return fail('STALE');
        if (entries.size !== manifest.length) return fail('STALE');
        for (const [name, hash] of manifest)
          if (!entries.has(name) || sealed(root, name, base.dev) !== hash) return fail('STALE');
        return ok({ identity, manifestDigest, lockDigest });
      } catch {
        return fail('STALE');
      }
    }
    const verified = verify();
    return verified.ok ? ok(Object.freeze({ manifestDigest, lockDigest, verify })) : verified;
  } catch {
    return fail('DENIED');
  }
}

type Phase = 'ready' | 'renew' | 'check';
type Reply = { attempt: S.Attempt; id: string; phase: Phase; digest: string };
export interface DatabaseCandidate extends NativeCandidate {
  readonly service: {
    readonly identity: string;
    readonly ids: readonly string[];
    authorize(a: S.Attempt): Result<void>;
    exchange(a: S.Attempt, id: string, phase: Phase): Promise<Result<Reply>>;
    finish(a: S.Attempt): Result<void>;
  };
}

// One read-only connection inside Seatbelt, fixed queries, no shell, SQL or socket from the caller.
export async function openDatabase(
  options: NativeOptions,
  expected: string,
  authorize: (a: S.Attempt) => Result<void>,
): Promise<Result<DatabaseCandidate>> {
  if (!validate('Digest', expected).ok) return fail('INVALID');
  const root = options.root;
  const queries = ['SELECT 1;', 'SELECT 2;', 'PRAGMA quick_check(1);'] as const;
  const args = ['-safe', '-batch', '-bail', '-readonly', 'file:db.sqlite?immutable=1'];
  let running:
    | { attempt: S.Attempt; write: (query: string) => void; end: () => void; step: number }
    | undefined;
  let answer: ((line: string | undefined) => void) | undefined;
  let text = '';
  const session: ReadonlySession = {
    executable: 'sqlite-check',
    binary: '/usr/bin/sqlite3',
    filename: 'db.sqlite',
    args,
    verify: () => sealed(root, 'db.sqlite', lstatSync(root).dev) === expected,
    open(attempt, write, end) {
      running = { attempt, write, end, step: 0 };
      text = '';
    },
    receive(chunk) {
      text += chunk.toString('utf8');
      if (text.includes('\n') || text.length > 128) {
        const line = text.trimEnd();
        text = '';
        answer?.(line);
        answer = undefined;
      }
    },
    closed() {
      running = undefined;
      answer?.(undefined);
      answer = undefined;
    },
  };
  const opened = await openCandidate(options, session);
  if (!opened.ok) return opened;
  const identity = sha(JSON.stringify([args, queries, expected, opened.value.programs]));
  const service: DatabaseCandidate['service'] = {
    identity,
    ids: ['database'],
    authorize,
    async exchange(a, id, phase) {
      if (!running || !S.sameAttempt(a, running.attempt) || id !== 'database') return fail('STALE');
      const query = queries[running.step];
      if (answer || !query || ['ready', 'renew', 'check'][running.step] !== phase) return fail('CONFLICT');
      const reply = Promise.withResolvers<string | undefined>();
      answer = reply.resolve;
      running.step++;
      running.write(query + '\n');
      const line = await reply.promise;
      if (!line || line !== { ready: '1', renew: '2', check: 'ok' }[phase]) return fail('UNAVAILABLE');
      return ok({ attempt: a, id, phase, digest: sha(line) });
    },
    finish(a) {
      if (!running || !S.sameAttempt(a, running.attempt) || answer || running.step !== 3)
        return fail('STALE');
      running.end();
      return ok(undefined);
    },
  };
  return ok({ ...opened.value, service: Object.freeze(service) });
}

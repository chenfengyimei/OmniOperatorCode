import { protectedName } from '@omnioperator/cp-core/refs-v1';
import { openSync, closeSync, lstatSync, fstatSync, readSync, realpathSync, constants } from 'node:fs';
import { join } from 'node:path';
import { validate as field } from '@omnioperator/protocols';
import {
  bindScope,
  developmentLimits,
  hash,
  must,
  pathOf,
  textDigest,
  treeDigest,
  type Scope,
  type FileEntry,
} from '@omnioperator/cp-core';
import type { Options } from './options.js';
import { readResult } from './result.js';
import { stores } from './staging.js';
import type { EngineeringLedger } from './ledger.js';

export interface DirectoryAccess {
  current(): string;
  now(): number;
  canRead(digest: string): boolean;
}

/** Caller supplies an approved manifest, never a glob from the model. Revalidate
 * identity and version at every consumer, not just while building the index. */
export function observeDirectory(
  root: string,
  manifest: readonly string[],
  raw: Scope,
  access: DirectoryAccess,
) {
  const windows = process.platform === 'win32';
  must(root === realpathSync(root));
  const scope = structuredClone(raw),
    guard = bindScope(
      scope,
      () => access.now(),
      () => access.current(),
    );
  const base = lstatSync(root, { bigint: true });
  must(base.isDirectory() && (windows || base.uid === BigInt(process.getuid?.() ?? -1)));
  const identity = hash([String(base.dev), String(base.ino), guard.binding]);
  const names = manifest.map(pathOf).sort();
  must(names.length > 0 && names.length <= developmentLimits.files, 'LIMIT');
  const unique = new Set<string>(),
    aliases = new Map<string, string>();
  function observe(path: string) {
    const parts = path.split('/');
    must(
      parts.length <= 48 &&
        !/(?:^|\/)(?:\.npmrc|\.netrc|\.pypirc|\.gnupg|\.config|id_rsa|id_ed25519|[^/]*\.(?:pem|p12|key))($|\/)/i.test(
          path,
        ),
    );
    const a = guard.authorize({
      mode: 'read',
      tool: 'read',
      paths: [path],
      inputDigest: hash([identity, path]),
    });
    must(access.canRead(a.digest));
    const now = lstatSync(root, { bigint: true });
    must(base.dev === now.dev && base.ino === now.ino && now.isDirectory(), 'STALE');
    let file = root;
    for (const part of parts) {
      file = join(file, part);
      const s = lstatSync(file, { bigint: true });
      must(!s.isSymbolicLink() && s.dev === base.dev && (s.isFile() || s.isDirectory()), 'ALIAS');
    }
    must(realpathSync.native(file) === file, 'ALIAS');
    const s = lstatSync(file, { bigint: true });
    must(
      s.isFile() &&
        s.nlink === 1n &&
        (windows || s.uid === base.uid) &&
        s.size <= developmentLimits.fileBytes,
      'ALIAS',
    );
    const stamp = (x: typeof s) => [x.dev, x.ino, x.ctimeNs, x.mtimeNs, x.size, x.nlink].join('.');
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const version = stamp(s);
      must(stamp(fstatSync(fd, { bigint: true })) === version && realpathSync.native(file) === file, 'STALE');
      const bytes = Buffer.alloc(Number(s.size));
      must(
        readSync(fd, bytes) === bytes.length &&
          stamp(fstatSync(fd, { bigint: true })) === version &&
          stamp(lstatSync(file, { bigint: true })) === version,
        'STALE',
      );
      const text = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(bytes);
      must(
        access.canRead(a.digest) && guard.binding === access.current() && access.now() < scope.expires,
        'STALE',
      );
      return { version, text, digest: textDigest(text), size: bytes.length };
    } finally {
      closeSync(fd);
    }
  }
  const files = new Map<string, Pick<ReturnType<typeof observe>, 'version' | 'digest'>>();
  let total = 0;
  const pages: string[][] = [];
  for (const path of names) {
    const parts = path.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const part = parts.slice(0, i).join('/'),
        fold = part.toUpperCase().normalize('NFC');
      must(!aliases.has(fold) || aliases.get(fold) === part, 'ALIAS');
      aliases.set(fold, part);
    }
    must(!unique.has(path), 'ALIAS');
    unique.add(path);
    const row = observe(path);
    total += row.size;
    must(total <= developmentLimits.bytes, 'LIMIT');
    if (files.size % 64 === 0) pages.push([]);
    pages.at(-1)?.push(hash([path, row.version, row.digest]));
    files.set(path, { version: row.version, digest: row.digest });
  }
  const revision = hash([identity, pages.map((p) => hash(p))]);
  function read(path: string): FileEntry {
    const original = files.get(path);
    must(original, 'DENIED');
    const row = observe(path);
    must(original.version === row.version && original.digest === row.digest, 'STALE');
    return [path, row.text];
  }
  function check() {
    for (const path of names) read(path);
    return revision;
  }
  function page(index: number, query = '') {
    must(Number.isSafeInteger(index) && index >= 0 && index < pages.length && query.length <= 256);
    const items = names.slice(index * 64, index * 64 + 64).filter((path) => read(path)[1].includes(query));
    return {
      revision,
      index,
      items,
    };
  }
  function project(paths: readonly string[]) {
    must(paths.length > 0 && paths.length <= developmentLimits.files, 'LIMIT');
    let bytes = 0;
    const entries = paths.map((path) => {
        const row = read(path);
        bytes += Buffer.byteLength(row[1]);
        must(bytes <= developmentLimits.bytes, 'LIMIT');
        return row;
      }),
      digest = treeDigest(entries);
    return { revision, digest, entries };
  }
  return Object.freeze({ revision, pages: pages.length, check, page, project });
}

export interface RepositoryCommand {
  action: 'stage' | 'merge' | 'tag' | 'push' | 'observe' | 'archive';
  target: string;
  expected: string;
  candidate?: string;
  parent?: string;
  files?: readonly FileEntry[];
  remote?: string;
  retire?: string;
}
export interface GitProof {
  key: string;
  operation: string;
  head: string;
  prior: string;
  tree: string;
  state: 'verified' | 'conflict';
  evidence: string;
}
interface RecordV1 {
  scope: string;
  request: string;
  key: string;
  repository: string;
  workspace: string;
  result?: GitProof;
}
export interface RepositoryOptions extends Omit<Options, 'entries' | 'suites' | 'ledger'> {
  ledger: EngineeringLedger;
  repository: string;
  author: readonly [string, string];
  allowed(approval: string): boolean;
}
/** Only bound to repository-guest. The host never runs a Git binary or accepts an arbitrary executable. */
export function repositoryClient(input: RepositoryOptions) {
  const { host, ledger, client, outputs, grantId, targetId, now, current, repository, allowed } = input;
  const { scope, subject } = structuredClone({ scope: input.scope, subject: input.subject });
  const store = stores.get(ledger),
    guard = bindScope(scope, now, current);
  must(
    store &&
      ledger.project === scope.project &&
      scope.actor === subject.principalId &&
      scope.project === subject.spaceId &&
      field('Id', repository).ok,
  );
  const db = store;
  const author = structuredClone(input.author);
  must(
    author.every((x) => typeof x === 'string' && /^[^<>\n\r\0]{1,128}$/u.test(x)) && author[1].includes('@'),
  );
  const dir = lstatSync(outputs);
  must(
    dir.isDirectory() && outputs === realpathSync(outputs) && ['linux', 'win32'].includes(process.platform),
  );
  const location = dir.dev + '/' + dir.ino;
  must(/^[a-z][a-z0-9_-]{0,63}$/.test(repository), 'INVALID');
  const checkId = (s: string) => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s);
  const table = 'repository',
    lock = 'repositoryLocks';
  const owner = hash([scope.project, repository, location, targetId]);
  function plan(key: string, raw: RepositoryCommand) {
    const c = structuredClone(raw);
    must(
      field('Digest', key).ok &&
        checkId(c.expected) &&
        (!c.parent || checkId(c.parent)) &&
        (!c.candidate || checkId(c.candidate)),
    );
    must(
      ['stage', 'merge', 'push', 'tag', 'archive', 'observe'].includes(c.action) &&
        /^refs\/(?:heads|tags|archive)\/[\w-][\w.-]{0,89}$/.test(c.target) &&
        !c.target.includes('..') &&
        !c.target.endsWith('.lock') &&
        !c.target.endsWith('.') &&
        !c.target.endsWith('/HEAD') &&
        !protectedName(c.target.slice(c.target.lastIndexOf('/') + 1)),
    );
    must(
      c.action === 'observe' ||
        c.target.startsWith(
          'refs/' + (c.action === 'tag' ? 'tags' : c.action === 'archive' ? 'archive' : 'heads') + '/',
        ),
    );
    must(c.action !== 'stage' || c.target === 'refs/heads/task-' + scope.assignment + '-' + scope.generation);
    must(!c.remote || /^[a-z][a-z0-9_-]{0,31}$/.test(c.remote));
    must(c.action === 'observe' || (c.action === 'push') === !!c.remote);
    if (c.action === 'stage') {
      must(c.files?.length && !c.candidate && /^0+$/.test(c.expected));
      // Each commit supplies the full tree. Omitting a parent file is a deletion.
      must(scope.read.includes('.') && scope.write.includes('.'), 'DENIED');
    } else must(!c.files && !c.parent && (c.action === 'observe' || c.candidate));
    if (['tag', 'archive'].includes(c.action)) must(/^0+$/.test(c.expected));
    if (c.retire !== undefined)
      must(
        c.action === 'archive' && c.retire === 'refs/heads/task-' + scope.assignment + '-' + scope.generation,
      );
    const { files, ...metadata } = c;
    const request = hash([owner, guard.binding, key, author, metadata, files ? treeDigest(files) : null]);
    const mode =
      c.action === 'observe'
        ? 'read'
        : c.action === 'push'
          ? 'push'
          : c.action === 'tag'
            ? 'tag'
            : c.action === 'stage'
              ? 'write'
              : 'merge';
    const paths = files ? files.map(([p]) => p) : ['repository'];
    const grant = guard.authorize({ tool: 'git', mode, paths, inputDigest: request });
    const approval = hash([grant.digest, grantId, targetId, request]);
    const text = JSON.stringify({ key, repository, author, ...metadata, ...(files ? { files } : {}) });
    must(
      Buffer.byteLength(text) < 24000 &&
        Object.keys(c).every((k) =>
          ['target', 'action', 'expected', 'candidate', 'parent', 'files', 'remote', 'retire'].includes(k),
        ),
      'LIMIT',
    );
    const args = text.match(/.{1,1800}/gu);
    must(args && args.join('') === text);
    return { request, approval, args };
  }
  function prepare(key: string, c: RepositoryCommand) {
    const { request, approval, args } = plan(key, c);
    async function submit() {
      must(current() === guard.binding && scope.expires > now() && allowed(approval), 'APPROVAL');
      must(!db.get(table, key) && !db.get(lock, owner), 'BLOCKED');
      const r = host.register({
        subject,
        key,
        generation: scope.generation,
        assignment: scope.assignment,
        scope: guard.binding,
        timeoutMs: 9000,
        expires: scope.expires,
        args,
      });
      must(r.ok && r.value.targetId === targetId);
      db.command('git', key, { key, request }, (emit) => {
        db.put(table, key, {
          key,
          scope: guard.binding,
          request,
          repository: owner,
          workspace: scope.workspace,
        });
        db.put(lock, owner, key);
        emit('gitIntent', key);
      });
      must(allowed(approval) && current() === guard.binding && scope.expires > now(), 'STALE');
      const response = await client.submit(grantId, r.value);
      must(response.ok, 'UNKNOWN');
      return response.value;
    }
    return Object.freeze({ approval, submit });
  }
  async function inspect(key: string): Promise<GitProof | undefined> {
    const row = db.need<RecordV1>(table, key);
    must(
      row.scope === current() &&
        row.scope === guard.binding &&
        row.repository === owner &&
        row.workspace === scope.workspace,
      'DENIED',
    );
    if (row.result) return row.result;
    const view = await client.byKey(key);
    if (!view.ok || !view.value.receipt || view.value.cleanup !== 'clear') return;
    const receipt = view.value.receipt;
    if (receipt.reason !== 'succeeded' || receipt.effect !== 'applied' || typeof receipt.result !== 'string')
      return;
    const result = readResult(outputs, location, key, receipt.result);
    const { head, prior, tree, state } = result;
    must(
      [head, prior, tree].every((x) => typeof x === 'string' && checkId(x)) &&
        ['verified', 'conflict'].includes(state) &&
        hash(result) === hash({ head, prior, tree, state }),
      'UNKNOWN',
    );
    const proof: GitProof = {
      key,
      operation: view.value.id,
      head,
      prior,
      tree,
      state,
      evidence: hash(receipt),
    };
    db.command('git-receipt', key, proof, (emit) => {
      must(db.get(lock, owner) === key, 'CONFLICT');
      db.put(table, key, { ...row, result: proof });
      db.put(lock, owner, null);
      emit('gitReceipt', key);
    });
    host.retire(key);
    return proof;
  }
  return Object.freeze({ prepare, inspect });
}

/** Pinned, offline Linux entry. Repository and remote names are local identifiers.
 * No uploaded Git config, commands, hooks, URLs, working tree or host .git directory. */
import {
  existsSync,
  readdirSync,
  lstatSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  openSync,
  closeSync,
  fsyncSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';

// Standalone entry. The engineering check compares this list with cp-core/refs-v1.
const snapshots = ['microkernel', 'sandbox', 'agent-runtime', 'owa', 'coding-pack', 'omnicode'];
const zero = '0'.repeat(40);
const oid = (s: string) => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
const root = '/work/out/managed';
function sync(dir: string) {
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function invoke(cwd: string, args: string[], input = '', absence = false) {
  const r = spawnSync(
    '/usr/bin/git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'protocol.allow=never',
      '-c',
      'protocol.file.allow=always',
      '-c',
      'gc.auto=0',
      '-c',
      'core.fsync=all',
      '-c',
      'commit.gpgSign=false',
      ...args,
    ],
    {
      cwd,
      env: {
        PATH: '/usr/bin:/usr/lib/git-core',
        LANG: 'C',
        HOME: '/tmp',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_INDEX_FILE: '/tmp/index',
      },
      input,
      encoding: 'utf8',
      maxBuffer: 65536,
      timeout: 2000,
    },
  );
  if (absence && r.status === 1 && !r.error) return zero;
  if (r.status !== 0 || r.error) throw Error('git');
  return r.stdout.trim();
}
function open(id: string, create: boolean) {
  const cwd = join(root, id);
  if (!existsSync(cwd)) {
    if (!create) throw Error('missing');
    mkdirSync(cwd, { mode: 0o700 });
    invoke(cwd, ['init', '--bare', '--template=', '--initial-branch=main', '.']);
    sync(root);
  }
  return {
    cwd,
    git: (...args: string[]) => invoke(cwd, args),
    ref: (r: string) => invoke(cwd, ['rev-parse', '-q', '--verify', r], '', true),
  };
}
// Treat materialized files as a cache. Never promote an edited cache or
// silently replace a user's changes with the immutable object database.
function intact(repo: ReturnType<typeof open>, commit: string) {
  if (commit === zero) return true;
  const dir = join(root, commit);
  if (!existsSync(dir)) return false;
  const files = new Set<string>();
  const scan = (base: string) => {
    for (const name of readdirSync(join(dir, base))) {
      const path = join(base, name);
      const s = lstatSync(join(dir, path));
      if (s.isDirectory()) scan(path);
      else if (s.isFile() && s.nlink === 1) files.add(path);
      else throw Error('invalid material');
    }
  };
  scan('');
  for (const record of repo.git('ls-tree', '-r', '-z', commit).split('\0')) {
    if (!record) continue;
    const offset = record.indexOf('\t'),
      path = record.slice(offset + 1);
    if (!files.delete(path)) return false;
    const b = readFileSync(join(dir, path));
    const oid = createHash('sha1')
      .update('blob ' + b.length + '\0')
      .update(b)
      .digest('hex');
    if (record.slice(0, offset) !== '100644 blob ' + oid) return false;
  }
  return files.size === 0;
}
function main() {
  if (
    process.platform !== 'linux' ||
    process.cwd() !== '/work' ||
    !process.getuid?.() ||
    !existsSync('/.dockerenv') ||
    process.argv[1] !== '/work/start.mjs'
  )
    throw Error();
  const { key, action, target, expected, parent, files, candidate, remote, repository, author, retire } =
    JSON.parse(process.argv.slice(2).join(''));
  if (
    !/^[a-f0-9]{64}$/.test(key) ||
    !oid(expected) ||
    !/^refs\/(heads|tags|archive)\/[a-zA-Z0-9_-][\w.-]{0,89}$/.test(target) ||
    snapshots.includes(target.slice(target.lastIndexOf('/') + 1).toLowerCase()) ||
    target.includes('..')
  )
    throw Error();
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(repository) || (remote && !/^[a-z][a-z0-9_-]{0,31}$/.test(remote)))
    throw Error();
  const stage = action === 'stage';
  if (!existsSync(root)) {
    if (!stage) throw Error();
    mkdirSync(root, { mode: 0o700 });
    writeFileSync(join(root, 'owner'), repository, { flag: 'wx', flush: true });
    sync(root);
  }
  if (readFileSync(join(root, 'owner'), 'utf8') !== repository) throw Error();
  const main = open('local', stage);
  const destination =
    remote && action === 'observe' && !existsSync(join(root, 'remote-' + remote))
      ? { ref: () => zero, git: () => zero }
      : remote
        ? open('remote-' + remote, action === 'push')
        : main;
  const prior = destination.ref(target);
  let head = prior,
    state = 'verified';
  if (
    !intact(main, prior) ||
    (candidate && oid(candidate) && !intact(main, candidate)) ||
    (parent && oid(parent) && !intact(main, parent))
  ) {
    state = 'conflict';
  } else if (action === 'observe') {
    // Read only. This still consumes an approved K06 operation.
  } else if (prior !== expected) {
    state = 'conflict';
  } else if (stage) {
    if (!target.startsWith('refs/heads/task-') || prior !== zero || !files.length || (parent && !oid(parent)))
      throw Error();
    if (
      !author ||
      !Array.isArray(author) ||
      author.length !== 2 ||
      !author.every((s) => typeof s === 'string' && /^[^<>\n\r\0]{1,128}$/u.test(s))
    )
      throw Error();
    const staging = join(root, 'pending-' + key);
    mkdirSync(staging, { mode: 0o700 });
    for (const [path, text] of files) {
      if (
        path.split('/').some((n: string) => !n || n === '.' || n === '..' || n.toLowerCase() === '.git') ||
        typeof text !== 'string'
      )
        throw Error();
      const dest = join(staging, path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, text, { flag: 'wx', mode: 0o600, flush: true });
      sync(dirname(dest));
      const blob = invoke(main.cwd, ['hash-object', '-w', '--stdin'], text);
      main.git('update-index', '--add', '--cacheinfo', '100644', blob, path);
    }
    const tree = main.git('write-tree');
    head = main.git(
      '-c',
      'user.name=' + author[0],
      '-c',
      'user.email=' + author[1],
      'commit-tree',
      tree,
      ...(parent ? ['-p', parent] : []),
      '-m',
      'Approved candidate ' + key,
    );
    if (!oid(head)) throw Error();
    // Immutable version directory first. Only the CAS below makes a version current.
    renameSync(staging, join(root, head));
    sync(root);
    main.git('update-ref', '--no-deref', target, head, zero);
  } else {
    if (!oid(candidate) || candidate === zero || main.git('cat-file', '-t', candidate) !== 'commit')
      throw Error();
    if ((action === 'tag' || action === 'archive') && prior !== zero) throw Error();
    if (prior !== zero) main.git('merge-base', '--is-ancestor', prior, candidate);
    if (action === 'push' && remote && target.startsWith('refs/heads/')) {
      main.git('push', '--atomic', 'cwd' in destination ? destination.cwd : '', candidate + ':' + target);
    } else if (
      !remote &&
      ((action === 'merge' && target.startsWith('refs/heads/')) ||
        (action === 'archive' && target.startsWith('refs/archive/')) ||
        (action === 'tag' && target.startsWith('refs/tags/')))
    ) {
      if (retire) {
        if (
          action !== 'archive' ||
          !/^refs\/heads\/task-[A-Za-z0-9_-]+-[1-9][0-9]*$/.test(retire) ||
          main.ref(retire) !== candidate
        )
          throw Error('unverified archive');
        invoke(
          main.cwd,
          ['update-ref', '--no-deref', '--stdin'],
          'start\ncreate ' +
            target +
            ' ' +
            candidate +
            '\ndelete ' +
            retire +
            ' ' +
            candidate +
            '\nprepare\ncommit\n',
        );
      } else main.git('update-ref', '--no-deref', target, candidate, expected);
    } else throw Error();
    head = candidate;
  }
  if (destination.ref(target) !== head) throw Error();
  const tree = head === zero ? zero : destination.git('rev-parse', head + '^{tree}');
  const result = { head, prior, tree, state };
  const receipt = JSON.stringify({ key, result });
  writeFileSync('/work/out/' + key, receipt, { flag: 'wx', flush: true });
  sync('/work/out');
  process.stdout.write(receipt);
}
try {
  main();
} catch {
  process.exitCode = 1;
}

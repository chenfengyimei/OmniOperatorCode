import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join, basename, dirname, isAbsolute, relative } from 'node:path';
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { caps, requireThat } from '@omnioperator/product-core';
import { digest } from '@omnioperator/product-store';
import { checksum, restricted } from './link.js';

type Pin = { program: string; sha256: string; name: string; email: string; project: string };
export type Repository = {
  branch: string;
  parent: string;
  tree: string;
  index: string;
  config: string;
  identity: string;
  writer: string;
};
import { protectedName } from '@omnioperator/cp-core/refs-v1';
function regular(file: string, max = 64 * 1024 * 1024) {
  const st = lstatSync(file);
  requireThat(st.isFile() && st.nlink === 1 && st.size <= max && realpathSync(file) === file, 'DENIED');
  return readFileSync(file);
}
// Local writes run pinned Git without project executables or network access.
// Only the owner-approved remote port may use the system credential broker.
export function repository(root: string, directory: string, project: string) {
  const dot = join(root, '.git');
  if (!lstatSync(dot, { throwIfNoEntry: false })) return;
  requireThat(realpathSync(dot) === dot && lstatSync(dot).isDirectory(), 'DENIED');
  const head = () => regular(join(dot, 'HEAD'), 256).toString().trim();
  const branch = head().match(/^ref: refs\/heads\/([a-zA-Z0-9][a-zA-Z0-9._/-]{0,159})$/)?.[1] ?? '';
  requireThat(
    branch && !branch.includes('..') && !branch.endsWith('.lock') && !branch.includes('//'),
    'DENIED',
  );
  const index = join(dot, 'index');
  const ref = join(dot, 'refs', 'heads', branch);
  // A freshly initialized repository has HEAD but neither a branch tip
  // nor an index. Pin its metadata for file delivery only. Never create
  // Git objects or an initial commit on behalf of a new project.
  if (!lstatSync(index, { throwIfNoEntry: false })) {
    const heads = join(dot, 'refs', 'heads');
    requireThat(
      realpathSync(heads) === heads &&
        lstatSync(heads).isDirectory() &&
        !readdirSync(heads).length &&
        ['packed-refs', 'commondir', 'index.lock', 'HEAD.lock', 'reftable'].every(
          (name) => !lstatSync(join(dot, name), { throwIfNoEntry: false }),
        ),
      'CONFLICT',
    );
    const st = lstatSync(dot, { bigint: true });
    const initial = {
      branch,
      parent: null,
      index: null,
      config: checksum(regular(join(dot, 'config'), 65536)),
      identity: digest([head(), String(st.dev), String(st.ino), String(st.birthtimeNs)]),
    };
    return {
      initial,
      writer(): never {
        throw Error('DENIED');
      },
    };
  }
  const state = () => ({
    branch,
    parent: regular(ref, 128).toString().trim(),
    index: checksum(regular(index)),
    config: checksum(regular(join(dot, 'config'), 65536)),
    identity: head(),
  });
  const initial = state();
  requireThat(/^[a-f0-9]{40}$/.test(initial.parent), 'DENIED');
  function writer() {
    const pin = JSON.parse(restricted(join(directory, 'git.json'), 4096).toString()) as Pin;
    const { program, name, email } = pin;
    requireThat(
      pin.project === project &&
        typeof name === 'string' &&
        typeof email === 'string' &&
        name.trim() &&
        /^[^\s<>@]+@[^\s<>@]+$/.test(email) &&
        isAbsolute(program) &&
        /^git(\.exe)?$/i.test(basename(program)) &&
        (isAbsolute(relative(root, program)) || /^\.\.[\\/]/.test(relative(root, program))) &&
        realpathSync(program) === program &&
        checksum(readFileSync(program)) === pin.sha256,
      'DENIED',
    );
    requireThat(!protectedName(branch), 'DENIED');
    const validate = () => {
      for (const path of [
        'MERGE_HEAD',
        'CHERRY_PICK_HEAD',
        'REVERT_HEAD',
        'rebase-apply',
        'rebase-merge',
        'sequencer',
        'commondir',
        'objects/info/alternates',
        'info/grafts',
        'refs/replace',
        'shallow',
        'config.worktree',
        'HEAD.lock',
      ])
        requireThat(!existsSync(join(dot, path)), 'CONFLICT');
      for (const path of ['objects', 'refs', 'refs/heads', 'hooks', 'logs', 'logs/refs', 'logs/refs/heads']) {
        const d = join(dot, path);
        if (existsSync(d)) requireThat(realpathSync(d) === d && lstatSync(d).isDirectory(), 'DENIED');
      }
      for (const path of [join(dot, 'objects'), join(dot, 'hooks')]) {
        if (!existsSync(path)) continue;
        for (const e of readdirSync(path, { withFileTypes: true }))
          requireThat(
            !e.isSymbolicLink() && (path !== join(dot, 'hooks') || e.name.endsWith('.sample')),
            'DENIED',
          );
      }
      for (const file of [join(dot, 'logs', 'HEAD'), join(dot, 'logs', 'refs', 'heads', branch)])
        if (existsSync(file)) regular(file);
      requireThat(digest(state()) === digest(initial), 'CONFLICT');
    };
    validate();
    const env: NodeJS.ProcessEnv = {
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_NO_LAZY_FETCH: '1',
      GIT_OPTIONAL_LOCKS: '0',
      HOME: directory,
      PATH: dirname(program),
      LANG: 'C',
      ...(process.platform === 'win32' ? { SystemRoot: process.env['SystemRoot'] } : {}),
    };
    const git = (args: string[], input?: Buffer, alternate?: string, network = false) =>
      execFileSync(program, ['--no-pager', '--git-dir=' + dot, '--work-tree=' + root, ...args], {
        cwd: directory,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        timeout: network ? 15000 : 5000,
        maxBuffer: 2097152,
        env: network
          ? { ...env, HOME: homedir(), GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' }
          : alternate
            ? { ...env, GIT_INDEX_FILE: alternate }
            : env,
        input,
        encoding: 'utf8',
      }).trim();
    const keys = git(['config', '--local', '--no-includes', '--name-only', '--list']).split(/\r?\n/);
    requireThat(
      keys.every((k) =>
        /^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|symlinks|precomposeunicode|autocrlf)|user\.(name|email)|remote\.[\w.-]+\.(url|pushurl|fetch)|branch\.[\w./-]+\.(remote|merge))$/i.test(
          k,
        ),
      ),
      'DENIED',
    );
    for (const [field, value] of [
      ['name', name],
      ['email', email],
    ] as const)
      requireThat(git(['config', '--local', '--get-all', 'user.' + field]) === value, 'DENIED');
    for (const key of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'])
      requireThat(git(['var', key]).startsWith(name + ' <' + email + '> '), 'DENIED');
    const tree = git(['rev-parse', '--verify', initial.parent + '^{tree}']);
    requireThat(
      git(['rev-parse', '--verify', 'HEAD']) === initial.parent &&
        git(['diff-index', '--cached', '--name-only', initial.parent, '--']) === '',
      'CONFLICT',
    );
    const facts: Repository = { ...initial, tree, writer: digest(pin) };
    function commit(
      changes: readonly { file: string; bytes: Buffer; original: Buffer }[],
      check: () => void,
      prepared: (oid: string, stamp: string) => void,
    ) {
      const lock = index + '.lock';
      const temp = join(directory, 'git-' + randomUUID());
      const fd = openSync(lock, 'wx', 0o600);
      let moved = false,
        closed = false;
      try {
        validate();
        check();
        copyFileSync(index, temp);
        for (const { file, bytes, original } of changes) {
          requireThat(/^[a-zA-Z0-9_./ -]+$/.test(file) && !file.startsWith('-'), 'DENIED');
          const entry = git(['--literal-pathspecs', 'ls-tree', '-z', initial.parent, '--', file]);
          const m = /^(100644|100755) blob ([a-f0-9]{40})\t([^\0]+)\0$/.exec(entry);
          requireThat(
            m?.[1] && m[3] === file && m[2] === git(['hash-object', '--stdin'], original),
            'CONFLICT',
          );
          const oid = git(['hash-object', '-w', '--stdin'], bytes);
          git(['update-index', '--cacheinfo', m[1], oid, file], undefined, temp);
        }
        const next = git(['write-tree'], undefined, temp);
        requireThat(next !== tree, 'CONFLICT');
        const oid = git([
          'commit-tree',
          next,
          '-p',
          initial.parent,
          '-m',
          'Apply verified OmniOperatorCode candidate',
        ]);
        const data = regular(temp);
        writeFileSync(fd, data);
        fsyncSync(fd);
        closeSync(fd);
        closed = true;
        prepared(oid, checksum(data));
        validate();
        check();
        git(['update-ref', '--no-deref', 'refs/heads/' + branch, oid, initial.parent]);
        renameSync(lock, index);
        moved = true;
        requireThat(
          state().parent === oid &&
            head() === initial.identity &&
            git(['rev-parse', '--verify', oid + '^']) === initial.parent &&
            git(['diff-index', '--cached', '--name-only', oid, '--']) === '',
          'REVIEW',
        );
        return oid;
      } finally {
        if (!closed) closeSync(fd);
        if (!moved && existsSync(lock)) unlinkSync(lock);
        if (existsSync(temp)) unlinkSync(temp);
      }
    }
    function remote() {
      const cfg = JSON.parse(restricted(join(directory, 'publish.json'), 4096).toString()) as Record<
        string,
        unknown
      >;
      const { github, gitee } = cfg;
      requireThat(
        cfg['project'] === project &&
          cfg['branch'] === branch &&
          typeof github === 'string' &&
          /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\.git$/.test(github) &&
          typeof gitee === 'string' &&
          /^https:\/\/gitee\.com\/[\w-]+\/[\w.-]+\.git$/.test(gitee),
        'DENIED',
      );
      const urls = { github, gitee };
      // Private operator settings only. Never inherit project helpers or proxy variables.
      const helper = cfg['githubCli'];
      const proxy = cfg['githubProxy'];
      const githubOptions: string[] = [];
      if (helper !== undefined) {
        requireThat(
          process.platform === 'darwin' &&
            typeof helper === 'string' &&
            /^\/[A-Za-z0-9._/-]+\/gh$/.test(helper) &&
            realpathSync(helper) === helper &&
            !(lstatSync(helper).mode & 0o022) &&
            checksum(regular(helper, 134217728)) === cfg['githubCliDigest'],
          'DENIED',
        );
        githubOptions.push(
          '-c',
          'credential.helper=',
          '-c',
          'credential.helper=' + helper + ' auth git-credential',
        );
      }
      if (proxy !== undefined) {
        requireThat(
          typeof proxy === 'string' &&
            /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(proxy) &&
            Number(proxy.split(':')[2]) <= 65535,
          'DENIED',
        );
        githubOptions.push('-c', 'http.proxy=' + proxy);
      }
      const transport = githubOptions.length
        ? digest([githubOptions, cfg['githubCliDigest'] ?? null])
        : undefined;
      const target = 'refs/heads/' + branch;
      const endpoint = (name: string) => {
        requireThat(name === 'github' || name === 'gitee', 'DENIED');
        return urls[name];
      };
      const prefix = [
        '-c',
        'http.followRedirects=false',
        '-c',
        'protocol.allow=never',
        '-c',
        'protocol.https.allow=always',
        '-c',
        'credential.interactive=false',
      ];
      if (process.platform === 'darwin') prefix.push('-c', 'credential.helper=osxkeychain');
      if (process.platform === 'win32') prefix.push('-c', 'credential.helper=manager');
      if (process.platform === 'linux') prefix.push('-c', 'credential.helper=libsecret');
      const runRemote = (name: string, args: string[]) =>
        git([...prefix, ...(name === 'github' ? githubOptions : []), ...args], undefined, undefined, true);
      return {
        urls,
        transport,
        target,
        parent: git(['rev-parse', '--verify', initial.parent + '^']),
        read(name: string) {
          validate();
          const value = runRemote(name, ['ls-remote', '--heads', endpoint(name), target]);
          if (!value) return;
          const [oid, ref] = value.split('\t');
          requireThat(ref === target && oid && /^[0-9a-f]{40}$/.test(oid), 'REVIEW');
          return oid;
        },
        push(name: string) {
          validate();
          runRemote(name, [
            'push',
            '--porcelain',
            '--no-force',
            '--no-follow-tags',
            '--recurse-submodules=no',
            endpoint(name),
            initial.parent + ':' + target,
          ]);
        },
      };
    }
    return { facts, commit, remote };
  }
  return { initial, writer };
}

// Local PR inspection is independent of the writer pin, signing identity and
// branch protections. Never load a project's Git config, hooks, replacements,
// filters, remotes or aliases. Only a fixed system Git can read the object DB.
function localHead(dot: string) {
  const head = regular(join(dot, 'HEAD'), 1024).toString().trim();
  if (!head.startsWith('ref: ')) return head;
  const ref = head.slice(5);
  requireThat(/^refs\/heads\/[\w./-]+$/.test(ref) && !ref.includes('..') && !ref.includes('//'), 'DENIED');
  const file = join(dot, ref);
  if (existsSync(file)) return regular(file, 128).toString().trim();
  const packed = regular(join(dot, 'packed-refs')).toString().split(/\r?\n/);
  return packed.find((line) => line.endsWith(' ' + ref))?.split(' ')[0];
}

export function pullRequestObjects(
  root: string,
  directory: string,
  head: string,
  base: string,
  contents: boolean,
) {
  const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
  requireThat(oid.test(head) && oid.test(base) && head.length === base.length, 'DENIED');
  const dot = join(root, '.git'),
    objects = join(dot, 'objects');
  for (const path of [dot, objects])
    requireThat(realpathSync(path) === path && lstatSync(path).isDirectory(), 'DENIED');
  for (const path of ['commondir', 'objects/info/alternates', 'objects/info/http-alternates'])
    requireThat(!lstatSync(join(dot, path), { throwIfNoEntry: false }), 'DENIED');
  for (const entry of readdirSync(objects, { withFileTypes: true })) {
    requireThat(!entry.isSymbolicLink(), 'DENIED');
    // Git follows loose objects and commit-graph files as well as packs.
    // No entry in those directories may redirect a read outside the repository.
    if (!entry.isDirectory()) continue;
    const child = join(objects, entry.name);
    if (entry.name === 'pack' || /^[0-9a-f]{2}$/i.test(entry.name))
      requireThat(
        readdirSync(child, { withFileTypes: true }).every((f) => f.isFile()),
        'DENIED',
      );
    if (entry.name === 'info') {
      for (const f of readdirSync(child, { withFileTypes: true })) {
        requireThat(!f.isSymbolicLink(), 'DENIED');
        if (f.name === 'commit-graphs')
          requireThat(
            f.isDirectory() &&
              readdirSync(join(child, f.name), { withFileTypes: true }).every((g) => g.isFile()),
            'DENIED',
          );
      }
    }
  }
  if (localHead(dot) !== head) return;
  const windows = process.platform === 'win32';
  const program = windows
    ? join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Git', 'cmd', 'git.exe')
    : '/usr/bin/git';
  requireThat(
    isAbsolute(program) &&
      !relative(program, realpathSync(program)) &&
      (isAbsolute(relative(root, program)) || /^\.\.[\\/]/.test(relative(root, program))),
    'DENIED',
  );
  if (process.platform === 'darwin')
    requireThat(
      existsSync('/Library/Developer/CommandLineTools/usr/bin/git') ||
        existsSync('/Applications/Xcode.app/Contents/Developer/usr/bin/git'),
      'UNAVAILABLE',
    );
  const scratch = mkdtempSync(join(directory, 'pr-objects-'));
  try {
    mkdirSync(join(scratch, 'refs'));
    writeFileSync(join(scratch, 'HEAD'), head + '\n');
    writeFileSync(
      join(scratch, 'config'),
      head.length === 64 ? '[core]\nrepositoryformatversion = 1\n[extensions]\nobjectFormat = sha256\n' : '',
    );
    const read = (args: string[]) =>
      execFileSync(program, ['--no-pager', '--git-dir=' + scratch, ...args], {
        cwd: scratch,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 10000,
        maxBuffer: caps.text,
        env: {
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null',
          GIT_OBJECT_DIRECTORY: objects,
          GIT_NO_REPLACE_OBJECTS: '1',
          GIT_NO_LAZY_FETCH: '1',
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_ALLOW_PROTOCOL: '',
          HOME: scratch,
          PATH: dirname(program),
          LANG: 'C',
          ...(windows && { SystemRoot: process.env['SystemRoot'] }),
        },
      });
    const ancestor = read(['merge-base', '--all', base, head]).toString().trim();
    requireThat(oid.test(ancestor), 'CONFLICT');
    const tree = (id: string) => read(['ls-tree', '-r', '-z', id]);
    const before = tree(ancestor),
      after = tree(head);
    const data = contents
      ? read([
          'diff-tree',
          '--no-commit-id',
          '--no-ext-diff',
          '--no-textconv',
          '--no-renames',
          '--no-color',
          '--unified=5',
          '-p',
          '-r',
          ancestor,
          head,
          '--',
        ])
      : undefined;
    requireThat(localHead(dot) === head, 'CONFLICT');
    return { ancestor, before, after, data };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

import { test, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { withTempDirectory } from '@omnioperator/testing';
import {
  advancePublication,
  preparePublication,
  reconcileRemotes,
  taskRef,
  refName,
  type Port,
  type Publication,
} from '@omnioperator/git-governance';

const remotes = ['first', 'second'];
const a = 'a'.repeat(40),
  b = 'b'.repeat(40),
  target = 'refs/heads/main';
const make = (remote: string, expected = a, candidate = b) =>
  preparePublication(
    { action: 'push', repository: 'synthetic', target, expected, candidate, remote },
    'scope',
    100,
    remotes,
  );
test('deny snapshots and untrusted refs, missing or expired grants and stale base', async () => {
  for (const ref of [
    'refs/heads/owa',
    'refs/heads/sandbox',
    'refs/heads/microkernel',
    'refs/heads/agent-runtime',
    'refs/heads/coding-pack',
    'refs/heads/A..B',
    'refs/heads/x.lock',
    'main',
    'refs/heads/-u',
  ])
    expect(() => refName(ref)).toThrow();
  expect(() => make('other')).toThrow();
  const p = make('first');
  const port: Port = {
    authorized: () => false,
    observe: async () => a,
    ancestor: () => true,
    apply: async () => {
      throw Error('not called');
    },
    inspect: async () => undefined,
  };
  const advance = () =>
    advancePublication(
      p,
      'scope',
      100,
      remotes,
      () => 1,
      port,
      () => {},
    );
  await expect(advance()).rejects.toThrow('APPROVAL');
  port.authorized = (k) => k === p.approval;
  port.ancestor = () => false;
  await expect(advance()).rejects.toThrow('NON_FAST_FORWARD');
  port.observe = async () => b;
  expect((await advance()).state).toBe('conflict');
});
test('isolated temporary Git repositories, real task branch, atomic promotion, two file remotes and lost acknowledgment', async () => {
  await withTempDirectory(async (root) => {
    const work = join(root, 'work'),
      hooks = join(root, 'disabled-hooks');
    mkdirSync(work);
    mkdirSync(hooks);
    // Fixed synthetic Git fixtures, no user configuration or remote credentials.
    const env = {
      PATH: process.env['PATH'],
      SystemRoot: process.env['SystemRoot'],
      HOME: root,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(root, 'empty'),
      GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: 'file',
      GIT_AUTHOR_NAME: 'Synthetic fixture',
      GIT_COMMITTER_NAME: 'Synthetic fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    };
    function git(...args: string[]) {
      return execFileSync('git', ['-c', 'core.hooksPath=' + hooks, '-c', 'commit.gpgSign=false', ...args], {
        cwd: work,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 5000,
      }).trim();
    }
    for (const r of remotes) git('init', '--bare', '--initial-branch=main', join(root, r));
    git('init', '--initial-branch=main');
    const commit = (body: string) => {
      writeFileSync(join(work, 'source'), body);
      git('add', '--', 'source');
      git('commit', '-qm', 'test fixture');
      return git('rev-parse', 'HEAD');
    };
    const base = commit('a');
    for (const r of remotes) {
      git('remote', 'add', r, join(root, r));
      git('push', r, target);
    }
    git('switch', '-c', taskRef('feature', 1).slice(11));
    const candidate = commit('b');
    git('update-ref', target, candidate, base);
    expect(() => git('update-ref', target, candidate, base)).toThrow();
    let count = 0;
    const sent = new Map<string, { id: string; clear: boolean }>();
    const p = remotes.map((r) => make(r, base, candidate));
    const port: Port = {
      authorized: (k) => p.some((r) => r.approval === k),
      ancestor: (old, next) => git('merge-base', '--is-ancestor', old, next) === '',
      observe: async (req) => git('ls-remote', '--exit-code', req.remote ?? '', req.target).split(/\s/)[0],
      async apply(req, key) {
        count++;
        git(
          'push',
          '--force-with-lease=' + target + ':' + req.expected,
          req.remote ?? '',
          req.candidate + ':' + target,
        );
        const proof = { id: key, clear: true };
        sent.set(key, proof);
        if (req.remote === 'second') throw Error('lost acknowledgement');
        return proof;
      },
      inspect: async (k) => sent.get(k),
    };
    const store = new Map<string, Publication>();
    const step = (row: Publication) =>
      advancePublication(
        row,
        'scope',
        100,
        remotes,
        () => 1,
        port,
        (fact) => store.set(fact.key, fact),
      );
    const rows = await Promise.all(p.map(step));
    expect(reconcileRemotes(rows, remotes)).toMatchObject({ state: 'partial', outstanding: ['second'] });
    for (let i = 0; i < 2; i++) {
      const recovered = await Promise.all([...store.values()].map((r) => step(structuredClone(r))));
      expect(reconcileRemotes(recovered, remotes).state).toBe('published');
    }
    expect(count).toBe(2);
  });
}, 20000);

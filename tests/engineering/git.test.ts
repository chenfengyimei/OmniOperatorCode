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

import { openEngineeringLedger } from '@omnioperator/engineering-host';
import { bindReferences, proposeIntegration } from '@omnioperator/coding-pack/governance-v1';
import { hash, treeDigest, textDigest, type FileEntry } from '@omnioperator/cp-core';
const remotes = ['first', 'second'];
const binding = {
  project: 'example',
  repository: 'synthetic',
  actor: 'writer',
  assignment: 'feature',
  generation: 1,
  policy: 'locked',
  expires: 100,
  remotes,
};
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
    const next = commit('changed again'),
      authorized = new Set<string>();
    port.authorized = (approval) => authorized.has(approval);
    for (let round = 0; round < 3; round++) {
      const ledger = openEngineeringLedger('example', 'owner', join(root, 'journal'));
      try {
        const controller = bindReferences(ledger, binding, () => (round ? 101 : 1), port);
        if (!round) {
          for (const remote of remotes)
            authorized.add(controller.prepare(make(remote, candidate, next).plan).approval);
        } else authorized.clear();
        const facts = controller.inspect();
        expect(facts).toHaveLength(2);
        const publication = await Promise.all(facts.map((r) => controller.advance(r.key)));
        expect(reconcileRemotes(publication, remotes).state).toBe(round ? 'published' : 'partial');
        expect(count).toBe(4);
        ledger.checkpoint();
      } finally {
        ledger.close();
      }
    }
    for (const remote of remotes) expect(git('ls-remote', remote, target).split(/\s/)[0]).toBe(next);
    expect(count).toBe(4);
    const db = openEngineeringLedger('example', 'owner', join(root, 'journal'));
    try {
      const zero = '0'.repeat(40),
        ref = 'refs/tags/accepted',
        tagPort: Port = {
          ...port,
          observe: async (req) => (git('tag', '--list', 'accepted') ? git('rev-parse', req.target) : zero),
          apply: async (req, key) => {
            git('update-ref', req.target, req.candidate, req.expected);
            return { id: key, clear: true };
          },
        };
      const app = bindReferences(db, binding, () => 5, tagPort);
      const tag = app.prepare({
        action: 'tag',
        repository: 'synthetic',
        expected: zero,
        target: ref,
        candidate: next,
      });
      authorized.add(tag.approval);
      expect((await app.advance(tag.key)).state).toBe('verified');
      const second = app.prepare({ ...tag.plan, candidate: base });
      authorized.add(second.approval);
      expect((await app.advance(second.key)).state).toBe('conflict');
      expect(git('rev-parse', ref)).toBe(next);
    } finally {
      db.close();
    }
  });
}, 20000);

test('one durable sender, target locked throughout uncertain recovery, unrelated references proceed', async () => {
  const db = openEngineeringLedger('example', 'owner');
  let sends = 0,
    settled = false;
  const port: Port = {
    authorized: () => true,
    observe: async () => a,
    ancestor: () => true,
    apply: async () => {
      sends++;
      throw Error('unknown');
    },
    inspect: async (key) => (settled ? { id: key, clear: true } : undefined),
  };
  try {
    const old = bindReferences(db, binding, () => 1, port);
    const job = old.prepare(make('first').plan);
    const results = await Promise.allSettled([old.advance(job.key), old.advance(job.key)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(old.prepare(job.plan).state).toBe('review');
    expect(sends).toBe(1);
    const next = bindReferences(db, { ...binding, generation: 2 }, () => 1, port);
    await expect(next.advance(job.key)).rejects.toThrow('DENIED');
    const other = next.prepare(job.plan);
    await expect(next.advance(other.key)).rejects.toThrow('BLOCKED');
    expect((await old.advance(job.key)).state).toBe('review');
    expect(sends).toBe(1);
    expect((await next.advance(next.prepare(make('second').plan).key)).state).toBe('review');
    expect(sends).toBe(2);
    settled = true;
    expect((await old.advance(job.key)).state).toBe('unchanged');
    expect((await next.advance(other.key)).state).toBe('review');
    expect(sends).toBe(3);
    expect(() => bindReferences(db, { ...binding, project: 'other' }, () => 1, port)).toThrow('DENIED');
  } finally {
    db.close();
  }
});

test('three-way composition preserves independent lines, explicit resolution is tied to all three snapshots', () => {
  const base: FileEntry[] = [
    ['lib/a', 'one\ntwo\nthree\n'],
    ['b', 'old'],
  ];
  const current: FileEntry[] = [
    ['lib/a', 'ONE\ntwo\nthree\n'],
    ['b', 'old'],
  ];
  const incoming: FileEntry[] = [
    ['lib/a', 'one\ntwo\nTHREE\n'],
    ['c', 'added'],
  ];
  const snapshot = { base, current, incoming };
  const policy = {
    current: () => hash([base, current, incoming].map(treeDigest)),
    canRead: () => true,
    canChange: () => true,
    approved: (_d: string) => false,
  };
  const result = proposeIntegration(snapshot, policy);
  expect(result).toMatchObject({
    state: 'candidate',
    files: [
      ['c', 'added'],
      ['lib/a', 'ONE\ntwo\nTHREE\n'],
    ],
  });
  expect(() => proposeIntegration(snapshot, { ...policy, canChange: () => false })).toThrow('DENIED');
  incoming[0] = ['lib/a', 'other\ntwo\nthree\n'];
  const blocked = proposeIntegration(snapshot, policy);
  expect(blocked.state).toBe('conflict');
  expect(blocked).not.toHaveProperty('files');
  if (blocked.state !== 'conflict' || !blocked.conflicts[0]) throw Error('expected conflict');
  const id = blocked.conflicts[0].id,
    body = 'reviewed';
  const resolution = [{ id, body }];
  expect(() => proposeIntegration(snapshot, policy, resolution)).toThrow('APPROVAL');
  policy.approved = (d) => d === hash([id, textDigest(body)]);
  const approved = proposeIntegration(snapshot, policy, resolution);
  expect(approved).toMatchObject({
    state: 'candidate',
    files: [
      ['c', 'added'],
      ['lib/a', body],
    ],
  });
  incoming.push(['d', 'other']);
  expect(() => proposeIntegration(snapshot, policy, resolution)).toThrow('STALE');
  expect(base[0]?.[1]).toBe('one\ntwo\nthree\n');
});

test('publication of a local archival tag is create-only and cannot overwrite frozen refs', async () => {
  const tag = {
    action: 'tag' as const,
    repository: 'synthetic',
    expected: '0'.repeat(40),
    candidate: b,
    target: 'refs/tags/release',
  };
  let head = tag.expected,
    sends = 0;
  const db = openEngineeringLedger('example', 'owner');
  try {
    const api = bindReferences(db, binding, () => 1, {
      authorized: () => true,
      observe: async () => head,
      ancestor: () => false,
      apply: async (req, key) => {
        sends++;
        head = req.candidate;
        return { id: key, clear: true };
      },
      inspect: async () => undefined,
    });
    const first = api.prepare(tag);
    expect((await api.advance(first.key)).state).toBe('verified');
    expect((await api.advance(api.prepare(tag).key)).state).toBe('verified');
    expect((await api.advance(api.prepare({ ...tag, candidate: a }).key)).state).toBe('conflict');
    expect(() => api.prepare({ ...tag, expected: a })).toThrow();
    expect(() => api.prepare({ ...tag, target: 'refs/tags/owa' })).toThrow();
    expect(sends).toBe(1);
  } finally {
    db.close();
  }
});

import { protectedName, snapshots } from '@omnioperator/cp-core/refs-v1';
test('all six archived snapshots stay frozen across case variants, branches and tags', () => {
  expect(snapshots).toEqual(['microkernel', 'sandbox', 'agent-runtime', 'owa', 'coding-pack', 'omnicode']);
  for (const name of snapshots) {
    for (const short of [name, name.toUpperCase()]) {
      expect(protectedName(short)).toBe(true);
      expect(() => refName('refs/heads/' + short)).toThrow('PROTECTED');
      expect(() => refName('refs/tags/' + short, true)).toThrow('PROTECTED');
    }
  }
  expect(refName('refs/heads/omnicode-fix')).toBe('refs/heads/omnicode-fix');
});

// Opt-in fault lab. Existing commits only, on a fresh branch with a guarded compare-and-delete.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { publication } from '@omnioperator/product-delivery';
import { openJournal, digest } from '@omnioperator/product-store';

const urls = {
  github: 'https://github.com/chenfengyimei/OmniOperatorCode.git',
  gitee: 'https://gitee.com/chenfengloveyuri/OmniOperatorCode.git',
};
if (process.env.CI || process.env.OMNI_GIT_LAB_CONFIRM !== 'temporary-branch-only') {
  console.error('UNTESTED · Requires explicit temporary branch authorization.');
  process.exit(3);
}
const root = process.cwd();
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'omnicode-publish-')));
const lab = join(tmp, 'repo.git');
process.on('exit', () => {
  if (existsSync(tmp)) rmSync(tmp, { force: true, recursive: true });
});
const proxy = process.env.OMNI_GITHUB_PROXY;
assert(!proxy || /^http:\/\/127\.0\.0\.1:\d+$/.test(proxy));
const invoke = (cwd, args, env = {}) =>
  spawnSync('git', [...(proxy ? ['-c', 'http.https://github.com/.proxy=' + proxy] : []), ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
  });
function git(cwd, ...args) {
  const r = invoke(cwd, args);
  if (r.status !== 0) throw Error('Git failed: ' + args[0] + ' exit ' + r.status);
  return r.stdout.trim();
}
assert.equal(git(root, 'branch', '--show-current'), 'main');
assert.deepEqual(
  git(root, 'remote', 'get-url', '--push', '--all', 'origin').split('\n'),
  Object.values(urls),
);
const target = 'refs/heads/omnicode-lab-' + randomBytes(10).toString('hex');
const candidate = git(root, 'rev-parse', 'HEAD'),
  expected = git(root, 'rev-parse', 'HEAD^');
const owner =
  git(root, 'config', '--local', 'user.name') + ' <' + git(root, 'config', '--local', 'user.email') + '>';
for (const oid of [candidate, expected]) {
  assert.equal(git(root, 'show', '-s', '--format=%an <%ae>', oid), owner);
  assert.equal(git(root, 'show', '-s', '--format=%cn <%ce>', oid), owner);
}
const hook = resolve(git(root, 'rev-parse', '--git-path', 'hooks/pre-push'));
const zero = '0'.repeat(candidate.length);
const remotes = Object.keys(urls);
function read(name, ref = target) {
  assert(Object.hasOwn(urls, name));
  const data = git(root, 'ls-remote', '--heads', urls[name], ref);
  if (!data) return undefined;
  const [oid, actual] = data.split('\t');
  assert.equal(actual, ref);
  return oid;
}
for (const remote of remotes) {
  assert.equal(read(remote, 'refs/heads/main'), candidate);
  assert.equal(read(remote), undefined);
}
git(tmp, 'init', '--bare', '--quiet', lab);
git(lab, 'fetch', '--no-tags', '--quiet', root, candidate);
// Respect the repository-specific helper, without copying any credential values.
for (const url of Object.values(urls)) {
  const field = 'credential.' + url + '.helper';
  const helpers = invoke(root, ['config', '--local', '--get-all', field]);
  if (helpers.status === 0)
    for (const name of helpers.stdout.trimEnd().split('\n')) {
      const binary = name.replace(/\/gh auth git-credential$/, '/gh');
      assert(!name || (binary.startsWith('/') && !/[\s;|&$]/.test(binary) && existsSync(binary)));
      git(lab, 'config', '--local', '--add', field, name);
    }
}
git(lab, 'remote', 'add', 'origin', urls.github);
for (const url of Object.values(urls)) git(lab, 'remote', 'set-url', '--add', '--push', 'origin', url);
const hooks = join(lab, 'hooks');
mkdirSync(hooks, { recursive: true });
const blocked = join(tmp, 'unsubmitted');
writeFileSync(
  join(hooks, 'pre-push'),
  [
    '#!/bin/sh',
    'set -eu',
    'payload=$(cat)',
    'if [ -x "$ORIGINAL_HOOK" ];then printf "%s\\n" "$payload" | "$ORIGINAL_HOOK" "$@";fi',
    'if [ -z "$payload" ];then exit 0;fi',
    'printf "%s\\n" "$payload" | while read -r source oid ref previous;do',
    '  test "$ref" = "$LAB_REF"',
    '  test "$oid" = "$NEXT_OID"',
    '  case "$previous" in "$BEFORE_OID"|"$ALTERNATE_OID") ;; *) exit 71 ;; esac',
    '  if [ "$INJECT" = yes ] && [ "$2" = "$SECONDARY" ];then printf "%s" "$ref" > "$REFUSAL"; exit 72;fi',
    'done',
    '',
  ].join('\n'),
  { mode: 0o700, flag: 'wx' },
);
const push = (to, before, alternate = before, inject = false, remote = 'origin', dry = false) => {
  const refspec = (to === zero ? '' : to) + ':' + target;
  const r = invoke(lab, ['push', '--porcelain', ...(dry ? ['--dry-run'] : []), remote, refspec], {
    LAB_REF: target,
    BEFORE_OID: before,
    ALTERNATE_OID: alternate,
    NEXT_OID: to,
    REFUSAL: blocked,
    SECONDARY: urls.gitee,
    ORIGINAL_HOOK: hook,
    INJECT: inject ? 'yes' : 'no',
  });
  if (r.status !== 0) {
    const category = /authentication|password|username|credential/i.test(r.stderr)
      ? 'AUTH'
      : /403|permission/i.test(r.stderr)
        ? 'ACCESS'
        : /denied|rejected/i.test(r.stderr)
          ? 'REJECTED'
          : r.status === null
            ? 'TIMEOUT'
            : 'INTERRUPTED';
    throw Error('PUSH_' + category);
  }
};
console.log('Temporary branch', target);
const path = join(tmp, 'facts.sqlite');
let db = openJournal(path, 'lab');
const slot = {
  read: () => db.get('publish', 'batch'),
  compareAndSet(previous, next) {
    db.atomic(() => {
      assert.equal(digest(slot.read() ?? null), digest(previous ?? null));
      db.put('publish', 'batch', next);
    });
  },
};
const approvals = new Set();
let calls = 0,
  refused;
const port = {
  now: Date.now,
  approved: (value) => approvals.has(value),
  ancestor: (from, to) => invoke(lab, ['merge-base', '--is-ancestor', from, to]).status === 0,
  read: async (remote, ref) => read(remote, ref),
  async submit(rows) {
    calls++;
    if (calls === 1) {
      assert.deepEqual(
        rows.map((r) => r.plan.remote),
        remotes,
      );
      refused = rows[1].key;
      push(candidate, expected, expected, true);
      throw Error('missing refusal');
    }
    assert.equal(calls, 2);
    assert.deepEqual(
      rows.map((r) => r.plan.remote),
      ['gitee'],
    );
    push(candidate, expected, expected, false, urls.gitee);
    throw Error('acknowledgement lost');
  },
  async inspect(key) {
    if (key === refused && existsSync(blocked) && readFileSync(blocked, 'utf8') === target)
      return 'unsubmitted';
    return 'stopped';
  },
};
try {
  push(expected, zero, zero, false, 'origin', true);
  push(expected, zero);
  for (const r of remotes) assert.equal(read(r), expected);
  const spec = {
    repository: 'omnioperatorcode',
    target,
    candidate,
    expected,
    remotes,
    scope: target,
    deadline: Date.now() + 300000,
  };
  // An older proposal must lose to the already visible remote parent.
  // No branch is moved for the rejected attempts below.
  const stale = publication({ ...spec, expected: git(root, 'rev-parse', 'HEAD^^') }, port, slot);
  for (const row of stale.propose()) approvals.add(row.approval);
  await assert.rejects(stale.publish(), /CONFLICT/);
  const pub = publication(spec, port, slot);
  const approvers = pub.propose().map((row) => row.approval);
  for (const id of approvers) approvals.add(id);
  approvals.delete(approvers[1]);
  await assert.rejects(pub.publish(), /DENIED/);
  approvals.add(approvers[1]);
  const isolated = publication(
    spec,
    {
      ...port,
      read: async (remote, ref) => {
        if (remote === 'gitee') throw Error('OFFLINE');
        return port.read(remote, ref);
      },
    },
    slot,
  );
  await assert.rejects(isolated.publish(), /OFFLINE/);
  assert.equal(calls, 0);
  assert.equal(slot.read(), undefined);
  console.log('Preflight rejected stale base, revoked approval and injected offline read; zero submissions');
  const failed = await pub.publish();
  console.log('After local pre-push refusal', failed);
  assert.equal(failed.state, 'partial');
  assert.deepEqual(failed.outstanding, ['gitee']);
  assert(existsSync(blocked));
  db.close();
  db = openJournal(path, 'lab');
  const reopened = publication(spec, port, slot);
  await assert.rejects(reopened.publish(true), /DENIED/);
  for (const row of reopened.propose(true)) approvals.add(row.approval);
  const result = await reopened.publish(true);
  assert.equal(result.state, 'published');
  console.log('After lost acknowledgement', result);
  db.close();
  db = openJournal(path, 'lab');
  assert.equal((await publication(spec, port, slot).inspect()).state, 'published');
  assert.equal(calls, 2);
  for (const r of remotes) assert.equal(read(r), candidate);
} finally {
  db.close();
  let absent = false;
  try {
    for (let i = 0; i < 3; i++) {
      const refs = remotes.map((r) => read(r));
      if (refs.every((v) => !v)) {
        absent = true;
        break;
      }
      assert(
        refs.every((v) => !v || v === candidate || v === expected),
        'Unexpected owner. Refusing cleanup.',
      );
      try {
        if (refs.every(Boolean)) push(zero, candidate, expected);
        else push(zero, candidate, expected, false, urls[remotes[refs.findIndex(Boolean)]]);
      } catch {
        console.error('Checking both refs after interrupted cleanup');
      }
    }
    assert(absent || remotes.every((name) => !read(name)), 'CLEANUP_REQUIRED');
    console.log('Both temporary refs absent', target);
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
}

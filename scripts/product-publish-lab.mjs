// Explicit synthetic SDK publication. No remotes, credentials or Git helpers from the fixture.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
const github = 'https://github.com/chenfengyimei/OmniOperatorCode.git';
const gitee = 'https://gitee.com/chenfengloveyuri/OmniOperatorCode.git';
export function publicationLab(pin, path) {
  assert(
    process.platform === 'darwin' &&
      !process.env.CI &&
      !process.env.OPENCODE_GO_API_KEY &&
      process.env.OMNI_GIT_LAB_CONFIRM === 'temporary-branch-only',
  );
  const proxy = process.env.OMNI_GITHUB_PROXY;
  assert(!proxy || /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(proxy));
  const git = (...args) => {
    const r = spawnSync(
      pin.program,
      [...(proxy ? ['-c', 'http.https://github.com/.proxy=' + proxy] : []), ...args],
      {
        encoding: 'utf8',
        timeout: 60000,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_ALTERNATE_OBJECT_DIRECTORIES: join(path, '.git', 'objects'),
        },
      },
    );
    if (r.status !== 0) throw Error('LAB_GIT_' + args[0]);
    return r.stdout.trim();
  };
  assert.equal(git('branch', '--show-current'), 'main');
  assert.equal(git('remote', 'get-url', '--push', '--all', 'origin'), [github, gitee].join('\n'));
  for (const f of ['name', 'email']) assert(git('config', '--local', 'user.' + f) === pin[f]);
  const helper = git('config', '--local', '--get-all', 'credential.' + github + '.helper');
  assert(/^\/[A-Za-z0-9._/-]+\/gh auth git-credential$/.test(helper));
  const githubCli = realpathSync(helper.split(' ')[0]);
  const githubCliDigest = createHash('sha256').update(readFileSync(githubCli)).digest('hex');
  const branch = 'omnicode-lab-' + randomBytes(10).toString('hex');
  const target = 'refs/heads/' + branch;
  const read = (url, ref = target) => {
    const s = git('ls-remote', '--heads', url, ref);
    if (!s) return;
    const [oid, t] = s.split('\t');
    assert(t === ref && /^[a-f0-9]{40}$/.test(oid));
    return oid;
  };
  const urls = [github, gitee];
  const main = git('rev-parse', 'HEAD');
  return {
    branch,
    config: { github, gitee, githubCli, githubCliDigest, githubProxy: proxy },
    async verify(parent, commit, send) {
      assert(git('rev-parse', commit + '^') === parent);
      for (const oid of [parent, commit])
        for (const f of ['%an <%ae>', '%cn <%ce>'])
          assert(git('show', '-s', '--format=' + f, oid) === pin.name + ' <' + pin.email + '>');
      for (const url of urls) {
        assert.equal(read(url, 'refs/heads/main'), main);
        assert.equal(read(url), undefined);
      }
      console.log(JSON.stringify({ target, parent, commit }));
      // The synthetic parent lives in the disposable object store. Never
      // record it in the operator checkout's origin/* tracking namespace.
      const remote = 'trial-' + branch;
      const push = (...args) =>
        git(
          '-c',
          'remote.' + remote + '.url=' + github,
          '-c',
          'remote.' + remote + '.pushurl=' + github,
          '-c',
          'remote.' + remote + '.pushurl=' + gitee,
          'push',
          ...args,
        );
      const localRefs = () => git('for-each-ref', '--format=%(refname)', 'refs/remotes/*/' + branch);
      assert.equal(localRefs(), '');
      const create = [
        '--porcelain',
        '--no-follow-tags',
        '--force-with-lease=' + target + ':',
        remote,
        parent + ':' + target,
      ];
      push('--dry-run', ...create);
      try {
        push(...create);
        for (const u of urls) assert.equal(read(u), parent);
        const result = await send();
        console.log(
          JSON.stringify({ client: result.state, remotes: result.results?.map((r) => [r.remote, r.state]) }),
        );
        assert.equal(result.state, 'published');
        assert.equal(result.results.length, 2);
        for (const u of urls) assert.equal(read(u), commit);
      } finally {
        const refs = urls.map((u) => read(u));
        assert(
          refs.every((oid) => !oid || oid === parent || oid === commit),
          'CLEANUP_OWNERSHIP',
        );
        for (const [i, u] of urls.entries()) {
          if (refs[i])
            git('push', '--porcelain', '--force-with-lease=' + target + ':' + refs[i], u, ':' + target);
        }
        for (const u of urls) {
          assert.equal(read(u), undefined);
          assert.equal(read(u, 'refs/heads/main'), main);
        }
        assert.equal(localRefs(), '');
        console.log(JSON.stringify({ target, absent: 2, mainUnchanged: true, trackingRefs: 0 }));
      }
    },
  };
}

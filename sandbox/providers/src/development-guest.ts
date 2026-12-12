/** Immutable SB06 entry file. Staged as /work/start.mjs, never imported into the host. */
import { existsSync, readFileSync, mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

function localCandidate(root: string, files: [string, string][]) {
  // A disposable branch inside the guest only. No host object database, config, hooks or remotes.
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: '/tmp',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
    GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
  };
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync(
      '/usr/bin/git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'protocol.allow=never',
        ...args,
      ],
      { cwd, env, encoding: 'utf8', timeout: 1300, maxBuffer: 8192 },
    );
    if (r.status !== 0 || r.error) throw Error();
    return r.stdout.trim();
  };
  git(root, 'init', '--template=', '-b', 'base');
  git(root, 'add', '-Af', '--', '.');
  git(root, 'commit', '-qm', 'base');
  const base = git(root, 'rev-parse', 'HEAD');
  const wt = mkdtempSync('/tmp/task-');
  git(root, 'worktree', 'add', '--quiet', '-b', 'task', wt, base);
  git(wt, 'rm', '-qrf', '--', '.');
  for (const [path, text] of files) {
    if (!path || path.split('/').some((x) => !x || x === '.' || x === '..' || x.toLowerCase() === '.git'))
      throw Error();
    const dest = join(wt, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, text, { flag: 'wx', mode: 0o600 });
  }
  git(wt, 'add', '-Af', '--', '.');
  git(wt, 'commit', '-qm', 'candidate');
  const candidate = git(wt, 'rev-parse', 'HEAD'),
    tree = git(wt, 'rev-parse', 'HEAD^{tree}');
  git(root, 'merge-base', '--is-ancestor', base, candidate);
  if (git(root, 'rev-parse', 'HEAD') !== base || git(wt, 'status', '--porcelain')) throw Error();
  git(root, 'worktree', 'remove', wt);
  git(root, 'branch', '-D', 'task');
  return { base, candidate, tree, clean: !git(root, 'status', '--porcelain') };
}

async function stdio(root: string, server: string, config: { schema: unknown; tool: string; args: unknown }) {
  const child = spawn('/usr/bin/node', [server], {
    cwd: root,
    env: { HOME: '/tmp', PATH: '/usr/bin:/bin' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const end = setTimeout(() => child.kill('SIGKILL'), 2800);
  child.stdin.on('error', () => child.kill('SIGKILL'));
  const stream = child.stdout[Symbol.asyncIterator]();
  let carry: Buffer = Buffer.alloc(0);
  async function send(method: string, params: unknown, id?: number) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    if (!id) return;
    while (!carry.includes(10)) {
      const chunk = await stream.next();
      if (chunk.done || carry.length + chunk.value.length > 16384) throw Error();
      carry = Buffer.concat([carry, chunk.value]);
    }
    const n = carry.indexOf(10);
    const row = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(carry.subarray(0, n)));
    carry = carry.subarray(n + 1);
    if (row.jsonrpc !== '2.0' || row.id !== id || 'method' in row || 'error' in row || carry.length)
      throw Error();
    return row.result;
  }
  try {
    const protocolVersion = '2025-11-25';
    const session = await send(
      'initialize',
      { protocolVersion, capabilities: {}, clientInfo: { name: 'OmniOperatorCode', version: '1.0.0' } },
      1,
    );
    if (session.protocolVersion !== protocolVersion || !session.capabilities?.tools) throw Error();
    await send('notifications/initialized', {});
    const catalog = await send('tools/list', {}, 2);
    if (catalog.nextCursor || !Array.isArray(catalog.tools) || catalog.tools.length > 128) throw Error();
    const choices = catalog.tools.filter((t: { name: string }) => t.name === config.tool);
    if (choices.length !== 1 || !isDeepStrictEqual(config.schema, choices[0].inputSchema)) throw Error();
    const answer = await send('tools/call', { name: config.tool, arguments: config.args }, 3);
    const value = answer.content;
    if (
      answer.isError ||
      !Array.isArray(value) ||
      value.length !== 1 ||
      value[0].type !== 'text' ||
      typeof value[0].text !== 'string'
    )
      throw Error();
    return { text: value[0].text, trust: 'untrusted' };
  } finally {
    clearTimeout(end);
    child.stdin.end();
    child.kill('SIGKILL');
  }
}
async function execute() {
  if (
    process.platform !== 'linux' ||
    process.cwd() !== '/work' ||
    !process.getuid?.() ||
    !existsSync('/.dockerenv') ||
    process.argv[1] !== '/work/start.mjs'
  )
    throw Error('container only');
  const plan = JSON.parse(process.argv.slice(2).join(''));
  if (!/^[a-f0-9]{64}$/.test(plan.key)) throw Error();
  const root = mkdtempSync('/tmp/job-');
  const file = (path: string) => {
    if (
      !path ||
      path.includes('\\') ||
      path.split('/').some((x) => !x || x === '.' || x === '..' || x.toLowerCase() === '.git')
    )
      throw Error();
    return join(root, path);
  };
  for (const [path, value] of plan.files) {
    const p = file(path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, value, { flag: 'wx', mode: 0o600 });
  }
  let result: unknown;
  if (plan.kind === 'worktree') result = localCandidate(root, plan.candidate);
  else if (plan.kind === 'stdio') result = await stdio(root, file(plan.rpc.server), plan.rpc);
  else if (plan.kind === 'test' || plan.kind === 'command') {
    const { program, args, timeoutMs, cwd } = plan.command;
    const executable = new Map([
      ['node', '/usr/bin/node'],
      ['sh', '/usr/bin/dash'],
      ['python', '/usr/bin/python3'],
      ['go', '/usr/bin/go'],
      ['rustc', '/usr/bin/rustc'],
      ['gcc', '/usr/bin/gcc'],
    ]).get(program);
    if (!executable) throw Error();
    const r = spawnSync(executable, args, {
      cwd: cwd === '.' ? root : file(cwd),
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: 32768,
      env: {
        GOROOT: '/usr/lib/go-1.22',
        GOCACHE: '/tmp/cache',
        GOPROXY: 'off',
        GOSUMDB: 'off',
        CI: '1',
        LANG: 'C',
        TZ: 'UTC',
        HOME: '/tmp',
        PATH: '/usr/local/bin:/usr/bin:/bin',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    result = {
      status: r.error || r.signal ? 'inconclusive' : r.status === 0 ? 'passed' : 'failed',
      exit: r.status,
      outputDigest: createHash('sha256')
        .update(r.stdout ?? '')
        .update(r.stderr ?? '')
        .digest('hex'),
    };
  } else if (plan.kind === 'read') {
    result = { file: plan.file, text: readFileSync(file(plan.file), 'utf8') };
  } else if (plan.kind === 'edit') {
    const dest = file(plan.file);
    if (readFileSync(dest, 'utf8') !== plan.old) throw Error();
    writeFileSync(dest, plan.updated, { flag: 'w' });
    result = { file: plan.file, text: readFileSync(dest, 'utf8') };
  } else throw Error();
  const text = JSON.stringify({ key: plan.key, result });
  if (Buffer.byteLength(text) > 4000) throw Error();
  // The host compares the bounded file against the exact receipt digest after proof of stop.
  writeFileSync('/work/out/' + plan.key, text, { flag: 'wx', flush: true });
  process.stdout.write(text);
}
try {
  await execute();
} catch {
  process.exitCode = 1;
}

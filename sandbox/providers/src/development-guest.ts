/** Immutable SB06 entry file. Staged as /work/start.mjs, never imported into the host. */
import { existsSync, readFileSync, mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

function execute() {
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
  if (plan.kind === 'test') {
    const { program, args, timeoutMs, cwd } = plan.command;
    const executable = new Map([
      ['node', '/usr/bin/node'],
      ['python', '/usr/bin/python3'],
      ['go', '/usr/bin/go'],
      ['rustc', '/usr/bin/rustc'],
    ]).get(program);
    if (!executable) throw Error();
    const r = spawnSync(executable, args, {
      cwd: cwd === '.' ? root : file(cwd),
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: 32768,
      env: { CI: '1', LANG: 'C', TZ: 'UTC', HOME: '/tmp', PATH: '/usr/local/bin:/usr/bin:/bin' },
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
  execute();
} catch {
  process.exitCode = 1;
}

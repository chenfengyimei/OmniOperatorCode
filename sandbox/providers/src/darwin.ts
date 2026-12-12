import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, mkdirSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir, release } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const runner = '/usr/bin/sandbox-exec';
const loader = '/System/Library/Sandbox/Profiles/dyld-support.sb';
export const sha = (input: Buffer | string) => createHash('sha256').update(input).digest('hex');
export const fileHash = (path: string) => sha(readFileSync(path));

// Fail closed on systems without the platform loader profile. All dynamic paths are SBPL parameters.
export function launchArgs(
  executable: string,
  readRoots: readonly string[],
  writeRoots: readonly string[],
  args: string[],
) {
  const profile = [
    '(version 1)',
    '(deny default)',
    '(import "dyld-support.sb")',
    '(allow process-exec file-read* file-map-executable (literal (param "BIN")))',
    '(allow sysctl-read)',
  ];
  const params = ['-D', 'BIN=' + executable];
  for (const [index, root] of readRoots.entries()) {
    params.push('-D', 'R' + index + '=' + root);
    profile.push('(allow file-read* (subpath (param "R' + index + '")))');
  }
  for (const [index, root] of writeRoots.entries()) {
    params.push('-D', 'W' + index + '=' + root);
    profile.push('(allow file-write* (subpath (param "W' + index + '")))');
  }
  return [...params, '-p', profile.join('\n'), executable, ...args];
}

export function identity() {
  return sha(
    JSON.stringify([
      process.platform,
      process.arch,
      release(),
      fileHash(runner),
      fileHash(loader),
      launchArgs('identity', ['r'], ['w'], []),
    ]),
  );
}

export async function qualify() {
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch))
    throw new Error('No supported backend');
  const before = identity();
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'omni qualification-')));
  let connections = 0;
  const server = createServer((socket) => {
    connections++;
    socket.destroy();
  });
  try {
    const cwd = join(base, 'workspace');
    mkdirSync(cwd);
    mkdirSync(join(cwd, 'write'));
    writeFileSync(join(base, 'outside'), 'OUT');
    writeFileSync(join(cwd, 'input'), 'IN');
    const file = join(base, 'probe');
    const source = fileURLToPath(new URL('../native/probe.c', import.meta.url));
    const build = spawnSync('/usr/bin/cc', ['-std=c11', '-Wall', '-Werror', source, '-o', file], {
      cwd: base,
      env: { PATH: '/usr/bin:/bin', TMPDIR: base },
      timeout: 15000,
    });
    if (build.status !== 0 || !statSync(file).isFile()) throw new Error('Native probe unavailable');
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const bound = server.address();
    if (!bound || typeof bound === 'string') throw new Error('No local test endpoint');
    const port = String(bound.port);
    const opts = { cwd, env: {}, timeout: 2500, killSignal: 'SIGKILL' as const, maxBuffer: 4096 };
    // The control executes only this fixed binary built from the packaged probe, never a requested program.
    const control = spawnSync(file, ['control', port], opts);
    if (control.status !== 0) throw new Error('Control failed ' + control.status);
    await once(server, 'connection', { signal: AbortSignal.timeout(2000) });
    const confined = spawnSync(
      runner,
      launchArgs(file, [cwd], [join(cwd, 'write')], ['confined', port]),
      opts,
    );
    if (confined.status !== 0) throw new Error('Confinement failed ' + confined.status);
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    if (
      connections !== 1 ||
      readFileSync(join(cwd, 'input'), 'utf8') !== 'IN' ||
      readFileSync(join(base, 'outside'), 'utf8') !== 'OUT' ||
      ['control', 'marker'].some((name) => readFileSync(join(cwd, 'write', name), 'utf8') !== '1') ||
      identity() !== before
    )
      throw new Error('External observation mismatch');
    return { identity: before, proof: sha(before + fileHash(source) + fileHash(file)) };
  } finally {
    if (server.listening) server.close();
    rmSync(base, { recursive: true, force: true });
  }
}

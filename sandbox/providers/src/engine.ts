import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import type { Code, Signal } from '@omnioperator/protocols';
import type { Budget, Program } from '@omnioperator/sb-contracts';

export const cli = '/usr/bin/docker';
const endpoint = '--host=unix:///var/run/docker.sock';
const env = { PATH: '/usr/bin:/bin', LANG: 'C', HOME: '/nonexistent', DOCKER_CONFIG: '/nonexistent' };
export const sha = (input: Buffer | string) => createHash('sha256').update(input).digest('hex');
export const hex = (id: string) => /^[a-f0-9]{64}$/.test(id);
export function command(args: string[], timeout = 6000) {
  return execFileSync(cli, [endpoint, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
    maxBuffer: 256 * 1024,
    env,
    killSignal: 'SIGKILL',
  }).trim();
}
export function engine(image: string) {
  if (process.platform !== 'linux' || !process.getuid?.() || !/^sha256:[0-9a-f]{64}$/.test(image))
    throw Error('unsupported engine');
  const facts = JSON.parse(command(['info', '--format', '{{json .}}']));
  if (
    facts.OSType !== 'linux' ||
    facts.CgroupVersion !== '2' ||
    !facts.MemoryLimit ||
    !facts.PidsLimit ||
    !facts.CpuCfsQuota ||
    !facts.SecurityOptions?.some((v: string) => v.startsWith('name=seccomp')) ||
    facts.LiveRestoreEnabled
  )
    throw Error('unsupported limits');
  const img = JSON.parse(command(['image', 'inspect', '--format', '{{json .}}', image]));
  if (
    img.Id !== image ||
    img.Os !== 'linux' ||
    img.Config.Volumes ||
    img.Config.OnBuild?.length ||
    img.Config.Env?.length
  )
    throw Error('unexpected image');
  return sha(
    JSON.stringify([
      image,
      facts.ID,
      facts.ServerVersion,
      facts.KernelVersion,
      facts.Architecture,
      sha(readFileSync(cli)),
      facts.SecurityOptions,
    ]),
  );
}
export const limits = {
  wallMs: 10000,
  outputBytes: 1048576,
  concurrent: 1,
  processes: 64,
  memoryBytes: 268435456,
  scratchBytes: 16777216,
};
export function createArgs(
  image: string,
  name: string,
  label: string,
  root: string,
  program: Program,
  write: boolean,
  budget: Budget,
) {
  if (/[\r\n,]/.test(root) || !hex(label) || !/^omni-[a-f0-9]{64}$/.test(name)) throw Error('unbound path');
  const args = [
    'create',
    '--pull=never',
    '--name=' + name,
    '--label=omni.attempt=' + label,
    '--network=none',
    '--ipc=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--restart=no',
    '--no-healthcheck',
    '--log-driver=none',
    '--user=' + process.getuid?.() + ':65534',
    '--workdir=/work',
    '--entrypoint=/usr/bin/node',
    '--ulimit=nofile=256:256',
    '--ulimit=core=0:0',
    '--pids-limit=' + (budget.processes ?? limits.processes),
    '--memory=' + (budget.memoryBytes ?? limits.memoryBytes),
    '--memory-swap=' + (budget.memoryBytes ?? limits.memoryBytes),
    '--cpus=1',
    '--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=' + (budget.scratchBytes ?? limits.scratchBytes),
    '--mount=type=bind,src=' + root + ',dst=/work,readonly,bind-recursive=disabled',
  ];
  if (write) args.push('--mount=type=bind,src=' + root + '/out,dst=/work/out,bind-recursive=disabled');
  const known = new Map([
    ['LANG', 'C'],
    ['TZ', 'UTC'],
    ['CI', '1'],
  ]);
  for (const key of program.environment) {
    const value = known.get(key);
    if (!value) throw Error('unknown environment');
    args.push('--env=' + key + '=' + value);
  }
  args.push(image, program.executable === 'check' ? '--check' : '--', ...program.args);
  return args;
}
export function inspect(id: string, label: string) {
  if (!hex(id) || !hex(label)) throw Error('invalid engine reference');
  const record = JSON.parse(command(['container', 'inspect', '--format', '{{json .}}', id]));
  if (record.Id !== id || record.Config.Labels?.['omni.attempt'] !== label) throw Error('wrong owner');
  return record as {
    State: {
      Status: string;
      Running: boolean;
      Pid: number;
      ExitCode: number;
      OOMKilled: boolean;
      StartedAt: string;
      FinishedAt: string;
    };
    HostConfig: {
      NetworkMode: string;
      ReadonlyRootfs: boolean;
      Privileged: boolean;
      PidsLimit: number;
      Memory: number;
      Tmpfs: Record<string, string>;
    };
  };
}

export function remove(id: string, label: string) {
  const { State } = inspect(id, label);
  if (State.Running || State.Pid !== 0 || !['created', 'exited', 'dead'].includes(State.Status))
    throw Error('not stopped');
  if (command(['container', 'rm', id]) !== id) throw Error('cleanup unconfirmed');
  if (
    command(['container', 'ls', '--all', '--no-trunc', '--filter', 'id=' + id, '--format', '{{.ID}}']) !== ''
  )
    throw Error('residual');
}
export function kill(id: string, label: string) {
  const { State } = inspect(id, label);
  if (State.Running) command(['container', 'kill', '--signal=KILL', id]);
}

export interface Exit {
  code?: Code;
  exitCode?: number;
  bytes: number;
  wallMs: number;
  digest: string;
}

export function start(id: string, label: string, budget: Budget, until: number, signal: Signal) {
  const t0 = performance.now();
  const timeout = Math.min(until - Date.now(), budget.wallMs);
  if (timeout <= 0 || signal.aborted) throw Error('expired');
  const child = spawn(cli, [endpoint, 'container', 'start', '--attach', id], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  });
  const hash = createHash('sha256');
  let bytes = 0,
    reason: Code | undefined,
    finished = false;
  // Cancelling the client alone does not prove that the container was stopped.
  const stop = (code: Code) => {
    if (finished || reason) return;
    reason = code;
    try {
      kill(id, label);
    } catch {
      /* A pre-start race is reconciled again by destroy. */
    }
    if (child.exitCode === null) child.kill('SIGKILL');
  };
  const cancel = () => stop('CANCELLED');
  const result = new Promise<Exit>((resolve) => {
    const timer = setTimeout(() => stop('TIMEOUT'), timeout);
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('error', () => stop('UNAVAILABLE'));
      stream.on('data', (b: Buffer) => {
        bytes += b.length;
        if (bytes > budget.outputBytes) stop('LIMIT');
        else if (!reason) hash.update(b);
      });
    }
    let unlink = () => {};
    child.on('error', () => stop('UNAVAILABLE'));
    child.once('close', (code) => {
      clearTimeout(timer);
      finished = true;
      try {
        unlink();
      } catch {
        reason ??= 'UNAVAILABLE';
      }
      const wallMs = Math.ceil(performance.now() - t0);
      if (wallMs > timeout) reason ??= 'TIMEOUT';
      let exitCode: number | undefined;
      try {
        const { State } = inspect(id, label);
        if (State.OOMKilled) reason ??= 'LIMIT';
        if (State.Status !== 'exited' || State.Running || State.Pid !== 0 || State.ExitCode !== code)
          reason ??= 'UNAVAILABLE';
        else exitCode = State.ExitCode;
      } catch {
        reason ??= 'UNAVAILABLE';
      }
      resolve({
        bytes,
        wallMs,
        digest: hash.digest('hex'),
        ...(reason ? { code: reason } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
      });
    });
    try {
      unlink = signal.onCancel(cancel);
      if (signal.aborted) cancel();
    } catch {
      stop('UNAVAILABLE');
    }
  });
  return { result, cancel };
}

import type { Controller } from './lease-v1.js';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statfsSync, watch, type FSWatcher } from 'node:fs';
import { performance } from 'node:perf_hooks';
import type { Code, Signal, Result } from '@omnioperator/protocols';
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
    !facts.SwapLimit ||
    facts.CgroupDriver !== 'systemd' ||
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
      sha(readFileSync(new URL(import.meta.url))),
      sha(readFileSync(new URL('./container.js', import.meta.url))),
      sha(readFileSync(new URL('./input-digest.js', import.meta.url))),
      sha(readFileSync(new URL('./lease-v1.js', import.meta.url))),
      facts.SecurityOptions,
    ]),
  );
}
export const limits = {
  // Ceiling only. The trusted policy, operation and live lease can each
  // end the container sooner, including during a multi-minute build.
  wallMs: 60 * 60_000,
  outputBytes: 8 * 1024 * 1024,
  concurrent: 1,
  cpuMs: 1000,
  processes: 64,
  memoryBytes: 268435456,
  // The ordinary provider keeps its frozen 16 MiB probe contract. Managed
  // development jobs opt into the larger scratch budget explicitly.
  scratchBytes: 16 * 1024 * 1024,
};
// A Gradle JVM opens hundreds of dependency JARs at startup. Only a
// byte-verified development manifest can request the larger task budget.
const openFiles = (budget: Budget) => (budget.processes && budget.processes > limits.processes ? 4096 : 256);
export function fileSizeLimit(budget: Budget) {
  const scratch = budget.scratchBytes ?? limits.scratchBytes;
  return scratch >= 4 * 1024 * 1024 * 1024
    ? 4 * 1024 * 1024 * 1024
    : scratch >= 2 * 1024 * 1024 * 1024
      ? 2 * 1024 * 1024 * 1024
      : scratch >= 512 * 1024 * 1024
        ? 512 * 1024 * 1024
        : scratch >= 128 * 1024 * 1024
          ? 128 * 1024 * 1024
          : scratch >= 32 * 1024 * 1024
            ? 32 * 1024 * 1024
            : 16 * 1024 * 1024;
}

export function createArgs(
  image: string,
  name: string,
  label: string,
  root: string,
  program: Program,
  write: boolean,
  budget: Budget,
  interactive = false,
  supervision?: Controller,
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
    '--ulimit=nofile=' + openFiles(budget) + ':' + openFiles(budget),
    '--ulimit=core=0:0',
    '--pids-limit=' + (budget.processes ?? limits.processes),
    '--memory=' + (budget.memoryBytes ?? limits.memoryBytes),
    '--memory-swap=' + (budget.memoryBytes ?? limits.memoryBytes),
    '--cpu-period=100000',
    '--cpu-quota=' + (budget.cpuMs ?? limits.cpuMs) * 100,
    '--ulimit=fsize=' + fileSizeLimit(budget) + ':' + fileSizeLimit(budget),
    '--tmpfs=/tmp:rw,nosuid,nodev,noexec,mode=1777,size=' + (budget.scratchBytes ?? limits.scratchBytes),
    '--mount=type=bind,src=' + root + ',dst=/work,readonly,bind-recursive=disabled',
  ];
  if (interactive || supervision) args.push('--interactive');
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
  if (supervision) {
    if (interactive || program.executable !== 'node') throw Error('incompatible supervision');
    const [code, ...pins] = supervision.args;
    if (!code) throw Error('missing supervisor');
    args.push(image, '-e', code, '--', ...pins, ...program.args);
  } else args.push(image, program.executable === 'check' ? '--check' : '--', ...program.args);
  return args;
}
export function inspect(id: string, label: string) {
  if (!hex(id) || !hex(label)) throw Error('invalid engine reference');
  const record = JSON.parse(command(['container', 'inspect', '--format', '{{json .}}', id]));
  if (record.Id !== id || record.Config.Labels?.['omni.attempt'] !== label) throw Error('wrong owner');
  return record as {
    Name: string;
    Image: string;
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
      Ulimits: { Name: string; Hard: number; Soft: number }[];
      Memory: number;
      CpuPeriod: number;
      CpuQuota: number;
      MemorySwap: number;
      Tmpfs: Record<string, string>;
    };
  };
}

export function verifyBudget(c: ReturnType<typeof inspect>['HostConfig'], b: Budget) {
  const files = c.Ulimits?.filter((entry) => entry.Name === 'nofile');
  return (
    files?.length === 1 &&
    files[0]?.Hard === openFiles(b) &&
    files[0]?.Soft === openFiles(b) &&
    c.Memory === (b.memoryBytes ?? limits.memoryBytes) &&
    c.MemorySwap === c.Memory &&
    c.CpuPeriod === 100000 &&
    c.CpuQuota === (b.cpuMs ?? limits.cpuMs) * 100 &&
    c.PidsLimit === (b.processes ?? limits.processes) &&
    c.Ulimits?.filter((entry) => entry.Name === 'fsize').length === 1 &&
    c.Ulimits.find((entry) => entry.Name === 'fsize')?.Hard === fileSizeLimit(b) &&
    c.Ulimits.find((entry) => entry.Name === 'fsize')?.Soft === fileSizeLimit(b) &&
    c.Tmpfs['/tmp'] === 'rw,nosuid,nodev,noexec,mode=1777,size=' + (b.scratchBytes ?? limits.scratchBytes)
  );
}
function group(id: string) {
  return '/sys/fs/cgroup/system.slice/docker-' + id + '.scope';
}
function monitor(id: string, onMemoryLimit: () => void) {
  const observed: Partial<Pick<Budget, 'processes' | 'memoryBytes' | 'cpuMs' | 'scratchBytes'>> = {};
  const path = group(id);
  const read = (file: string) => readFileSync(path + '/' + file, 'utf8').trim();
  const measure = (key: keyof typeof observed, file: string, pattern: RegExp, scale = 1) => {
    try {
      const value = read(file).match(pattern)?.[1];
      if (!value) return;
      const count = Number(value);
      if (Number.isSafeInteger(count)) observed[key] = Math.max(observed[key] ?? 0, Math.ceil(count / scale));
    } catch {
      // A kernel may expose only some counters. Do not drop independent observations.
    }
  };
  let watcher: FSWatcher | undefined;
  function events() {
    try {
      if (/^oom_kill [1-9]/m.test(read('memory.events'))) onMemoryLimit();
    } catch {
      /* A removed group cannot be inspected. Never guess the cause from exit 137. */
    }
  }
  const sample = () => {
    if (!existsSync(path)) return;
    try {
      events();
      if (!watcher) {
        try {
          watcher = watch(path + '/memory.events', { persistent: false }, events);
          watcher.on('error', () => {
            watcher?.close();
            watcher = undefined;
          });
        } catch {
          /* Sampling remains available. */
        }
      }
      measure('cpuMs', 'cpu.stat', /^usage_usec (\d+)$/m, 1000);
      measure('memoryBytes', 'memory.peak', /^(\d+)$/);
      measure('processes', 'pids.peak', /^(\d+)$/);
      const pid = read('cgroup.procs')
        .split('\n')
        .find((line) => /^[1-9]\d*$/.test(line));
      if (pid) {
        const stat = statfsSync('/proc/' + pid + '/root/tmp');
        const used = (stat.blocks - stat.bfree) * stat.bsize;
        if (
          stat.type === 0x01021994 &&
          Number.isSafeInteger(used) &&
          used >= 0 &&
          read('cgroup.procs').split('\n').includes(pid)
        )
          observed.scratchBytes = Math.max(observed.scratchBytes ?? 0, used);
      }
    } catch {
      /* The group can disappear between samples. An unavailable measurement stays absent. */
    }
  };
  sample();
  const timer = setInterval(sample, 20);
  return () => {
    clearInterval(timer);
    sample();
    watcher?.close();
    return observed;
  };
}
export function remove(id: string, label: string) {
  const { State } = inspect(id, label);
  if (State.Running || State.Pid !== 0 || !['created', 'exited', 'dead'].includes(State.Status))
    throw Error('not stopped');
  if (existsSync(group(id))) throw Error('residual cgroup');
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
  sampled: ReturnType<ReturnType<typeof monitor>>;
  bytes: number;
  wallMs: number;
  digest: string;
}

export interface Channel {
  request(id: string): Promise<Result<{ status: number; body: string }>>;
  close(): void;
}
export function start(
  id: string,
  label: string,
  budget: Budget,
  until: number,
  signal: Signal,
  channel?: Channel,
  supervision?: Controller,
) {
  const t0 = performance.now();
  const timeout = Math.min(until - Date.now(), budget.wallMs);
  if (timeout <= 0 || signal.aborted) throw Error('expired');
  const child = spawn(
    cli,
    [endpoint, 'container', 'start', '--attach', ...(channel || supervision ? ['--interactive'] : []), id],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    },
  );
  let memoryLimited = false;
  const endMeasurement = monitor(id, () => {
    memoryLimited = true;
  });
  const hash = createHash('sha256');
  let bytes = 0,
    reason: Code | undefined,
    finished = false;
  // Cancelling the client alone does not prove that the container was stopped.
  const stop = (code: Code) => {
    if (finished || reason) return;
    reason = code;
    channel?.close();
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
    child.stdin.on('error', () => stop('UNAVAILABLE'));
    if (supervision) {
      try {
        supervision.start((line) => {
          if (!child.stdin.write(line)) stop('BLOCKED');
        });
      } catch {
        stop('TIMEOUT');
      }
    } else if (!channel) child.stdin.end();
    let first = '',
      consumed = false;
    function receive(chunk: Buffer) {
      if (!channel || consumed) return;
      first += chunk.subarray(0, 96).toString('latin1');
      const line = first.indexOf('\n');
      if (line === -1 && first.length < 96) return;
      consumed = true;
      const id =
        line >= 0 ? /^OMNI-HTTPS ([a-z0-9][a-z0-9._-]{0,63})$/.exec(first.slice(0, line))?.[1] : undefined;
      if (!id) {
        stop('DENIED');
        return;
      }
      void channel
        .request(id)
        .then((reply) => {
          if (reason || finished) return;
          if (!reply.ok) {
            stop(reply.error.code);
            return;
          }
          child.stdin.end(JSON.stringify({ status: reply.value.status, body: reply.value.body }) + '\n');
        })
        .catch(() => stop('UNAVAILABLE'));
    }
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('error', () => stop('UNAVAILABLE'));
      stream.on('data', (b: Buffer) => {
        bytes += b.length;
        if (bytes > budget.outputBytes) stop('LIMIT');
        else if (!reason) {
          hash.update(b);
          if (stream === child.stdout) receive(b);
        }
      });
    }
    let unlink = () => {};
    child.on('error', () => stop('UNAVAILABLE'));
    child.once('close', (code) => {
      clearTimeout(timer);
      finished = true;
      channel?.close();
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
        if (State.OOMKilled || memoryLimited) reason ??= 'LIMIT';
        if (State.Status !== 'exited' || State.Running || State.Pid !== 0 || State.ExitCode !== code)
          reason ??= 'UNAVAILABLE';
        else exitCode = State.ExitCode;
      } catch {
        reason ??= 'UNAVAILABLE';
      }
      resolve({
        sampled: endMeasurement(),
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

export function absent(id: string) {
  return (
    hex(id) &&
    !existsSync(group(id)) &&
    command(['container', 'ls', '--all', '--no-trunc', '--filter', 'id=' + id, '--format', '{{.ID}}']) === ''
  );
}

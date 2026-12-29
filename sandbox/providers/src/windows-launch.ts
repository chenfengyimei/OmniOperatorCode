import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fail, ok, type Code, type Result, type Signal } from '@omnioperator/protocols';
import type { Policy } from '@omnioperator/sb-contracts';
import { createHash } from 'node:crypto';
import { windowsHelperSource } from './windows-helper.js';
import { compilerDirectory, digest } from './windows-input.js';
import type { Controller } from './lease-v1.js';
import { developmentResources } from './input-limits.js';

// The only code in the argument loader is fixed. User text is neither a
// PowerShell argument nor executable source. The guest checks the bytes
// before reconstructing the original argv, including empty and UTF-8 values.
const loader = String.raw`
const raw = require('node:fs').readFileSync(require('node:path').join(__dirname,'args.json'));
if(require('node:crypto').createHash('sha256').update(raw).digest('hex') !== expected) process.exit(125);
const args = JSON.parse(raw.toString('utf8'));
if(args[0] !== 'start.mjs') process.exit(125);
// Windows may redirect profile variables when it creates a package token.
// Pin the tool profile to the disposable sibling provisioned for this task.
if(process.platform === 'win32') {
  const scratch = require('node:path').join(__dirname,'..','temp');
  for (const key of ['TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','HOME']) process.env[key] = scratch;
}
process.argv = [process.execPath, require('node:path').resolve(args[0]), ...args.slice(1)];
require('node:module').runMain();
`;
export const launcherIdentity = digest(windowsHelperSource + loader);

export function stageArguments(dir: string, args: string[], supervision?: Controller) {
  const task = join(dir, 'task');
  mkdirSync(task);
  const raw = JSON.stringify(args);
  const write = (name: string, value: string) =>
    writeFileSync(join(task, name), value, { flag: 'wx', mode: 0o600 });
  write('args.json', raw);
  write('entry.cjs', 'const expected=' + JSON.stringify(digest(raw)) + ';\n' + loader);
  if (supervision) {
    const [watchdog, ...pins] = supervision.args;
    if (!watchdog || pins.length !== 3) throw Error('lease');
    write('stdin', '');
    write(
      'watch.cjs',
      'process.argv = [process.execPath,...' +
        JSON.stringify(pins) +
        ',require("node:path").join(__dirname,"entry.cjs")];\n' +
        watchdog,
    );
  }
}

export type Launch = {
  root: string;
  nodePath: string;
  development: boolean;
  until: number;
  policy?: Policy;
  supervision?: Controller;
};
type Outcome = { code: number | null; reason?: Code; bytes: number; resultDigest: string; stopped: boolean };

// Build once per private project host, without a PowerShell startup profile,
// ambient compiler response files, or a machine-wide executable cache.
let helperBytes: Buffer | undefined;
function stageHelper(control: string, system: string, env: NodeJS.ProcessEnv, deadline: number) {
  const helper = join(control, 'run.exe');
  if (helperBytes) {
    writeFileSync(helper, helperBytes, { flag: 'wx' });
    return helper;
  }
  const framework = join(system, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  writeFileSync(join(control, 'run.cs'), windowsHelperSource, { flag: 'wx' });
  const built = spawnSync(
    join(framework, 'csc.exe'),
    [
      '/nologo',
      '/noconfig',
      '/target:exe',
      '/platform:x64',
      '/optimize+',
      '/reference:System.dll',
      '/reference:System.Core.dll',
      '/reference:System.Security.dll',
      '/out:run.exe',
      'run.cs',
    ],
    {
      cwd: control,
      env,
      windowsHide: true,
      timeout: Math.max(1, Math.min(10000, deadline - Date.now())),
      maxBuffer: 16384,
    },
  );
  if (built.status !== 0 || built.error) throw Error('UNAVAILABLE');
  helperBytes = readFileSync(helper);
  return helper;
}

export function launch(input: Launch, signal?: Signal) {
  const system = process.env['SystemRoot'];
  if (!system || !/^[a-z]:\\Windows$/i.test(system)) throw Error('UNAVAILABLE');
  const { policy, supervision } = input;
  const deadline = Math.min(input.until, Date.now() + (policy?.budget.wallMs ?? 15000));
  // TEMP can contain an NTFS 8.3 profile alias. Resolve it in the trusted
  // launcher. PowerShell's GetLongPathName otherwise tries to enumerate
  // ancestors outside the AppContainer grant during command discovery.
  const temp = realpathSync.native(tmpdir());
  const control = mkdtempSync(join(temp, 'omni-win-'));
  const clean = () => rmSync(control, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  try {
    const env = {
      SystemRoot: system,
      WINDIR: system,
      SystemDrive: system.slice(0, 2),
      ComSpec: join(system, 'System32', 'cmd.exe'),
      PROCESSOR_ARCHITECTURE: 'AMD64',
      ProgramData: join(system.slice(0, 3), 'ProgramData'),
      ProgramFiles: join(system.slice(0, 3), 'Program Files'),
      'ProgramFiles(x86)': join(system.slice(0, 3), 'Program Files (x86)'),
      TEMP: temp,
      TMP: temp,
      USERPROFILE: process.env['USERPROFILE'] ?? temp,
      LOCALAPPDATA: process.env['LOCALAPPDATA'],
      APPDATA: process.env['APPDATA'],
      PATH: join(system, 'System32'),
    };
    const helper = stageHelper(control, system, env, deadline);
    if (policy) stageArguments(control, policy.program.args, supervision);
    const compiler =
      policy &&
      input.development &&
      policy.program.args.length > 1 &&
      JSON.parse(policy.program.args.slice(1).join('')).kind === 'test'
        ? compilerDirectory(input.nodePath)
        : undefined;
    const args = [
      policy ? (supervision ? 'watch' : 'run') : 'probe',
      input.nodePath,
      input.root,
      control,
      String(deadline),
      String(process.pid),
      String(policy?.budget.memoryBytes ?? developmentResources.memoryBytes),
      String(policy?.budget.processes ?? 64),
      policy?.workspace.writable.includes('out') ? 'write' : 'read',
      compiler ?? 'none',
      policy?.program.environment.join(',') || 'none',
    ];
    const child = spawn(helper, args, {
      cwd: control,
      env,
      detached: true,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let reason: Code | undefined, force: NodeJS.Timeout | undefined;
    const stop = (cause: Code = 'CANCELLED') => {
      if (reason) return;
      reason = cause;
      if (child.exitCode !== null || child.signalCode !== null) return;
      // Keep the helper alive for Job accounting and ACL removal. A crash or a
      // forced stop cannot supply the independent completion marker.
      try {
        writeFileSync(join(control, 'cancel'), '1', { flag: 'wx' });
      } catch {
        child.kill();
      }
      force = setTimeout(() => child.kill(), 5500);
    };
    const result = new Promise<Outcome>((resolve) => {
      let bytes = 0;
      const output = createHash('sha256');
      const timer = setTimeout(() => stop('TIMEOUT'), Math.max(1, deadline - Date.now()));
      const off = signal?.onCancel(() => stop());
      child.once('error', () => stop('UNAVAILABLE'));
      child.stdin.on('error', () => {
        if (supervision) stop('UNAVAILABLE');
      });
      for (const stream of [child.stdout, child.stderr]) {
        stream.on('error', () => stop('UNAVAILABLE'));
        stream.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > (policy?.budget.outputBytes ?? 4096)) stop('LIMIT');
          else output.update(chunk);
        });
      }
      child.once('close', (code) => {
        clearTimeout(timer);
        clearTimeout(force);
        off?.();
        let stopped = false;
        try {
          stopped = readFileSync(join(control, 'stopped'), 'utf8') === 'empty';
        } catch {
          /* An exit code alone is insufficient. */
        }
        try {
          clean();
        } catch {
          stopped = false;
        }
        resolve({ code, bytes, stopped, resultDigest: output.digest('hex'), ...(reason && { reason }) });
      });
      if (supervision) {
        try {
          supervision.start((line) => {
            if (!child.stdin.writable || !child.stdin.write(line)) stop('BLOCKED');
          });
        } catch {
          stop('TIMEOUT');
        }
      } else child.stdin.end();
      if (signal?.aborted) stop();
    });
    return { result, stop };
  } catch (error) {
    clean();
    throw error;
  }
}
export async function probe(input: { root: string; nodePath: string }): Promise<Result<void>> {
  try {
    const result = await launch({
      root: input.root,
      nodePath: input.nodePath,
      development: false,
      until: Date.now() + 15000,
    }).result;
    if (!result.stopped || result.code !== 0 || result.reason) return fail(result.reason ?? 'UNAVAILABLE');
    return ok(undefined);
  } catch {
    return fail('UNAVAILABLE');
  }
}

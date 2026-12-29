// Private Windows-only helper. The script is fixed. No path is interpolated
// into the program or arguments. No file contents are read or returned.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { parentPort } from 'node:worker_threads';

const program = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
while ($null -ne ($request=[Console]::ReadLine())) {
  $status=4
  try {
    $target=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($request.Substring(1)))
    if ($request[0] -eq 'F') {
      $handle=[IO.File]::Open($target,'Open','Read','ReadWrite, Delete')
      $handle.Dispose()
      $status=1
    } elseif ($request[0] -eq 'D') {
      $entries=[IO.Directory]::EnumerateFileSystemEntries($target).GetEnumerator()
      try { [void]$entries.MoveNext() } finally { $entries.Dispose() }
      $status=1
    }
  } catch [UnauthorizedAccessException] { $status=2 }
    catch [IO.IOException] { $status=3 }
    catch { $status=4 }
  [Console]::WriteLine($status)
}
`;
const system = process.env['SystemRoot'],
  channel = parentPort;
if (process.platform !== 'win32' || !channel || !system || !/^[a-z]:\\Windows$/i.test(system))
  throw Error('DENIED');
const proc = spawn(
  join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    Buffer.from(program, 'utf16le').toString('base64'),
  ],
  {
    windowsHide: true,
    // The Worker has its own explicit, credential-free environment.
    env: process.env,
    cwd: system,
    stdio: ['pipe', 'pipe', 'ignore'],
  },
);
let waiting: Int32Array | undefined;
let timer: NodeJS.Timeout | undefined;
let closed = false;

function reply(code: number) {
  clearTimeout(timer);
  if (!waiting) return;
  Atomics.store(waiting, 0, code);
  Atomics.notify(waiting, 0);
  waiting = undefined;
}
function stop() {
  if (closed) return;
  closed = true;
  reply(4);
  proc.stdin.destroy();
  if (proc.exitCode === null) proc.kill();
  channel?.close();
}
proc.once('error', stop);
proc.once('exit', stop);
proc.stdin.once('error', stop);
proc.stdout.once('error', stop);
const lines = createInterface({ input: proc.stdout });
lines.on('line', (line) => {
  if (!waiting || !/^[123]$/.test(line)) return stop();
  reply(Number(line));
});
channel.on(
  'message',
  (msg: { kind: 'file' | 'directory'; path: string; result: Int32Array; timeout: number } | null) => {
    if (!msg || waiting || closed) return stop();
    waiting = msg.result;
    timer = setTimeout(stop, msg.timeout - 1000);
    proc.stdin.write(
      (msg.kind === 'file' ? 'F' : 'D') + Buffer.from(msg.path, 'utf16le').toString('base64') + '\n',
    );
  },
);
channel.on('close', stop);

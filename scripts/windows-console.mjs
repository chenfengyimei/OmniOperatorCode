import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

export function checkConsole({ daemonPid, webPid, desktopPid, execPath }) {
  for (const id of [daemonPid, webPid ?? desktopPid]) assert(Number.isSafeInteger(id) && id > 0);
  // Check the actual console attachment, even on a headless runner.
  // Only examine the processes owned by this disposable launch.
  const program = String.raw`
$ErrorActionPreference='Stop'
Add-Type -Name ConsoleCheck -Namespace Test -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)]
public static extern bool AttachConsole(uint process);
[System.Runtime.InteropServices.DllImport("kernel32.dll")]
public static extern bool FreeConsole();
public static int Check(uint pid) {
  if (!AttachConsole(pid)) return System.Runtime.InteropServices.Marshal.GetLastWin32Error();
  FreeConsole();
  return 0;
}
'@
$webPid = ${webPid ?? 0}
if (!$webPid) {
  $sidecars = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = ${desktopPid ?? 0} AND Name = 'node.exe'")
  if ($sidecars.Count -ne 1) {throw 'Expected one desktop gateway'}
  $webPid = $sidecars[0].ProcessId
}
$hosts = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = ${daemonPid} AND Name = 'node.exe'")
if ($hosts.Count -lt 1) {throw 'Missing project process'}
[void][Test.ConsoleCheck]::FreeConsole()
$targets = @(
  @{Name='daemon';Pid=${daemonPid}},
  @{Name='web';Pid=$webPid}
)
foreach($targetPid in @($hosts.ProcessId)) {$targets += @{Name='project';Pid=$targetPid}}
foreach($target in $targets) {
  $proc = Get-Process -Id $target.Pid -ErrorAction Stop
  if ($proc.Path -ne $env:OMNI_EXPECTED_NODE) {throw "Unexpected runtime for $($target.Name)"}
  $code = [Test.ConsoleCheck]::Check($target.Pid)
  if ($code -ne 6) {throw "Expected no console for $($target.Name) pid $($target.Pid), got $code"}
}
`;
  execFileSync(
    join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(program, 'utf16le').toString('base64')],
    {
      env: { ...process.env, OMNI_EXPECTED_NODE: execPath },
      windowsHide: true,
      timeout: 30000,
    },
  );
  console.log('desktop gateway, daemon and project hosts have no console');
}

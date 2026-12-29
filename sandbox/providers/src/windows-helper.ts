/**
 * Fixed Windows launcher used by the native provider.
 *
 * The host writes this script to a private temporary directory and invokes
 * the inbox Windows PowerShell with a hidden window. The script compiles the
 * fixed helper in memory. The helper launches the pinned Node runtime inside
 * an AppContainer and a kill-on-close Job Object. It grants the AppContainer
 * access only to the disposable job directory, then removes that grant before
 * returning. No project supplied text is compiled or interpolated into this
 * source.
 */
export const windowsHelperScript = String.raw`
$ErrorActionPreference = 'Stop'
$source = @'
using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;

public static class OmniWindowsIsolation {
  const uint CREATE_SUSPENDED = 0x00000004;
  const uint CREATE_NO_WINDOW = 0x08000000;
  const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
  const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
  const int PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x00020009;
  const uint JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008;
  const uint JOB_OBJECT_LIMIT_PROCESS_MEMORY = 0x00000100;
  const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
  const int JobObjectExtendedLimitInformation = 9;
  const int TokenIsAppContainer = 29;
  const uint INFINITE = 0xffffffff;

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct STARTUPINFO {
    public uint cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public uint dwX; public uint dwY; public uint dwXSize; public uint dwYSize;
    public uint dwXCountChars; public uint dwYCountChars; public uint dwFillAttribute;
    public uint dwFlags; public short wShowWindow; public short cbReserved2;
    public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError;
  }
  [StructLayout(LayoutKind.Sequential)] struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }
  [StructLayout(LayoutKind.Sequential)] struct SECURITY_CAPABILITIES {
    public IntPtr AppContainerSid; public IntPtr Capabilities; public uint CapabilityCount; public uint Reserved;
  }
  [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS {
    public ulong ReadOperationCount; public ulong WriteOperationCount; public ulong OtherOperationCount;
    public ulong ReadTransferCount; public ulong WriteTransferCount; public ulong OtherTransferCount;
  }
  [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation; public IO_COUNTERS IoInfo;
    public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit; public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed;
  }

  [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
  [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int CreateAppContainerProfile(string name, string displayName, string description, IntPtr capabilities, uint capabilityCount, out IntPtr sid);
  [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int DeleteAppContainerProfile(string name);
  [DllImport("advapi32.dll", SetLastError = true)] static extern IntPtr FreeSid(IntPtr sid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr attrs, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int info, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION data, uint length);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int klass, out int value, int size, out int returned);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returnSize);
  [DllImport("kernel32.dll", SetLastError = true)] static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcess(string application, StringBuilder command, IntPtr processAttrs, IntPtr threadAttrs, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess; public IntPtr hThread; public uint processId; public uint threadId; }

  static string Quote(string value) {
    if (value.Length == 0) return "\"\"";
    var b = new StringBuilder("\""); int slashes = 0;
    foreach (var c in value) {
      if (c == '\\') { slashes++; continue; }
      if (c == '"') { b.Append('\\', slashes * 2 + 1); b.Append('"'); slashes = 0; continue; }
      b.Append('\\', slashes); slashes = 0; b.Append(c);
    }
    b.Append('\\', slashes * 2); b.Append('"'); return b.ToString();
  }
  static string Decode(string value) { return Encoding.UTF8.GetString(Convert.FromBase64String(value)); }
  static void Grant(string path, SecurityIdentifier sid, FileSystemRights rights, bool remove) {
    var info = Directory.GetAccessControl(path);
    var rule = new FileSystemAccessRule(sid, rights, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow);
    if (remove) info.RemoveAccessRuleSpecific(rule); else info.AddAccessRule(rule);
    Directory.SetAccessControl(path, info);
  }
  static void Close(IntPtr handle) { if (handle != IntPtr.Zero) CloseHandle(handle); }

  public static int Run(string[] args) {
    if (args.Length < 3 || (args[0] != "run" && args[0] != "probe")) return 87;
    var node = args[1]; var cwd = args[2];
    if (!Path.IsPathRooted(node) || !Path.IsPathRooted(cwd) || !File.Exists(node) || !Directory.Exists(cwd)) return 2;
    var outDir = Path.Combine(cwd, "out"); if (!Directory.Exists(outDir)) return 3;
    var name = "OmniOperatorCode-" + Guid.NewGuid().ToString("N");
    IntPtr sidPtr = IntPtr.Zero, attrs = IntPtr.Zero, value = IntPtr.Zero, job = IntPtr.Zero, environment = IntPtr.Zero;
    PROCESS_INFORMATION pi = new PROCESS_INFORMATION(); SecurityIdentifier sid = null;
    bool profileCreated = false;
    bool processExited = false;
    string tempPath = null;
    try {
      var profileResult = CreateAppContainerProfile(name, "OmniOperatorCode", "Disposable OmniOperatorCode task", IntPtr.Zero, 0, out sidPtr);
      if (profileResult == 0) profileCreated = true;
      else if (profileResult == 183) {
        if (DeriveAppContainerSidFromAppContainerName(name, out sidPtr) != 0) return 4;
      } else return 4;
      sid = new SecurityIdentifier(sidPtr);
      var nodeDir = Path.GetDirectoryName(node); if (nodeDir == null) return 3;
      tempPath = Path.Combine(Path.GetTempPath(), "omni-job-" + Guid.NewGuid().ToString("N"));
      Directory.CreateDirectory(tempPath);
      Grant(nodeDir, sid, FileSystemRights.ReadAndExecute | FileSystemRights.ListDirectory, false);
      Grant(cwd, sid, FileSystemRights.ReadAndExecute | FileSystemRights.ListDirectory, false);
      Grant(outDir, sid, FileSystemRights.Modify, false);
      Grant(tempPath, sid, FileSystemRights.Modify, false);
      job = CreateJobObject(IntPtr.Zero, null); if (job == IntPtr.Zero) return 5;
      var limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
      limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_PROCESS_MEMORY;
      limits.BasicLimitInformation.ActiveProcessLimit = 64;
      limits.ProcessMemoryLimit = (UIntPtr)(args[0] == "run" && args.Length > 4 ? ulong.Parse(args[3]) : 536870912UL);
      if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref limits, (uint)Marshal.SizeOf(limits))) return 6;
      var caps = new SECURITY_CAPABILITIES { AppContainerSid = sidPtr, Capabilities = IntPtr.Zero, CapabilityCount = 0, Reserved = 0 };
      IntPtr size = IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
      attrs = Marshal.AllocHGlobal(size.ToInt32()); if (!InitializeProcThreadAttributeList(attrs, 1, 0, ref size)) return 7;
      value = Marshal.AllocHGlobal(Marshal.SizeOf(caps)); Marshal.StructureToPtr(caps, value, false);
      if (!UpdateProcThreadAttribute(attrs, 0, (IntPtr)PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, value, (IntPtr)Marshal.SizeOf(caps), IntPtr.Zero, IntPtr.Zero)) return 8;
      var systemRoot = Environment.GetEnvironmentVariable("SystemRoot") ?? "C:\\Windows";
      var systemDrive = Path.GetPathRoot(systemRoot) ?? "C:\\";
      var path = nodeDir + ";" + Path.Combine(systemRoot, "System32");
      var envText = string.Join("\0", new[] {
        "CI=1", "LANG=C", "TZ=UTC", "SystemRoot=" + systemRoot, "SystemDrive=" + systemDrive,
        "WINDIR=" + systemRoot, "PATH=" + path, "TEMP=" + tempPath, "TMP=" + tempPath,
        "USERPROFILE=" + tempPath, "HOME=" + tempPath,
      }) + "\0\0";
      environment = Marshal.StringToHGlobalUni(envText);
      var si = new STARTUPINFOEX(); si.StartupInfo.cb = (uint)Marshal.SizeOf(si); si.lpAttributeList = attrs;
      si.StartupInfo.dwFlags = 0x00000100; si.StartupInfo.hStdInput = GetStdHandle(-10); si.StartupInfo.hStdOutput = GetStdHandle(-11); si.StartupInfo.hStdError = GetStdHandle(-12);
      var command = new StringBuilder(Quote(node));
      if (args[0] == "run") {
        if (args.Length < 5) return 87;
        foreach (var encoded in args[4].Split(',')) command.Append(' ').Append(Quote(Decode(encoded)));
      } else command.Append(" --version");
      if (!CreateProcess(node, command, IntPtr.Zero, IntPtr.Zero, true, CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT, environment, cwd, ref si, out pi)) return 9;
      IntPtr token = IntPtr.Zero; int app = 0, returned = 0;
      if (!OpenProcessToken(pi.hProcess, 0x0008, out token) || !GetTokenInformation(token, TokenIsAppContainer, out app, sizeof(int), out returned) || app != 1) return 10;
      Close(token);
      if (!AssignProcessToJobObject(job, pi.hProcess)) return 11;
      if (ResumeThread(pi.hThread) == 0xffffffff) return 12;
      WaitForSingleObject(pi.hProcess, INFINITE);
      uint exit;
      if (!GetExitCodeProcess(pi.hProcess, out exit)) return 13;
      processExited = true;
      return (int)Math.Min(exit, 255);
    } finally {
      if (pi.hProcess != IntPtr.Zero && !processExited) { try { TerminateProcess(pi.hProcess, 1); } catch {} }
      Close(pi.hThread); Close(pi.hProcess);
      if (attrs != IntPtr.Zero) { DeleteProcThreadAttributeList(attrs); Marshal.FreeHGlobal(attrs); }
      if (value != IntPtr.Zero) Marshal.FreeHGlobal(value);
      if (environment != IntPtr.Zero) Marshal.FreeHGlobal(environment);
      Close(job);
      if (sid != null) { try { Grant(outDir, sid, FileSystemRights.Modify, true); } catch {} try { Grant(cwd, sid, FileSystemRights.ReadAndExecute | FileSystemRights.ListDirectory, true); } catch {} try { Grant(Path.GetDirectoryName(node), sid, FileSystemRights.ReadAndExecute | FileSystemRights.ListDirectory, true); } catch {} }
      if (tempPath != null) { try { Grant(tempPath, sid, FileSystemRights.Modify, true); } catch {} try { Directory.Delete(tempPath, true); } catch {} }
      if (sidPtr != IntPtr.Zero) FreeSid(sidPtr);
      if (profileCreated) { try { DeleteAppContainerProfile(name); } catch {} }
    }
  }
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int nStdHandle);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
}
'@
Add-Type -TypeDefinition $source -Language CSharp -ReferencedAssemblies 'System.dll','System.Core.dll','System.Security.dll'
$args64 = @($args)
exit [OmniWindowsIsolation]::Run($args64)
`;

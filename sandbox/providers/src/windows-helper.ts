// Only this fixed program is compiled by the inbox .NET Framework compiler.
// The workspace, command text and launch arguments never enter its source.
export const windowsHelperSource = String.raw`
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
  const uint JOB_OBJECT_LIMIT_JOB_MEMORY = 0x00000200;
  const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
  const int JobObjectExtendedLimitInformation = 9;
  const int TokenIsAppContainer = 29;
  const uint WAIT_TIMEOUT = 258;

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

  [StructLayout(LayoutKind.Sequential)] struct ACCOUNTING {
    public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
    public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
  }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint exit);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int info, out ACCOUNTING result, uint size, IntPtr length);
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
  static bool Drain(IntPtr job) {
    if (!TerminateJobObject(job, 125)) return false;
    for (var i = 0; i < 200; ++i) {
      ACCOUNTING info;
      if (!QueryInformationJobObject(job, 1, out info, (uint)Marshal.SizeOf(typeof(ACCOUNTING)), IntPtr.Zero)) return false;
      if (info.ActiveProcesses == 0) return true;
      System.Threading.Thread.Sleep(10);
    }
    return false;
  }
  static long Now() { return DateTime.UtcNow.Ticks / 10000L - 62135596800000L; }
  static IntPtr Standard(int id) {
    var handle = GetStdHandle(id);
    if (!SetHandleInformation(handle, 1, 1)) throw new IOException("Standard handle");
    return handle;
  }
  static void Grant(string path, SecurityIdentifier sid, FileSystemRights rights, bool remove) {
    // Several project hosts share a private Node and compiler installation.
    // A stale ACL write can erase a sibling grant or restore a revoked one.
    // Serialize just the descriptor update, never the actual jobs.
    using (var user = WindowsIdentity.GetCurrent())
    using (var gate = new System.Threading.Mutex(false, @"Global\OmniOperatorCode.Acl.v1." + user.User.Value)) {
      try {
        if (!gate.WaitOne(3000)) throw new TimeoutException("ACL lock");
      } catch (System.Threading.AbandonedMutexException) {
        // The abandoned mutex is now owned by us. Read the descriptor afresh.
      }
      try {
        var info = Directory.GetAccessControl(path);
        var rule = new FileSystemAccessRule(sid, rights, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow);
        if (remove) info.RemoveAccessRuleSpecific(rule); else info.AddAccessRule(rule);
        Directory.SetAccessControl(path, info);
        var actual = Directory.GetAccessControl(path, AccessControlSections.Access);
        bool present = false;
        foreach (FileSystemAccessRule entry in actual.GetAccessRules(true, false, typeof(SecurityIdentifier))) {
          if (entry.IdentityReference.Equals(sid) && entry.AccessControlType == AccessControlType.Allow)
            present = true;
        }
        if (present == remove) throw new IOException("Unconfirmed ACL change");
      } finally { gate.ReleaseMutex(); }
    }
  }
  static void Close(IntPtr handle) { if (handle != IntPtr.Zero) CloseHandle(handle); }

  [DllImport("kernel32.dll")] static extern uint SetErrorMode(uint mode);
  public static int Main(string[] args) {
    try { return Run(args); }
    catch (Exception error) {
      Console.Error.WriteLine("OMNI_HELPER_" + error.GetType().Name + "_" + error.HResult);
      return 15;
    }
  }
  static int Run(string[] args) {
    if (args.Length != 11 || (args[0] != "run" && args[0] != "watch" && args[0] != "probe")) return 87;
    var node = args[1]; var cwd = args[2]; var control = args[3];
    SetErrorMode(0x0001 | 0x0002 | 0x8000);
    Action<string> stage = label => {
      try { File.AppendAllText(Path.Combine(control, "stages"), label + " "); } catch (IOException) {}
    };
    var deadline = long.Parse(args[4]); var remaining = deadline - Now();
    var clock = System.Diagnostics.Stopwatch.StartNew();
    var write = args[8] == "write"; var compiled = args[9] != "none";
    var task = Path.Combine(control, "task");
    var cancel = Path.Combine(control, "cancel");
    if (!Path.IsPathRooted(node) || !Path.IsPathRooted(cwd) || !File.Exists(node) || !Directory.Exists(cwd)) return 2;
    var outDir = Path.Combine(cwd, "out"); if (!Directory.Exists(outDir)) return 3;
    var name = "OmniOperatorCode-" + Guid.NewGuid().ToString("N");
    IntPtr sidPtr = IntPtr.Zero, attrs = IntPtr.Zero, value = IntPtr.Zero, job = IntPtr.Zero, environment = IntPtr.Zero;
    PROCESS_INFORMATION pi = new PROCESS_INFORMATION(); SecurityIdentifier sid = null;
    bool profileCreated = false;
    bool processExited = false, assigned = false, initialized = false;
    var grants = new System.Collections.Generic.List<Tuple<string,FileSystemRights>>();
    IntPtr owner = OpenProcess(0x00100000, false, uint.Parse(args[5]));
    if (owner == IntPtr.Zero) return 14;
    try {
      stage("profile");
      var profileResult = CreateAppContainerProfile(name, "OmniOperatorCode", "Disposable OmniOperatorCode task", IntPtr.Zero, 0, out sidPtr);
      if (profileResult != 0) { Console.Error.WriteLine("OMNI_PROFILE_" + profileResult); return 4; }
      profileCreated = true;
      sid = new SecurityIdentifier(sidPtr);
      var nodeDir = Path.GetDirectoryName(node); if (nodeDir == null) return 3;
      var tempPath = Path.Combine(control, "temp");
      Directory.CreateDirectory(tempPath);
      var read = FileSystemRights.ReadAndExecute;
      Action<string,FileSystemRights> allow = (path, rights) => {
        grants.Add(Tuple.Create(path, rights));
        Grant(path, sid, rights, false);
      };
      stage("acl");
      allow(nodeDir, read);
      allow(cwd, read);
      if (write) allow(outDir, FileSystemRights.Modify);
      if (args[0] != "probe") allow(task, read);
      if (compiled) allow(args[9], read);
      allow(tempPath, FileSystemRights.Modify);
      stage("job");
      job = CreateJobObject(IntPtr.Zero, null); if (job == IntPtr.Zero) return 5;
      var limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
      limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_JOB_MEMORY;
      limits.BasicLimitInformation.ActiveProcessLimit = uint.Parse(args[7]);
      limits.JobMemoryLimit = (UIntPtr)ulong.Parse(args[6]);
      if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref limits, (uint)Marshal.SizeOf(limits))) return 6;
      var caps = new SECURITY_CAPABILITIES { AppContainerSid = sidPtr, Capabilities = IntPtr.Zero, CapabilityCount = 0, Reserved = 0 };
      IntPtr size = IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
      attrs = Marshal.AllocHGlobal(size.ToInt32()); if (!InitializeProcThreadAttributeList(attrs, 1, 0, ref size)) return 7;
      initialized = true;
      value = Marshal.AllocHGlobal(Marshal.SizeOf(caps)); Marshal.StructureToPtr(caps, value, false);
      if (!UpdateProcThreadAttribute(attrs, 0, (IntPtr)PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, value, (IntPtr)Marshal.SizeOf(caps), IntPtr.Zero, IntPtr.Zero)) return 8;
      var systemRoot = Environment.GetEnvironmentVariable("SystemRoot") ?? "C:\\Windows";
      // Build an explicit Windows environment. App data and profile paths
      // must stay in the per-job scratch directory, including for child tools.
      var env = new System.Collections.Generic.List<string> {
        "SystemRoot=" + systemRoot, "SystemDrive=" + systemRoot.Substring(0,2), "WINDIR=" + systemRoot,
        "ComSpec=" + Path.Combine(systemRoot, "System32", "cmd.exe"), "PROCESSOR_ARCHITECTURE=AMD64",
        "APPDATA=" + tempPath, "LOCALAPPDATA=" + tempPath,
        // Node normally stats every ancestor of the entry point. The token
        // has access only to the checked, link-free job and runtime trees.
        "NODE_OPTIONS=--preserve-symlinks-main --preserve-symlinks",
        "PATH=" + (nodeDir.Contains(";") ? "" : nodeDir + ";") + Path.Combine(systemRoot, "System32"),
        "TEMP=" + tempPath, "TMP=" + tempPath, "USERPROFILE=" + tempPath, "HOME=" + tempPath
      };
      foreach (var key in args[10].Split(',')) {
        if (key == "CI") env.Add("CI=1");
        if (key == "LANG") env.Add("LANG=C");
        if (key == "TZ") env.Add("TZ=UTC");
      }
      env.Sort(StringComparer.OrdinalIgnoreCase);
      environment = Marshal.StringToHGlobalUni(string.Join("\0", env.ToArray()) + "\0\0");
      var si = new STARTUPINFOEX(); si.StartupInfo.cb = (uint)Marshal.SizeOf(si); si.lpAttributeList = attrs;
      si.StartupInfo.dwFlags = 0x00000100;
      stage("stdio");
      si.StartupInfo.hStdInput = Standard(-10); si.StartupInfo.hStdOutput = Standard(-11); si.StartupInfo.hStdError = Standard(-12);
      var command = new StringBuilder(Quote(node));
      if (args[0] == "probe") command.Append(" --version");
      else command.Append(" -- ").Append(Quote(Path.Combine(task, args[0] == "watch" ? "watch.cjs" : "entry.cjs")));
      Func<bool> expired = () => clock.ElapsedMilliseconds >= remaining || Now() >= deadline ||
        WaitForSingleObject(owner, 0) != WAIT_TIMEOUT || File.Exists(cancel);
      if (expired()) return 124;
      stage("create");
      if (!CreateProcess(node, command, IntPtr.Zero, IntPtr.Zero, true, CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT, environment, cwd, ref si, out pi)) {
        var lastError = Marshal.GetLastWin32Error();
        Console.Error.WriteLine("OMNI_PROCESS_" + lastError); return 9;
      }
      IntPtr token = IntPtr.Zero; int app = 0, returned = 0;
      stage("token");
      if (!OpenProcessToken(pi.hProcess, 0x0008, out token)) return 10;
      try {
        if (!GetTokenInformation(token, TokenIsAppContainer, out app, sizeof(int), out returned) || app != 1) return 10;
      } finally { Close(token); }
      stage("assign");
      if (!AssignProcessToJobObject(job, pi.hProcess)) return 11;
      assigned = true;
      if (expired()) return 124;
      stage("resume");
      if (ResumeThread(pi.hThread) == 0xffffffff) return 12;
      for (;;) {
        var state = WaitForSingleObject(pi.hProcess, 40);
        if (state == 0) break;
        if (state != WAIT_TIMEOUT || expired()) return 124;
      }
      uint exit;
      if (!GetExitCodeProcess(pi.hProcess, out exit)) return 13;
      stage("exit-" + exit);
      processExited = true;
      return (int)Math.Min(exit, 255);
    } finally {
      bool clean = true;
      stage("drain");
      if (assigned) clean = Drain(job);
      else if (pi.hProcess != IntPtr.Zero && !processExited) {
        clean = TerminateProcess(pi.hProcess, 1) && WaitForSingleObject(pi.hProcess, 2000) == 0;
      }
      Close(pi.hThread); Close(pi.hProcess); Close(job); Close(owner);
      if (initialized) DeleteProcThreadAttributeList(attrs);
      if (attrs != IntPtr.Zero) Marshal.FreeHGlobal(attrs);
      if (value != IntPtr.Zero) Marshal.FreeHGlobal(value);
      if (environment != IntPtr.Zero) Marshal.FreeHGlobal(environment);
      stage("revoke");
      grants.Reverse();
      foreach (var grant in grants) {
        try { Grant(grant.Item1, sid, grant.Item2, true); } catch { clean = false; }
      }
      if (sidPtr != IntPtr.Zero) FreeSid(sidPtr);
      stage("unload");
      if (profileCreated && DeleteAppContainerProfile(name) != 0) clean = false;
      stage(clean ? "clean" : "unproved");
      if (clean) File.WriteAllText(Path.Combine(control, "stopped"), "empty");
    }
  }
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int nStdHandle);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
}
`;

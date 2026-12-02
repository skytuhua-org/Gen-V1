// Gen-V1 M03 native Windows AppContainer launcher candidate (windows-appcontainer-v1).
// Compiled with the in-box .NET Framework csc.exe; no Visual Studio is required.
// The launcher creates one fresh AppContainer profile with zero capabilities
// (so no internetClient/privateNetwork capability exists), grants only the
// declared roots to that AppContainer SID, launches the workload with
// PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES (optionally LPAC), and keeps the
// whole tree in a kill-on-close Job Object. The job is lifetime control only;
// file/registry/network confinement comes from the AppContainer token.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

static class Native {
  [DllImport("userenv.dll", CharSet=CharSet.Unicode)] public static extern int CreateAppContainerProfile(string name, string display, string desc, IntPtr caps, uint count, out IntPtr sid);
  [DllImport("userenv.dll", CharSet=CharSet.Unicode)] public static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
  [DllImport("userenv.dll", CharSet=CharSet.Unicode)] public static extern int DeleteAppContainerProfile(string name);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool ConvertSidToStringSid(IntPtr sid, out IntPtr str);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool SetFileSecurityW(string path, uint info, byte[] descriptor);
  [DllImport("kernel32.dll")] public static extern IntPtr LocalFree(IntPtr p);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attr, IntPtr value, IntPtr size, IntPtr prev, IntPtr retSize);
  [DllImport("kernel32.dll")] public static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern IntPtr CreateJobObjectW(IntPtr sa, string name);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool SetInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int size);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool SetInformationJobObject(IntPtr job, int cls, ref uint info, int size);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool QueryInformationJobObject(IntPtr job, int cls, out JOBOBJECT_BASIC_ACCOUNTING_INFORMATION info, int size, IntPtr ret);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool TerminateProcess(IntPtr p, uint code);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetExitCodeProcess(IntPtr p, out uint code);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
}
[StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct STARTUPINFO { public int cb; public string reserved, desktop, title; public int x, y, xSize, ySize, xChars, yChars, fill, flags; public short show, cbReserved2; public IntPtr reserved2, stdIn, stdOut, stdErr; }
[StructLayout(LayoutKind.Sequential)] struct STARTUPINFOEX { public STARTUPINFO info; public IntPtr attributes; }
[StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr process, thread; public int pid, tid; }
[StructLayout(LayoutKind.Sequential)] struct SECURITY_CAPABILITIES { public IntPtr sid; public IntPtr capabilities; public uint count; public uint reserved; }
[StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_BASIC_LIMIT_INFORMATION { public long processTime, jobTime; public uint flags; public UIntPtr minWs, maxWs; public uint activeLimit; public UIntPtr affinity; public uint priority, scheduling; }
[StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS { public ulong a, b, c, d, e, f; }
[StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION { public JOBOBJECT_BASIC_LIMIT_INFORMATION basic; public IO_COUNTERS io; public UIntPtr processMemory, jobMemory, peakProcess, peakJob; }
[StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_BASIC_ACCOUNTING_INFORMATION { public long user, kernel, thisUser, thisKernel; public uint pages, total, active, terminated; }

sealed class LauncherError : Exception { public readonly int Code; public LauncherError(int code, string message) : base(message) { Code = code; } }

static class Program {
  const uint DACL_SECURITY_INFORMATION = 4;
  const int HRESULT_ALREADY_EXISTS = unchecked((int)0x800700B7);
  static readonly Regex ProfileName = new Regex("^gen-m03-[a-z0-9]{8,48}$");

  static LauncherError Fail(string step) { return new LauncherError(125, step + " failed: " + new Win32Exception(Marshal.GetLastWin32Error()).Message); }

  static string Quote(string value) {
    const char Slash = (char)92;
    if (value.Length > 0 && value.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return value;
    var sb = new StringBuilder("\""); int slashes = 0;
    foreach (char c in value) {
      if (c == Slash) { slashes++; continue; }
      if (c == '"') { sb.Append(Slash, slashes * 2 + 1); sb.Append('"'); } else { sb.Append(Slash, slashes); sb.Append(c); }
      slashes = 0;
    }
    sb.Append(Slash, slashes * 2); sb.Append('"'); return sb.ToString();
  }

  static SecurityIdentifier ContainerSid(string name, bool create, out IntPtr raw) {
    raw = IntPtr.Zero;
    int hr = create ? Native.CreateAppContainerProfile(name, name, "Gen-V1 M03 confined launch", IntPtr.Zero, 0, out raw) : Native.DeriveAppContainerSidFromAppContainerName(name, out raw);
    if (create && hr == HRESULT_ALREADY_EXISTS) throw new LauncherError(3, "AppContainer profile already exists; launches require a fresh profile.");
    if (hr != 0) throw new LauncherError(125, "AppContainer profile operation failed: 0x" + hr.ToString("x8"));
    IntPtr text; if (!Native.ConvertSidToStringSid(raw, out text)) throw Fail("ConvertSidToStringSid");
    try { return new SecurityIdentifier(Marshal.PtrToStringUni(text)); } finally { Native.LocalFree(text); }
  }

  static string Absolute(string path) {
    string full = Path.GetFullPath(path);
    if (!Directory.Exists(full)) throw new LauncherError(2, "Declared root is not a directory: " + full);
    if ((File.GetAttributes(full) & FileAttributes.ReparsePoint) != 0) throw new LauncherError(2, "Declared root is a reparse point: " + full);
    return full.TrimEnd(Path.DirectorySeparatorChar);
  }

  // Root grants are inheritable and propagate to existing children (the caller
  // rejects hardlinks and reparse points under each root before this point).
  static void SetRootGrant(string dir, SecurityIdentifier sid, FileSystemRights rights, bool add) {
    var info = new DirectoryInfo(dir); var acl = info.GetAccessControl(AccessControlSections.Access);
    acl.PurgeAccessRules(sid);
    if (add) acl.AddAccessRule(new FileSystemAccessRule(sid, rights, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
    info.SetAccessControl(acl);
  }

  // Ancestors only need attribute reads for path canonicalisation. SetFileSecurityW
  // writes exactly one object's DACL and never re-propagates inheritance below it.
  static void SetAncestorGrant(string dir, SecurityIdentifier sid, bool add) {
    var acl = new DirectorySecurity(dir, AccessControlSections.Access);
    acl.PurgeAccessRules(sid);
    if (add) acl.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.ReadAttributes | FileSystemRights.Synchronize, InheritanceFlags.None, PropagationFlags.None, AccessControlType.Allow));
    if (!Native.SetFileSecurityW(dir, DACL_SECURITY_INFORMATION, acl.GetSecurityDescriptorBinaryForm())) throw Fail("SetFileSecurityW");
  }

  static List<string> Ancestors(IEnumerable<string> roots) {
    var result = new List<string>(); var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    foreach (var root in roots) for (var parent = Directory.GetParent(root); parent != null; parent = parent.Parent) if (seen.Add(parent.FullName)) result.Add(parent.FullName);
    return result;
  }

  static bool HasSid(string dir, SecurityIdentifier sid) {
    foreach (FileSystemAccessRule rule in new DirectorySecurity(dir, AccessControlSections.Access).GetAccessRules(true, true, typeof(SecurityIdentifier)))
      if (sid.Equals(rule.IdentityReference)) return true;
    return false;
  }

  sealed class Options { public string Mode, Profile, Cwd, Status, EnvFile; public uint TimeoutMs = 0xFFFFFFFF; public bool Lpac; public List<string> Rw = new List<string>(), Ro = new List<string>(), Argv = new List<string>(); }

  static Options Parse(string[] args) {
    if (args.Length == 0 || (args[0] != "run" && args[0] != "cleanup")) throw new LauncherError(2, "usage: run|cleanup --profile NAME ...");
    var o = new Options { Mode = args[0] }; int i = 1;
    for (; i < args.Length && args[i] != "--"; i++) {
      if (i + 1 >= args.Length && args[i] != "--lpac") throw new LauncherError(2, "missing value for " + args[i]);
      switch (args[i]) {
        case "--profile": o.Profile = args[++i]; break;
        case "--cwd": o.Cwd = args[++i]; break;
        case "--rw": o.Rw.Add(Absolute(args[++i])); break;
        case "--ro": o.Ro.Add(Absolute(args[++i])); break;
        case "--status": o.Status = args[++i]; break;
        case "--env-file": o.EnvFile = args[++i]; break;
        case "--timeout-ms": o.TimeoutMs = uint.Parse(args[++i]); break;
        case "--lpac": o.Lpac = true; break;
        default: throw new LauncherError(2, "unknown option " + args[i]);
      }
    }
    for (i++; i < args.Length; i++) o.Argv.Add(args[i]);
    if (o.Profile == null || !ProfileName.IsMatch(o.Profile)) throw new LauncherError(2, "profile name must match gen-m03-[a-z0-9]{8,48}");
    if (o.Mode == "run" && (o.Argv.Count == 0 || o.Cwd == null || o.Status == null || o.EnvFile == null)) throw new LauncherError(2, "run requires --cwd, --status, --env-file and -- executable");
    return o;
  }

  static int Cleanup(Options o) {
    IntPtr raw; var sid = ContainerSid(o.Profile, false, out raw);
    var failures = new List<string>();
    var roots = new List<string>(o.Rw); roots.AddRange(o.Ro);
    foreach (var dir in roots) try { SetRootGrant(dir, sid, 0, false); } catch (Exception e) { failures.Add(dir + ": " + e.Message); }
    foreach (var dir in Ancestors(roots)) try { SetAncestorGrant(dir, sid, false); } catch (Exception e) { failures.Add(dir + ": " + e.Message); }
    int hr = Native.DeleteAppContainerProfile(o.Profile);
    foreach (var dir in roots) if (HasSid(dir, sid)) failures.Add(dir + ": AppContainer ACE still present");
    foreach (var dir in Ancestors(roots)) if (HasSid(dir, sid)) failures.Add(dir + ": AppContainer ACE still present");
    if (hr != 0 && hr != unchecked((int)0x80070002)) failures.Add("DeleteAppContainerProfile 0x" + hr.ToString("x8"));
    if (failures.Count > 0) { foreach (var f in failures) Console.Error.WriteLine("GEN_APPC_CLEANUP_FAILURE " + f); return 4; }
    Console.Out.WriteLine("GEN_APPC_CLEANUP_OK " + sid.Value);
    return 0;
  }

  static void WriteStatus(string path, string json) { var draft = path + ".tmp"; File.WriteAllText(draft, json); if (File.Exists(path)) File.Delete(path); File.Move(draft, path); }

  static int RunConfined(Options o) {
    IntPtr raw; var sid = ContainerSid(o.Profile, true, out raw);
    var roots = new List<string>(o.Rw); roots.AddRange(o.Ro);
    try {
      foreach (var dir in o.Rw) SetRootGrant(dir, sid, FileSystemRights.Modify, true);
      foreach (var dir in o.Ro) SetRootGrant(dir, sid, FileSystemRights.ReadAndExecute, true);
      foreach (var dir in Ancestors(roots)) SetAncestorGrant(dir, sid, true);
      return Launch(o, sid, raw);
    } finally {
      if (Cleanup(o) != 0) Console.Error.WriteLine("GEN_APPC_ERROR cleanup incomplete");
    }
  }

  static int Launch(Options o, SecurityIdentifier sid, IntPtr rawSid) {
    var cmd = new StringBuilder();
    foreach (var a in o.Argv) { if (a.IndexOf('\0') >= 0) throw new LauncherError(2, "argv contains NUL"); if (cmd.Length > 0) cmd.Append(' '); cmd.Append(Quote(a)); }
    var env = new StringBuilder();
    foreach (var line in File.ReadAllLines(o.EnvFile, Encoding.UTF8)) { if (line.Length == 0) continue; if (line.IndexOf('=') <= 0) throw new LauncherError(2, "invalid environment line"); env.Append(line); env.Append('\0'); }
    env.Append('\0');
    IntPtr envBlock = Marshal.StringToHGlobalUni(env.ToString());
    IntPtr job = Native.CreateJobObjectW(IntPtr.Zero, null); if (job == IntPtr.Zero) throw Fail("CreateJobObject");
    var limit = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
    limit.basic.flags = 0x2000 | 0x400; // KILL_ON_JOB_CLOSE | DIE_ON_UNHANDLED_EXCEPTION
    if (!Native.SetInformationJobObject(job, 9, ref limit, Marshal.SizeOf(limit))) throw Fail("SetInformationJobObject(limits)");
    uint ui = 0xFF; // every JOB_OBJECT_UILIMIT_* restriction
    if (!Native.SetInformationJobObject(job, 4, ref ui, 4)) throw Fail("SetInformationJobObject(ui)");
    var caps = new SECURITY_CAPABILITIES { sid = rawSid };
    IntPtr capsPtr = Marshal.AllocHGlobal(Marshal.SizeOf(caps)); Marshal.StructureToPtr(caps, capsPtr, false);
    int count = o.Lpac ? 3 : 2; IntPtr size = IntPtr.Zero; Native.InitializeProcThreadAttributeList(IntPtr.Zero, count, 0, ref size);
    IntPtr list = Marshal.AllocHGlobal(size); if (!Native.InitializeProcThreadAttributeList(list, count, 0, ref size)) throw Fail("InitializeProcThreadAttributeList");
    if (!Native.UpdateProcThreadAttribute(list, 0, (IntPtr)0x00020009, capsPtr, (IntPtr)Marshal.SizeOf(caps), IntPtr.Zero, IntPtr.Zero)) throw Fail("SECURITY_CAPABILITIES");
    IntPtr hOut = Native.GetStdHandle(-11), hErr = Native.GetStdHandle(-12);
    Native.SetHandleInformation(hOut, 1, 1); Native.SetHandleInformation(hErr, 1, 1);
    IntPtr handles = Marshal.AllocHGlobal(IntPtr.Size * 2); Marshal.WriteIntPtr(handles, 0, hOut); int handleCount = 1;
    if (hErr != hOut) { Marshal.WriteIntPtr(handles, IntPtr.Size, hErr); handleCount = 2; }
    if (!Native.UpdateProcThreadAttribute(list, 0, (IntPtr)0x00020002, handles, (IntPtr)(IntPtr.Size * handleCount), IntPtr.Zero, IntPtr.Zero)) throw Fail("HANDLE_LIST");
    IntPtr policy = Marshal.AllocHGlobal(4); Marshal.WriteInt32(policy, 1); // PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT
    if (o.Lpac && !Native.UpdateProcThreadAttribute(list, 0, (IntPtr)0x0002000F, policy, (IntPtr)4, IntPtr.Zero, IntPtr.Zero)) throw Fail("ALL_APPLICATION_PACKAGES_POLICY");
    var si = new STARTUPINFOEX(); si.info.cb = Marshal.SizeOf(si); si.info.flags = 0x100; si.info.stdOut = hOut; si.info.stdErr = hErr; si.attributes = list;
    PROCESS_INFORMATION pi;
    // CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW
    if (!Native.CreateProcessW(o.Argv[0], cmd, IntPtr.Zero, IntPtr.Zero, true, 0x4 | 0x400 | 0x80000 | 0x08000000, envBlock, o.Cwd, ref si, out pi)) throw Fail("CreateProcessW");
    if (!Native.AssignProcessToJobObject(job, pi.process)) { Native.TerminateProcess(pi.process, 126); throw Fail("AssignProcessToJobObject"); }
    WriteStatus(o.Status, "{\"state\":\"RUNNING\",\"pid\":" + pi.pid + ",\"launcherPid\":" + System.Diagnostics.Process.GetCurrentProcess().Id + ",\"appContainerSid\":\"" + sid.Value + "\",\"lpac\":" + (o.Lpac ? "true" : "false") + "}");
    if (Native.ResumeThread(pi.thread) == 0xFFFFFFFF) { Native.TerminateJobObject(job, 126); throw Fail("ResumeThread"); }
    uint waited = Native.WaitForSingleObject(pi.process, o.TimeoutMs);
    uint exitCode; bool timedOut = waited != 0;
    if (timedOut) { Native.TerminateJobObject(job, 124); Native.WaitForSingleObject(pi.process, 10000); exitCode = 124; } else Native.GetExitCodeProcess(pi.process, out exitCode);
    Native.TerminateJobObject(job, exitCode);
    var accounting = new JOBOBJECT_BASIC_ACCOUNTING_INFORMATION();
    for (int attempt = 0; attempt < 100; attempt++) {
      if (!Native.QueryInformationJobObject(job, 1, out accounting, Marshal.SizeOf(accounting), IntPtr.Zero)) throw Fail("QueryInformationJobObject");
      if (accounting.active == 0) break; Thread.Sleep(50);
    }
    WriteStatus(o.Status, "{\"state\":\"EXITED\",\"pid\":" + pi.pid + ",\"exitCode\":" + exitCode + ",\"timedOut\":" + (timedOut ? "true" : "false") + ",\"jobProcessesTotal\":" + accounting.total + ",\"jobProcessesActive\":" + accounting.active + ",\"appContainerSid\":\"" + sid.Value + "\"}");
    Native.CloseHandle(pi.thread); Native.CloseHandle(pi.process); Native.CloseHandle(job);
    if (accounting.active != 0) throw new LauncherError(5, "job processes remained after termination");
    return (int)exitCode;
  }

  static int Main(string[] args) {
    try {
      var o = Parse(args);
      return o.Mode == "cleanup" ? Cleanup(o) : RunConfined(o);
    } catch (LauncherError e) { Console.Error.WriteLine("GEN_APPC_ERROR " + e.Message); return e.Code; }
    catch (Exception e) { Console.Error.WriteLine("GEN_APPC_ERROR " + e.GetType().Name + ": " + e.Message); return 125; }
  }
}

// Gen-V1 M03 native Windows AppContainer launcher candidate (windows-appcontainer-v1).
// Compiled with the in-box .NET Framework csc.exe; no Visual Studio is required.
// The launcher creates one fresh AppContainer profile with zero capabilities
// (so no internetClient/privateNetwork capability exists), grants only the
// declared roots to that AppContainer SID, launches the workload with
// PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES (optionally LPAC), and keeps the
// whole tree in a kill-on-close Job Object. The job is lifetime control only;
// file/registry/network confinement comes from the AppContainer token.
// Only the declared roots' DACLs change; no ancestor is modified, so standard
// (non-elevated) users can launch.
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
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool SetFileSecurityW(string path, uint info, byte[] descriptor);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool ConvertSidToStringSid(IntPtr sid, out IntPtr str);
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
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool MoveFileExW(string existing, string replacement, int flags);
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
    if (value.Length > 0 && value.IndexOf(' ') < 0 && value.IndexOf((char)9) < 0 && value.IndexOf('"') < 0) return value;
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

  static string Absolute(string path, bool allowMissing = false) {
    string full = Path.GetFullPath(path);
    if (!Directory.Exists(full)) {
      if (allowMissing) return full.TrimEnd(Path.DirectorySeparatorChar);
      throw new LauncherError(2, "Declared root is not a directory: " + full);
    }
    if ((File.GetAttributes(full) & FileAttributes.ReparsePoint) != 0) throw new LauncherError(2, "Declared root is a reparse point: " + full);
    return full.TrimEnd(Path.DirectorySeparatorChar);
  }

  // Root grants are inheritable and propagate to existing children (the caller
  // rejects hardlinks and reparse points under each root before this point).
  // Ancestors are never modified: AppContainer tokens keep SeChangeNotifyPrivilege
  // (traverse checking bypass), so a standard user can launch without WRITE_DAC
  // on the drive root or profile directories.
  static void SetRootGrant(string dir, SecurityIdentifier sid, FileSystemRights rights, bool add) {
    var info = new DirectoryInfo(dir); var acl = info.GetAccessControl(AccessControlSections.Access);
    acl.PurgeAccessRules(sid);
    if (add) acl.AddAccessRule(new FileSystemAccessRule(sid, rights, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
    info.SetAccessControl(acl);
  }

  static bool HasSid(string path, SecurityIdentifier sid, bool directory) {
    FileSystemSecurity acl = directory ? (FileSystemSecurity)new DirectorySecurity(path, AccessControlSections.Access) : new FileSecurity(path, AccessControlSections.Access);
    foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, true, typeof(SecurityIdentifier)))
      if (sid.Equals(rule.IdentityReference)) return true;
    return false;
  }

  const int MaxVerifyEntries = 200000;
  // Cleanup verification covers the root and every descendant (inherited or
  // explicit ACEs). Reparse points are not followed.
  static void VerifyTree(string root, SecurityIdentifier sid, List<string> failures) {
    if (!Directory.Exists(root)) return;
    var pending = new Stack<string>(); pending.Push(root); int seen = 0;
    while (pending.Count > 0) {
      string dir = pending.Pop();
      if (HasSid(dir, sid, true)) { failures.Add(dir + ": AppContainer ACE still present"); return; }
      foreach (var entry in new DirectoryInfo(dir).EnumerateFileSystemInfos()) {
        if (++seen > MaxVerifyEntries) { failures.Add(root + ": descendant verification limit exceeded"); return; }
        if ((entry.Attributes & FileAttributes.ReparsePoint) != 0) continue;
        if ((entry.Attributes & FileAttributes.Directory) != 0) pending.Push(entry.FullName);
        else if (HasSid(entry.FullName, sid, false)) { failures.Add(entry.FullName + ": AppContainer ACE still present"); return; }
      }
    }
  }

  enum CustodyEvidence { Dead, Live, Unknown }
  sealed class FileLock : IDisposable {
    public FileStream Stream;
    public FileLock(FileStream stream) { Stream = stream; }
    public void Dispose() { Stream.Dispose(); }
  }
  static FileLock OpenExclusive(string path) {
    return new FileLock(new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None));
  }

  // File locks are kernel handles visible across Windows sessions, unlike
  // session-local mutexes. A crashed or service-hosted launcher releases its
  // handle even when a desktop sweep cannot see that service session.
  static FileLock AclLock(string ledgerDir) {
    Directory.CreateDirectory(ledgerDir);
    var path = Path.Combine(ledgerDir, "acl.lock");
    var deadline = DateTime.UtcNow.AddSeconds(60);
    while (true) {
      try { return OpenExclusive(path); }
      catch (IOException) {
        if (DateTime.UtcNow > deadline) throw new LauncherError(6, "Timed out waiting for the AppContainer ACL lock.");
        Thread.Sleep(100);
      }
    }
  }
  static void Release(FileLock gate) { gate.Dispose(); }

  static string LivenessPath(string ledgerDir, string profile) { return Path.Combine(ledgerDir, profile + ".live"); }
  static FileLock Liveness(string profile, string ledgerDir) {
    Directory.CreateDirectory(ledgerDir);
    try { return OpenExclusive(LivenessPath(ledgerDir, profile)); }
    catch (IOException) { throw new LauncherError(3, "Another launcher owns this profile."); }
  }
  static CustodyEvidence FileCustody(string profile, string ledgerDir) {
    var path = LivenessPath(ledgerDir, profile);
    // Current launchers create this file before the profile can exist. Absence
    // is therefore dead/legacy custody evidence, while an inaccessible existing
    // file remains unknown and fail-closed.
    if (!File.Exists(path)) return CustodyEvidence.Dead;
    try { using (OpenExclusive(path)) { } return CustodyEvidence.Dead; }
    catch (IOException) { return CustodyEvidence.Live; }
    catch { return CustodyEvidence.Unknown; }
  }

  // A custody probe briefly holds the same exclusive file lock it is testing.
  // Before cleanup fails closed, require the lock to stay unavailable long
  // enough that a concurrent probe cannot masquerade as the launcher itself.
  static CustodyEvidence ConfirmedFileCustody(string profile, string ledgerDir) {
    var deadline = DateTime.UtcNow.AddMilliseconds(500);
    while (true) {
      var custody = FileCustody(profile, ledgerDir);
      if (custody != CustodyEvidence.Live || DateTime.UtcNow >= deadline) return custody;
      Thread.Sleep(25);
    }
  }

  static string LedgerPath(Options o) { return Path.Combine(o.Ledger, o.Profile + ".ledger"); }
  static void WriteLedger(Options o, string state) {
    var path = LedgerPath(o);
    var current = System.Diagnostics.Process.GetCurrentProcess();
    var lines = new List<string>();
    lines.Add("pid " + current.Id);
    lines.Add("started " + current.StartTime.ToUniversalTime().Ticks);
    lines.Add("state " + state);
    foreach (var d in o.Rw) lines.Add("rw " + d); foreach (var d in o.Ro) lines.Add("ro " + d);
    var draft = path + ".tmp";
    File.WriteAllLines(draft, lines.ToArray(), new UTF8Encoding(false));
    if (!Native.MoveFileExW(draft, path, 1 | 8)) throw Fail("MoveFileExW(ledger)");
  }

  // The ledger records launcher process metadata as evidence, while the
  // cross-session .live file lock is the custody signal. An inaccessible or
  // ambiguous file-lock state is never treated as a safe orphan.
  static CustodyEvidence LedgerCustody(string profile, string ledgerDir) {
    return FileCustody(profile, ledgerDir);
  }

  static string AclPath(Options o) { return Path.Combine(o.Ledger, o.Profile + ".acl"); }

  // Changing a root's DACL re-propagates inheritance to every descendant (it sets
  // SE_DACL_AUTO_INHERITED and adds inherited ACEs to children that had none), so
  // the exact DACL bytes of each root and pre-existing descendant are recorded
  // before the grant and written back with SetFileSecurityW (no propagation).
  static KeyValuePair<string, byte[]> AclEntry(string path, bool directory) {
    FileSystemSecurity acl = directory ? (FileSystemSecurity)new DirectorySecurity(path, AccessControlSections.Access) : new FileSecurity(path, AccessControlSections.Access);
    return new KeyValuePair<string, byte[]>(path, acl.GetSecurityDescriptorBinaryForm());
  }
  static void WriteSnapshot(Options o, IEnumerable<string> roots) {
    var lines = new List<string>();
    foreach (var root in roots) {
      var pending = new Stack<string>(); pending.Push(root);
      var top = AclEntry(root, true); lines.Add(Convert.ToBase64String(top.Value) + "|" + top.Key);
      while (pending.Count > 0) foreach (var entry in new DirectoryInfo(pending.Pop()).EnumerateFileSystemInfos()) {
        if (lines.Count > MaxVerifyEntries) throw new LauncherError(2, "Declared roots exceed the DACL snapshot limit.");
        if ((entry.Attributes & FileAttributes.ReparsePoint) != 0) throw new LauncherError(2, "Declared roots cannot contain reparse points: " + entry.FullName);
        bool directory = (entry.Attributes & FileAttributes.Directory) != 0;
        var item = AclEntry(entry.FullName, directory); lines.Add(Convert.ToBase64String(item.Value) + "|" + item.Key);
        if (directory) pending.Push(entry.FullName);
      }
    }
    File.WriteAllLines(AclPath(o), lines.ToArray(), new UTF8Encoding(false));
  }
  static string DaclSddl(string path) {
    bool directory = Directory.Exists(path);
    FileSystemSecurity acl = directory ? (FileSystemSecurity)new DirectorySecurity(path, AccessControlSections.Access) : new FileSecurity(path, AccessControlSections.Access);
    return acl.GetSecurityDescriptorSddlForm(AccessControlSections.Access);
  }
  // SetFileSecurityW does not round-trip every DACL control combination (it may
  // drop SE_DACL_AUTO_INHERITED, or with SE_DACL_AUTO_INHERIT_REQ fold explicit
  // ACEs into recomputed inherited ones), so each restore is read back and must
  // equal the recorded DACL exactly; otherwise cleanup fails closed.
  static void RestoreOne(string target, byte[] recorded, List<string> failures) {
    string expected = new RawSecurityDescriptor(recorded, 0).GetSddlForm(AccessControlSections.Access);
    int control = recorded[2] | (recorded[3] << 8);
    var attempts = new List<byte[]> { recorded };
    if ((control & 0x0400) != 0) { var requested = (byte[])recorded.Clone(); control |= 0x0100; requested[2] = (byte)control; requested[3] = (byte)(control >> 8); attempts.Add(requested); }
    foreach (var descriptor in attempts) {
      if (!Native.SetFileSecurityW(target, DACL_SECURITY_INFORMATION, descriptor)) { failures.Add(target + ": restore failed: " + new Win32Exception(Marshal.GetLastWin32Error()).Message); return; }
      if (DaclSddl(target) == expected) return;
    }
    failures.Add(target + ": DACL could not be restored byte-exactly (expected " + expected + ", found " + DaclSddl(target) + ")");
  }
  static void RestoreSnapshot(Options o, List<string> failures) {
    var path = AclPath(o);
    // Only a corrupted or hand-edited ledger lacks a snapshot: the SID grant is still
    // revoked and verified, but the bytes cannot be restored, so say so without wedging sweep.
    if (!File.Exists(path)) { Console.Error.WriteLine("GEN_APPC_CLEANUP_WARNING DACL snapshot missing for " + o.Profile + "; grants revoked without byte restore"); return; }
    foreach (var line in File.ReadAllLines(path, Encoding.UTF8)) {
      int split = line.IndexOf('|'); if (split <= 0) continue;
      string target = line.Substring(split + 1);
      if (!File.Exists(target) && !Directory.Exists(target)) continue;
      if ((File.GetAttributes(target) & FileAttributes.ReparsePoint) != 0) { failures.Add(target + ": became a reparse point; DACL not restored"); continue; }
      RestoreOne(target, Convert.FromBase64String(line.Substring(0, split)), failures);
    }
  }

  static bool Overlaps(string a, string b) {
    string x = a.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar, y = b.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
    return x.StartsWith(y, StringComparison.OrdinalIgnoreCase) || y.StartsWith(x, StringComparison.OrdinalIgnoreCase);
  }
  // Returns holding the ACL lock once no live launch in this ledger owns a root
  // equal to, inside, or containing one of ours. Overlapping launches serialise;
  // disjoint launches run concurrently.
  static FileLock Reserve(Options o, List<string> roots) {
    var deadline = DateTime.UtcNow.AddSeconds(60);
    while (true) {
      var gate = AclLock(o.Ledger); bool busy = false, cleanedDeadOverlap = false;
      if (Directory.Exists(o.Ledger)) foreach (var path in Directory.GetFiles(o.Ledger, "gen-m03-*.ledger")) {
        string other = Path.GetFileNameWithoutExtension(path);
        if (other == o.Profile) continue;
        var custody = LedgerCustody(other, o.Ledger);
        var overlap = false;
        var state = "reserved";
        var orphan = new Options { Mode = "cleanup", Profile = other, Ledger = o.Ledger };
        foreach (var line in File.ReadAllLines(path, Encoding.UTF8)) {
          if (line.StartsWith("state ")) state = line.Substring(6);
          if (line.Length > 3 && (line.StartsWith("rw ") || line.StartsWith("ro "))) {
            string declared = line.Substring(3);
            if (line.StartsWith("rw ")) orphan.Rw.Add(declared); else orphan.Ro.Add(declared);
            foreach (var root in roots) if (Overlaps(root, declared)) overlap = true;
          }
        }
        if (!overlap) {
          if (custody == CustodyEvidence.Unknown) busy = true;
          continue;
        }
        // Waiting launchers have exact revocation identity but no grant or
        // reservation. Ignoring live waiters avoids mutual ledger deadlock;
        // the ACL lock serializes snapshot/grant transitions.
        if (custody == CustodyEvidence.Live && state == "waiting") continue;
        // A dead overlapping ledger can still own an unrestored DACL snapshot.
        // Never snapshot over it: clean it under this ACL lock first, then
        // rescan so the new launch records only post-cleanup bytes.
        if (custody == CustodyEvidence.Dead) {
          int cleanupResult;
          try { cleanupResult = Cleanup(orphan, true); }
          catch { Release(gate); throw; }
          if (cleanupResult != 0) {
            Release(gate);
            throw new LauncherError(6, "A dead overlapping launch could not be cleaned before reserving its roots.");
          }
          cleanedDeadOverlap = true;
          continue;
        }
        busy = true;
      }
      if (cleanedDeadOverlap) { Release(gate); Thread.Sleep(25); continue; }
      if (!busy) return gate;
      Release(gate);
      if (DateTime.UtcNow > deadline) throw new LauncherError(6, "Another live launch holds an overlapping root.");
      Thread.Sleep(200);
    }
  }

  static int Sweep(Options o) {
    if (o.Ledger == null) throw new LauncherError(2, "sweep requires --ledger");
    int swept = 0; var failures = new List<string>();
    if (Directory.Exists(o.Ledger)) foreach (var path in Directory.GetFiles(o.Ledger, "gen-m03-*.ledger")) {
      string profile = Path.GetFileNameWithoutExtension(path);
      if (!ProfileName.IsMatch(profile)) continue;
      var custody = LedgerCustody(profile, o.Ledger);
      if (custody == CustodyEvidence.Live) continue;
      if (custody == CustodyEvidence.Unknown) { failures.Add(profile + ": exact launcher process custody unavailable"); continue; }
      var orphan = new Options { Mode = "cleanup", Profile = profile, Ledger = o.Ledger };
      foreach (var line in File.ReadAllLines(path, Encoding.UTF8)) {
        if (line.Length < 4) continue; string dir = line.Substring(3);
        if (!Directory.Exists(dir)) continue;
        if (line.StartsWith("rw ")) orphan.Rw.Add(dir); else if (line.StartsWith("ro ")) orphan.Ro.Add(dir);
      }
      if (Cleanup(orphan) == 0) swept++; else failures.Add(profile);
    }
    if (Directory.Exists(o.Ledger)) foreach (var path in Directory.GetFiles(o.Ledger, "gen-m03-*.acl")) {
      string profile = Path.GetFileNameWithoutExtension(path);
      if (ProfileName.IsMatch(profile) && LedgerCustody(profile, o.Ledger) == CustodyEvidence.Dead && !File.Exists(Path.Combine(o.Ledger, profile + ".ledger"))) File.Delete(path);
    }
    // A same-ledger dead .live without a ledger is custody evidence for a
    // profile orphaned before its first ledger write.
    using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppContainer\Mappings")) {
      if (key != null) foreach (var sidName in key.GetSubKeyNames()) using (var sub = key.OpenSubKey(sidName)) {
        var moniker = sub == null ? null : sub.GetValue("Moniker") as string;
        if (moniker == null || !ProfileName.IsMatch(moniker) || File.Exists(Path.Combine(o.Ledger, moniker + ".ledger"))) continue;
        // AppContainer profile names are per-user global, while ledgers are
        // per staging root. A profile with no ledger here may still be live in
        // another ledger. Only same-ledger liveness evidence proves ownership
        // of the pre-ledger orphan; never delete foreign custody by absence.
        if (!File.Exists(LivenessPath(o.Ledger, moniker))) continue;
        if (FileCustody(moniker, o.Ledger) != CustodyEvidence.Dead) continue;
        int hr = Native.DeleteAppContainerProfile(moniker);
        if (hr == 0) swept++; else failures.Add(moniker + " 0x" + hr.ToString("x8"));
      }
    }
    if (Directory.Exists(o.Ledger)) foreach (var path in Directory.GetFiles(o.Ledger, "gen-m03-*.live")) {
      string profile = Path.GetFileNameWithoutExtension(path);
      if (ProfileName.IsMatch(profile) && FileCustody(profile, o.Ledger) == CustodyEvidence.Dead) try { File.Delete(path); } catch (IOException) { }
    }
    if (failures.Count > 0) { foreach (var f in failures) Console.Error.WriteLine("GEN_APPC_SWEEP_FAILURE " + f); return 4; }
    Console.Error.WriteLine("GEN_APPC_SWEEP_OK " + swept);
    return 0;
  }

  sealed class Options { public string Mode, Profile, Cwd, Status, EnvFile, Ledger; public uint TimeoutMs = 0xFFFFFFFF; public bool Lpac, Stdin; public List<string> Rw = new List<string>(), Ro = new List<string>(), Argv = new List<string>(); }

  // if/else instead of a string switch keeps the compiler from emitting a
  // per-build <PrivateImplementationDetails>{GUID} type, so builds normalise.
  static Options Parse(string[] args) {
    if (args.Length == 0 || (args[0] != "run" && args[0] != "cleanup" && args[0] != "sweep" && args[0] != "revoke")) throw new LauncherError(2, "usage: run|cleanup|sweep|revoke --profile NAME ...");
    var o = new Options { Mode = args[0] }; int i = 1;
    for (; i < args.Length && args[i] != "--"; i++) {
      string flag = args[i];
      if (flag == "--lpac") { o.Lpac = true; continue; }
      // Forwards the launcher's own stdin handle so a host can drive an interactive
      // confined process (frames on stdin/stdout; launcher diagnostics go to stderr).
      if (flag == "--stdin") { o.Stdin = true; continue; }
      if (i + 1 >= args.Length) throw new LauncherError(2, "missing value for " + flag);
      string value = args[++i];
      if (flag == "--profile") o.Profile = value;
      else if (flag == "--cwd") o.Cwd = value;
      else if (flag == "--rw") o.Rw.Add(Absolute(value, o.Mode != "run"));
      else if (flag == "--ro") o.Ro.Add(Absolute(value, o.Mode != "run"));
      else if (flag == "--status") o.Status = value;
      else if (flag == "--env-file") o.EnvFile = value;
      else if (flag == "--ledger") o.Ledger = Path.GetFullPath(value);
      else if (flag == "--timeout-ms") o.TimeoutMs = uint.Parse(value);
      else throw new LauncherError(2, "unknown option " + flag);
    }
    for (i++; i < args.Length; i++) o.Argv.Add(args[i]);
    if (o.Mode != "sweep" && (o.Profile == null || !ProfileName.IsMatch(o.Profile))) throw new LauncherError(2, "profile name must match gen-m03-[a-z0-9]{8,48}");
    if (o.Ledger == null) throw new LauncherError(2, o.Mode + " requires --ledger");
    if (o.Mode == "run" && (o.Argv.Count == 0 || o.Cwd == null || o.Status == null || o.EnvFile == null)) throw new LauncherError(2, "run requires --cwd, --status, --env-file and -- executable");
    return o;
  }

  static int Cleanup(Options o) { return Cleanup(o, false); }
  static int Cleanup(Options o, bool aclLockHeld) {
    IntPtr raw; var sid = ContainerSid(o.Profile, false, out raw);
    var failures = new List<string>();
    var roots = new List<string>(o.Rw); roots.AddRange(o.Ro);
    var ledger = LedgerPath(o);
    var livePath = LivenessPath(o.Ledger, o.Profile);
    // External cleanup is not the launcher's own finalizer. Refuse to destroy
    // ledger/root evidence while another live launcher still owns custody.
    if (o.Mode != "run" && File.Exists(livePath)) {
      var initialCustody = ConfirmedFileCustody(o.Profile, o.Ledger);
      if (initialCustody != CustodyEvidence.Dead) {
        Console.Error.WriteLine("GEN_APPC_CLEANUP_FAILURE " + livePath + ": launcher custody is " + (initialCustody == CustodyEvidence.Live ? "still live" : "unknown"));
        return 4;
      }
    }
    // Root revocation, byte-exact restore, verification and evidence removal
    // are one ACL-lock critical section. A waiter cannot snapshot the root in
    // the gap between restore and ledger deletion and then lose its own grant
    // to this launcher's stale bytes.
    FileLock gate = null;
    try {
      if (!aclLockHeld) gate = AclLock(o.Ledger);
      // Roots are touched only after snapshot evidence exists and the launcher
      // has entered the grant-bearing phase. Waiting/snapshotting ledgers have
      // exact revocation identity but have not modified their declared roots;
      // rewriting those DACLs would be unprovable mutation rather than cleanup.
      // Legacy or unknown later states fail closed onto the grant-bearing path.
      var ledgerState = "reserved";
      if (File.Exists(ledger)) foreach (var line in File.ReadAllLines(ledger, Encoding.UTF8)) if (line.StartsWith("state ")) ledgerState = line.Substring(6);
      var grantReserved = File.Exists(ledger) && ledgerState != "waiting" && ledgerState != "snapshotting";
      if (grantReserved) {
        foreach (var dir in roots) try { SetRootGrant(dir, sid, 0, false); } catch (Exception e) { failures.Add(dir + ": " + e.Message); }
        RestoreSnapshot(o, failures);
      }
      int hr = Native.DeleteAppContainerProfile(o.Profile);
      if (grantReserved) foreach (var dir in roots) try { VerifyTree(dir, sid, failures); } catch (Exception e) { failures.Add(dir + ": verification failed: " + e.Message); }
      if (hr != 0 && hr != unchecked((int)0x80070002)) failures.Add("DeleteAppContainerProfile 0x" + hr.ToString("x8"));
      if (failures.Count == 0) {
        if (File.Exists(ledger)) File.Delete(ledger);
        if (File.Exists(AclPath(o))) File.Delete(AclPath(o));
      }
      // The shared acl.lock critical-section anchor is intentionally retained:
      // deleting it while held could create a reincarnated unlocked path.
    } finally { if (gate != null) Release(gate); }
    // A forced-killed launcher cannot run its finalizer, so an external cleanup
    // must remove the profile liveness file once the kernel lock is really dead.
    // RunConfined still owns its own lock here; its finalizer removes that file.
    if (o.Mode != "run") {
      if (File.Exists(livePath)) {
        var custody = ConfirmedFileCustody(o.Profile, o.Ledger);
        if (custody == CustodyEvidence.Dead) {
          try { File.Delete(livePath); } catch (Exception e) { failures.Add(livePath + ": liveness cleanup failed: " + e.Message); }
        } else failures.Add(livePath + ": launcher custody is " + (custody == CustodyEvidence.Live ? "still live" : "unknown"));
      }
    }
    if (failures.Count > 0) { foreach (var f in failures) Console.Error.WriteLine("GEN_APPC_CLEANUP_FAILURE " + f); return 4; }
    Console.Error.WriteLine("GEN_APPC_CLEANUP_OK " + sid.Value);
    return 0;
  }

  static bool StopExactLauncher(int pid, long started) {
    try {
      using (var process = System.Diagnostics.Process.GetProcessById(pid)) {
        if (process.HasExited) return true;
        if (process.StartTime.ToUniversalTime().Ticks != started) return false;
        process.Kill();
        return process.WaitForExit(10000);
      }
    } catch (ArgumentException) { return true; }
    catch { return false; }
  }

  // Revoke is the approval-fence custody operation for a durable service: prove
  // the exact live launcher from its ledger identity, stop it so the
  // kill-on-close job destroys the confined tree, then run the ordinary cleanup.
  static int Revoke(Options o) {
    var custody = FileCustody(o.Profile, o.Ledger);
    if (custody == CustodyEvidence.Unknown) { Console.Error.WriteLine("GEN_APPC_REVOKE_FAILURE exact launcher custody unavailable"); return 4; }
    var ledger = LedgerPath(o);
    int pid = 0; long started = 0;
    var orphan = new Options { Mode = "cleanup", Profile = o.Profile, Ledger = o.Ledger };
    if (File.Exists(ledger)) foreach (var line in File.ReadAllLines(ledger, Encoding.UTF8)) {
      if (line.StartsWith("pid ")) int.TryParse(line.Substring(4), out pid);
      else if (line.StartsWith("started ")) long.TryParse(line.Substring(8), out started);
      else if (line.Length > 3 && line.StartsWith("rw ") && Directory.Exists(line.Substring(3))) orphan.Rw.Add(line.Substring(3));
      else if (line.Length > 3 && line.StartsWith("ro ") && Directory.Exists(line.Substring(3))) orphan.Ro.Add(line.Substring(3));
    }
    if (custody == CustodyEvidence.Live) {
      if (pid <= 0 || started <= 0 || !StopExactLauncher(pid, started)) { Console.Error.WriteLine("GEN_APPC_REVOKE_FAILURE exact live launcher could not be stopped"); return 4; }
      for (int attempt = 0; attempt < 100 && FileCustody(o.Profile, o.Ledger) != CustodyEvidence.Dead; attempt++) Thread.Sleep(100);
      if (FileCustody(o.Profile, o.Ledger) != CustodyEvidence.Dead) { Console.Error.WriteLine("GEN_APPC_REVOKE_FAILURE launcher custody lock survived stop"); return 4; }
    }
    int result = Cleanup(orphan);
    if (result == 0) {
      try { if (File.Exists(LivenessPath(o.Ledger, o.Profile))) File.Delete(LivenessPath(o.Ledger, o.Profile)); } catch (IOException) { }
      Console.Error.WriteLine("GEN_APPC_REVOKE_OK " + o.Profile);
    }
    return result;
  }

  static void WriteStatus(string path, string json) {
    var draft = path + ".tmp";
    File.WriteAllText(draft, json);
    // MOVEFILE_REPLACE_EXISTING|MOVEFILE_WRITE_THROUGH: readers either see the
    // complete prior status or the complete next status, never a delete/move gap.
    if (!Native.MoveFileExW(draft, path, 1 | 8)) throw Fail("MoveFileExW(status)");
  }

  static int RunConfined(Options o) {
    var live = Liveness(o.Profile, o.Ledger);
    bool cleanupOk = false;
    try {
      IntPtr raw; var sid = ContainerSid(o.Profile, true, out raw);
      var roots = new List<string>(o.Rw); roots.AddRange(o.Ro);
      try {
        Directory.CreateDirectory(o.Ledger);
        // The ledger identity exists before overlapping-root reservation so an
        // approval revocation can stop even a launcher that is still waiting.
        // The DACL snapshot is still complete before any grant is written.
        WriteLedger(o, "waiting");
        var gate = Reserve(o, roots);
        try {
          WriteLedger(o, "snapshotting");
          WriteSnapshot(o, roots);
          WriteLedger(o, "granting");
          foreach (var dir in o.Rw) SetRootGrant(dir, sid, FileSystemRights.Modify, true);
          foreach (var dir in o.Ro) SetRootGrant(dir, sid, FileSystemRights.ReadAndExecute, true);
          WriteLedger(o, "granted");
        } finally { Release(gate); }
        return Launch(o, sid, raw);
      } finally {
        cleanupOk = Cleanup(o) == 0;
        if (!cleanupOk) Console.Error.WriteLine("GEN_APPC_ERROR cleanup incomplete");
      }
    } finally {
      Release(live);
      // A failed cleanup must leave same-ledger dead custody evidence behind:
      // without it a later sweep cannot distinguish this profile from a live
      // launch owned by a different staging ledger.
      if (cleanupOk) try { if (File.Exists(LivenessPath(o.Ledger, o.Profile))) File.Delete(LivenessPath(o.Ledger, o.Profile)); } catch (IOException) { }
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
    IntPtr hIn = o.Stdin ? Native.GetStdHandle(-10) : IntPtr.Zero;
    if (o.Stdin && (hIn == IntPtr.Zero || hIn == (IntPtr)(-1))) throw new LauncherError(2, "--stdin requires a standard input handle");
    if (o.Stdin) Native.SetHandleInformation(hIn, 1, 1);
    IntPtr handles = Marshal.AllocHGlobal(IntPtr.Size * 3); Marshal.WriteIntPtr(handles, 0, hOut); int handleCount = 1;
    if (hErr != hOut) { Marshal.WriteIntPtr(handles, IntPtr.Size * handleCount, hErr); handleCount++; }
    if (o.Stdin && hIn != hOut && hIn != hErr) { Marshal.WriteIntPtr(handles, IntPtr.Size * handleCount, hIn); handleCount++; }
    if (!Native.UpdateProcThreadAttribute(list, 0, (IntPtr)0x00020002, handles, (IntPtr)(IntPtr.Size * handleCount), IntPtr.Zero, IntPtr.Zero)) throw Fail("HANDLE_LIST");
    IntPtr policy = Marshal.AllocHGlobal(4); Marshal.WriteInt32(policy, 1); // PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT
    if (o.Lpac && !Native.UpdateProcThreadAttribute(list, 0, (IntPtr)0x0002000F, policy, (IntPtr)4, IntPtr.Zero, IntPtr.Zero)) throw Fail("ALL_APPLICATION_PACKAGES_POLICY");
    var si = new STARTUPINFOEX(); si.info.cb = Marshal.SizeOf(si); si.info.flags = 0x100; si.info.stdIn = hIn; si.info.stdOut = hOut; si.info.stdErr = hErr; si.attributes = list;
    PROCESS_INFORMATION pi;
    // CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW
    if (!Native.CreateProcessW(o.Argv[0], cmd, IntPtr.Zero, IntPtr.Zero, true, 0x4 | 0x400 | 0x80000 | 0x08000000, envBlock, o.Cwd, ref si, out pi)) throw Fail("CreateProcessW");
    if (!Native.AssignProcessToJobObject(job, pi.process)) { Native.TerminateProcess(pi.process, 126); throw Fail("AssignProcessToJobObject"); }
    WriteStatus(o.Status, "{\"state\":\"RUNNING\",\"pid\":" + pi.pid + ",\"launcherPid\":" + System.Diagnostics.Process.GetCurrentProcess().Id + ",\"appContainerSid\":\"" + sid.Value + "\",\"lpac\":" + (o.Lpac ? "true" : "false") + "}");
    if (Native.ResumeThread(pi.thread) == 0xFFFFFFFF) { Native.TerminateJobObject(job, 126); throw Fail("ResumeThread"); }
    uint remaining = o.TimeoutMs, waited = 1;
    bool stopRequested = false;
    while (true) {
      uint slice = remaining < 50 ? remaining : 50;
      waited = Native.WaitForSingleObject(pi.process, slice);
      if (waited == 0) break;
      if (File.Exists(o.Status + ".stop")) {
        stopRequested = true;
        Native.TerminateJobObject(job, 125);
        Native.WaitForSingleObject(pi.process, 10000);
        break;
      }
      if (slice >= remaining) break;
      remaining -= slice;
    }
    uint exitCode; bool timedOut = !stopRequested && waited != 0;
    if (timedOut) { Native.TerminateJobObject(job, 124); Native.WaitForSingleObject(pi.process, 10000); exitCode = 124; }
    else if (stopRequested) exitCode = 125;
    else Native.GetExitCodeProcess(pi.process, out exitCode);
    Native.TerminateJobObject(job, exitCode);
    var accounting = new JOBOBJECT_BASIC_ACCOUNTING_INFORMATION();
    for (int attempt = 0; attempt < 100; attempt++) {
      if (!Native.QueryInformationJobObject(job, 1, out accounting, Marshal.SizeOf(accounting), IntPtr.Zero)) throw Fail("QueryInformationJobObject");
      if (accounting.active == 0) break; Thread.Sleep(50);
    }
    WriteStatus(o.Status, "{\"state\":\"EXITED\",\"pid\":" + pi.pid + ",\"exitCode\":" + exitCode + ",\"timedOut\":" + (timedOut ? "true" : "false") + ",\"jobProcessesTotal\":" + accounting.total + ",\"jobProcessesActive\":" + accounting.active + ",\"appContainerSid\":\"" + sid.Value + "\",\"stopRequested\":" + (stopRequested ? "true" : "false") + "}");
    Native.CloseHandle(pi.thread); Native.CloseHandle(pi.process); Native.CloseHandle(job);
    if (accounting.active != 0) throw new LauncherError(5, "job processes remained after termination");
    return (int)exitCode;
  }

  static int Main(string[] args) {
    try {
      var o = Parse(args);
      return o.Mode == "cleanup" ? Cleanup(o) : o.Mode == "sweep" ? Sweep(o) : o.Mode == "revoke" ? Revoke(o) : RunConfined(o);
    } catch (LauncherError e) { Console.Error.WriteLine("GEN_APPC_ERROR " + e.Message); return e.Code; }
    catch (Exception e) { Console.Error.WriteLine("GEN_APPC_ERROR " + e.GetType().Name + ": " + e.Message); return 125; }
  }
}

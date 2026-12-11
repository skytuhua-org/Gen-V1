import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeDotNetImage } from "./dotnet-normalize.ts";
import { sha256Hex } from "./hash.ts";

/** Windows path-guard executable cache custody and selection. The compiled
 * helper is an optimization only; unverifiable bytes or unsafe cache custody
 * must fail closed to the fixed PowerShell guard. */
// Compiling the fixed C# helper once per Windows user preserves per-operation
// child custody while avoiding PowerShell startup and repeated Add-Type work.
// The executable cache is an optimization, not a trust boundary: selected bytes
// must be ordinary non-reparse files whose digest matches the digest embedded in
// their cache name, and the cache hierarchy must pass a bounded owner/ACL check.
// A cache hit costs one bounded read/hash plus that inspection; a miss costs one
// in-box compile. Corrupt, redirected, broadly writable, or unverifiable cache
// state falls back to the fixed PowerShell helper. This does not attempt to stop
// a same-user attacker who already controls the host profile; it prevents stale
// or foreign executable bytes and unsafe cache custody from becoming the guard.
export type WindowsGuardCommand = { executable: string; args: string[]; fallbackDiagnostic?: string };
const WINDOWS_PATH_GUARD_MAX_BYTES = 1024 * 1024;
const windowsPowerShellExecutable = () => join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
function fixedWindowsPathGuardCommand(): WindowsGuardCommand {
  const script = fileURLToPath(new URL("./windows-path-guard.ps1", import.meta.url));
  return { executable: windowsPowerShellExecutable(), args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script] };
}
function sameWindowsPath(actual: string, expected: string): boolean {
  return resolve(actual).toLowerCase() === resolve(expected).toLowerCase();
}
function readVerifiedWindowsCacheFile(path: string): Buffer {
  const before = lstatSync(path);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > WINDOWS_PATH_GUARD_MAX_BYTES) throw new Error("Invalid path-guard cache executable");
  if (!sameWindowsPath(realpathSync(path), path)) throw new Error("Redirected path-guard cache executable");
  const bytes = readFileSync(path);
  const after = lstatSync(path);
  if (!after.isFile() || after.isSymbolicLink() || after.nlink !== 1 || after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new Error("Path-guard cache executable changed during validation");
  if (bytes.length !== before.size) throw new Error("Path-guard cache executable byte count changed");
  return bytes;
}
/** Best-effort local custody check for the user-owned executable cache. The
 * compiled helper is an optimization, never a trust boundary: if Windows cannot
 * prove that the cache objects are non-reparse and not writable by broad local
 * principals or unverifiable identities, selection falls back to the fixed
 * PowerShell helper. */
function inspectWindowsCacheObjects(paths: string[]): void {
  const encoded = paths.map(path => Buffer.from(path, "utf8").toString("base64")).join(";");
  const script = `
foreach ($encodedPath in '${encoded}' -split ';') {
  $path = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($encodedPath))
  try { $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop } catch { exit 10 }
  if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { exit 11 }
  try {
    if ($item.PSIsContainer) { $acl = [System.IO.Directory]::GetAccessControl($path) }
    else { $acl = [System.IO.File]::GetAccessControl($path) }
  } catch { Write-Output "12|$path|$($_.Exception.GetType().FullName): $($_.Exception.Message)"; exit 12 }
  function ConvertTo-SidText($identity) {
    if ($null -eq $identity) { return $null }
    if ($identity -is [System.Security.Principal.SecurityIdentifier]) { return $identity.Value }
    $text = $identity.ToString()
    if ($text -match '^S-1-') { return $text }
    try { return $identity.Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { return $null }
  }
  try { $ownerSid = ConvertTo-SidText((New-Object System.Security.Principal.NTAccount($acl.Owner))) } catch { exit 13 }
  if ($null -eq $ownerSid) { Write-Output "13|$path|$($acl.Owner)"; exit 13 }
  $currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  if ($ownerSid -ne $currentSid -and $ownerSid -ne 'S-1-5-18' -and $ownerSid -ne 'S-1-5-32-544') { Write-Output "14|$path|$ownerSid|$currentSid"; exit 14 }
  $dangerousRights = [System.Security.AccessControl.FileSystemRights]::WriteData -bor [System.Security.AccessControl.FileSystemRights]::AppendData -bor [System.Security.AccessControl.FileSystemRights]::WriteExtendedAttributes -bor [System.Security.AccessControl.FileSystemRights]::WriteAttributes -bor [System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [System.Security.AccessControl.FileSystemRights]::Delete -bor [System.Security.AccessControl.FileSystemRights]::ChangePermissions -bor [System.Security.AccessControl.FileSystemRights]::TakeOwnership
  foreach ($ace in $acl.Access) {
    try { $sid = ConvertTo-SidText($ace.IdentityReference) } catch { exit 16 }
    if ($null -eq $sid) { Write-Output "16|$path|$($ace.IdentityReference)"; exit 16 }
    # Owner placeholders are constrained by the owner check above; unlike broad
    # group SIDs, they cannot grant write access to another local principal.
    $trustedSid = $sid -eq $currentSid -or $sid -eq 'S-1-5-18' -or $sid -eq 'S-1-5-32-544' -or $sid -eq 'S-1-3-4' -or $sid -eq 'S-1-3-0'
    if (-not $trustedSid -and $ace.AccessControlType -eq 'Allow' -and (($ace.FileSystemRights -band $dangerousRights) -ne 0)) { Write-Output "15|$path|$sid|$($ace.FileSystemRights)"; exit 15 }
  }
}
exit 0
`;
  const encodedCommand = Buffer.from(script, "utf16le").toString("base64");
  const result = spawnSync(windowsPowerShellExecutable(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCommand], { stdio: "pipe", windowsHide: true, timeout: 5_000 });
  if (result.error || result.status !== 0) {
    const output = result.stdout?.toString().trim().replace(/\s+/g, " ").slice(0, 240);
    const detail = result.error ? result.error.message : `exit ${result.status}`;
    throw new Error(`Path-guard cache custody could not be verified (${detail}${output ? `: ${output}` : ""})`);
  }
}
export function isWindowsPathGuardExecutable(file: string): boolean {
  const normalized = file.replace(/\\/g, "/");
  return /(?:^|\/)windows-path-guard(?:-[a-f0-9]{64}){0,2}\.exe$/.test(normalized);
}
function cacheKeyForWindowsGuard(sourceBytes: Buffer, compilerBytes: Buffer, manifestXml: string, options: readonly string[]): string {
  const hash = createHash("sha256");
  hash.update(sourceBytes); hash.update(compilerBytes); hash.update(manifestXml); hash.update(options.join("\0"));
  return hash.digest("hex");
}
function validCachedWindowsGuard(cache: string, prefix: string): string | undefined {
  const entries = readdirSync(cache).slice(0, 1024);
  for (const entry of entries) {
    const match = new RegExp("^" + prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([a-f0-9]{64})\\.exe$").exec(entry);
    if (!match) continue;
    const candidate = join(cache, entry);
    try {
      const bytes = readVerifiedWindowsCacheFile(candidate);
      if (sha256Hex(bytes) !== match[1]) continue;
      inspectWindowsCacheObjects([dirname(cache), cache, candidate]);
      return candidate;
    } catch { /* A bad candidate is ignored; it is never executed. */ }
  }
  return undefined;
}
let cachedWindowsGuardCommand: WindowsGuardCommand | undefined;
function windowsGuardFallback(stage: string, error?: unknown): WindowsGuardCommand {
  const command = cachedWindowsGuardCommand;
  if (command && !command.fallbackDiagnostic) {
    const detail = error instanceof Error ? `: ${error.name}: ${error.message}` : "";
    Object.defineProperty(command, "fallbackDiagnostic", { value: stage + detail, enumerable: false, configurable: true });
  }
  return command ?? fixedWindowsPathGuardCommand();
}
export function windowsPathGuardCommand(): WindowsGuardCommand {
  if (cachedWindowsGuardCommand) return cachedWindowsGuardCommand;
  cachedWindowsGuardCommand = fixedWindowsPathGuardCommand();
  let stage = "cache-setup";
  try {
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData || !isAbsolute(localAppData)) return windowsGuardFallback("local-appdata-unavailable");
    const root = process.env.SystemRoot ?? "C:\\Windows";
    const compiler = join(root, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    const source = fileURLToPath(new URL("./windows-path-guard.cs", import.meta.url));
    if (!existsSync(compiler) || !existsSync(source)) return windowsGuardFallback("compiler-unavailable");
    const manifestXml = '<?xml version="1.0" encoding="utf-8"?><assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0"><application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings><longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware></windowsSettings></application></assembly>';
    const sourceBytes = readFileSync(source), compilerBytes = readFileSync(compiler);
    const options = ["/nologo", "/target:exe", "/platform:x64", "/reference:System.Web.Extensions.dll"] as const;
    const key = cacheKeyForWindowsGuard(sourceBytes, compilerBytes, manifestXml, options);
    const cache = join(localAppData, "Gen", "path-guard");
    mkdirSync(cache, { recursive: true });
    const cacheInfo = lstatSync(cache);
    if (!cacheInfo.isDirectory() || cacheInfo.isSymbolicLink() || !sameWindowsPath(realpathSync(cache), cache)) return windowsGuardFallback("cache-path-unsafe");
    stage = "initial-cache-custody";
    inspectWindowsCacheObjects([dirname(cache), cache]);
    stage = "cache-hit-probe";
    const prefix = "windows-path-guard-" + key + "-";
    const cached = validCachedWindowsGuard(cache, prefix);
    if (cached) {
      cachedWindowsGuardCommand = { executable: cached, args: [] };
      return cachedWindowsGuardCommand;
    }
    const directory = mkdtempSync(join(cache, "build-"));
    const draft = join(directory, "windows-path-guard.exe");
    const manifest = join(directory, "windows-path-guard.exe.manifest");
    writeFileSync(manifest, manifestXml);
    try {
      // A cold in-box compiler can exceed ten seconds on a heavily loaded host;
      // keep the one-time cache-miss compile bounded without mistaking that
      // ordinary contention for compiler absence.
      stage = "compile";
      const compiled = spawnSync(compiler, [...options, "/win32manifest:" + manifest, "/out:" + draft, source], { stdio: "pipe", windowsHide: true, timeout: 30_000 });
      if (compiled.error || compiled.status !== 0 || !existsSync(draft)) return windowsGuardFallback("compile-failed");
      if (sha256Hex(readFileSync(source)) !== sha256Hex(sourceBytes)) return windowsGuardFallback("source-changed");
      const mvid = createHash("sha256").update("gen-windows-path-guard-mvid\0" + sha256Hex(sourceBytes) + "\0" + sha256Hex(compilerBytes) + "\0" + options.join(" ")).digest().subarray(0, 16);
      stage = "normalize";
      const normalized = normalizeDotNetImage(readFileSync(draft), mvid);
      const normalizedDraft = draft + ".normalized";
      writeFileSync(normalizedDraft, normalized, { flag: "wx" });
      const digest = sha256Hex(readVerifiedWindowsCacheFile(normalizedDraft));
      if (digest !== sha256Hex(normalized)) return windowsGuardFallback("normalized-digest-mismatch");
      stage = "cache-publish";
      const output = join(cache, prefix + digest + ".exe");
      if (existsSync(output)) {
        try {
          const existing = readVerifiedWindowsCacheFile(output);
          if (sha256Hex(existing) !== digest) rmSync(output, { force: true });
        } catch { try { rmSync(output, { force: true }); } catch { return windowsGuardFallback("cache-entry-removal-failed"); } }
      }
      if (!existsSync(output)) {
        try { renameSync(normalizedDraft, output); } catch (error) { if (!existsSync(output)) throw error; }
      }
      const selected = readVerifiedWindowsCacheFile(output);
      if (sha256Hex(selected) !== digest) return windowsGuardFallback("selected-digest-mismatch");
      stage = "selected-cache-custody";
      inspectWindowsCacheObjects([dirname(cache), cache, output]);
      cachedWindowsGuardCommand = { executable: output, args: [] };
    } finally {
      try { rmSync(directory, { recursive: true, force: true }); } catch { /* Temporary compiler output cleanup is best-effort. */ }
    }
  } catch (error) {
    return windowsGuardFallback(stage, error);
  }
  return cachedWindowsGuardCommand;
}

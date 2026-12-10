import { spawn, spawnSync } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { sha256Hex } from "./hash.ts";
import { fileURLToPath } from "node:url";
import { open, lstat } from "node:fs/promises";
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { normalizeDotNetImage } from "./dotnet-normalize.ts";
import { z } from "zod";
import { HarnessError, type ResourceGrant } from "../contracts/index.ts";
import { assertNotStorage, canonical, resolveGrant, PROTECTED_STORAGE_DIRECTORIES, projectMemoryDeletionLedgerPath } from "./security.ts";
import { readLinuxBoundFile, withLinuxBoundFileRead, type LinuxReadWitness } from './linux-file-read.ts';

type GuardPath = { path: string; leaf: boolean; dev?: string; ino?: string; empty?: boolean; tree?: boolean; readOnly?: boolean; allowChildWrites?:boolean; childWriteRoot?:string; gitMetadataImport?:boolean };
export interface GuardEntry { readonly path: string; readonly directory: boolean; readonly dev: string; readonly ino: string; readonly size: number }
const pathGuardManifestEntrySchema = z.strictObject({
  path: z.string().min(1).max(32768),
  directory: z.boolean(),
  dev: z.string().regex(/^\d{1,20}$/),
  ino: z.string().regex(/^\d{1,20}$/),
  size: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
const pathGuardManifestResponseSchema = z.strictObject({
  id: z.string().min(1).max(100),
  entries: z.array(pathGuardManifestEntrySchema).max(100000),
});
/** Validate the native guard manifest before any path/custody entry is frozen or interpreted. */
export function parsePathGuardManifestResponse(value: unknown, requestId: string, entryLimit: number): readonly GuardEntry[] | null {
  const parsed = pathGuardManifestResponseSchema.safeParse(value);
  if (!parsed.success || parsed.data.id !== requestId || parsed.data.entries.length > entryLimit) return null;
  return Object.freeze(parsed.data.entries.map(entry => Object.freeze(entry)));
}
interface GuardSession { rpc(request: Record<string, unknown>, startupAcquisition?: boolean): Promise<readonly GuardEntry[]>; exited: boolean; loss:Set<()=>void> }
const sessions = new AsyncLocalStorage<GuardSession>();
/** Bounded synchronous opened-file reads for trusted package/build metadata.
 * These inputs may be package-manager hardlinks or symlinks, so this checks
 * regular-file type, EOF, and size stability without imposing custody ownership. */
export function readFileSyncBounded(path: string, maxBytes: number): Buffer {
  const fd = openSync(path, "r");
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > maxBytes) throw new HarnessError("RESOURCE_LIMIT", "Resource exceeds its byte limit");
    const bytes = Buffer.alloc(Math.min(info.size + 1, maxBytes + 1));
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, length);
      if (!count) break;
      length += count;
    }
    if (length !== info.size || fstatSync(fd).size !== info.size) throw new HarnessError("RESOURCE_LIMIT", "Resource changed during read");
    return bytes.subarray(0, length);
  } finally { closeSync(fd); }
}

const denied = () => new HarnessError("CAPABILITY_DENIED", "File access check failed — the folder could not be opened safely for this action");
const nativeGuardFailure = (diagnostics: string) => {
  const nativeMessage = /GUARD_NATIVE_MESSAGE:([^\r\n]*)/.exec(diagnostics)?.[1];
  const precondition = nativeMessage !== undefined && /Replacement destination (?:bytes|identity) changed/.test(nativeMessage);
  return new HarnessError(precondition ? "PRECONDITION_FAILED" : /limit exceeded/i.test(diagnostics)?"RESOURCE_LIMIT":"CAPABILITY_DENIED", "File access check failed — the folder could not be opened safely for this action", { nativeCode: /GUARD_NATIVE_ERROR:([-0-9]+)/.exec(diagnostics)?.[1] ?? "unavailable",nativeMessage });
};
const guardRpcFailures = new WeakSet<HarnessError>();
// Process exit can precede stderr flush, but a never-closing child must still
// fail its pending RPC promptly enough for bounded teardown to run.
const exitDiagnosticsGraceMs = 250;
// A cold, app-owned Hermes guard may need PowerShell startup and C# initialization.
// Extend only its first acquire, not unrelated reads, writes, or lease releases.
export function pathGuardRpcDeadline(command: unknown, metadataImport: boolean, startupAcquisition: boolean): number {
  return metadataImport ? 120_000 : command === 'acquire' && startupAcquisition ? 45_000 : 15_000;
}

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
type WindowsGuardCommand = { executable: string; args: string[]; fallbackDiagnostic?: string };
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
function active(signal: AbortSignal) { if (signal.aborted) throw new HarnessError("CANCELLED", "Filesystem operation cancelled"); }

/** A returned custody handle can outlive its caller's guard callback. Give it
 * its own native session so a parent's normal teardown cannot release its pins. */
export function withOwnedPathGuard<T>(paths: GuardPath[], signal: AbortSignal, action: (manifest: readonly GuardEntry[]) => Promise<T>, onLoss?: () => void, options?: { startupAcquisition?: boolean }): Promise<T> {
  return sessions.exit(() => withPathGuard(paths, signal, action, onLoss, options));
}

/** Application-scoped namespace guard; never an OS sandbox for project code. */
export async function withPathGuard<T>(paths: GuardPath[], signal: AbortSignal, action: (manifest: readonly GuardEntry[]) => Promise<T>,onLoss?:()=>void,options?:{startupAcquisition?:boolean}): Promise<T> {
  if(paths.some(path=>path.allowChildWrites&&path.leaf&&!path.childWriteRoot))throw new HarnessError('CAPABILITY_DENIED','A pinned file requires an explicit ancestor write scope.');
  active(signal);
  const session = sessions.getStore();
  if (session) {
    const id = randomUUID();
    const manifest = await session.rpc({ command: "acquire", id, paths });
    if(onLoss)session.loss.add(onLoss);
    try { active(signal); const value = await action(manifest); if (session.exited) throw denied(); return value; }
    finally { if(onLoss)session.loss.delete(onLoss);if (!session.exited) await session.rpc({ command: "release", id }); }
  }
  if(process.platform==='linux') {
    const {withLinuxDirectoryGuard}=await import('./linux-path-guard.ts');
    return withLinuxDirectoryGuard(paths,signal,(current,manifest)=>sessions.run(current,()=>action(manifest)),onLoss);
  }
  if (process.platform !== "win32") throw denied();
  // Use a fixed application-owned helper: no shell, profiles, PATH lookup or command interpolation.
  const command = windowsPathGuardCommand();
  const child = spawn(command.executable, command.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  child.stdout.setEncoding("utf8");
  const current: GuardSession = { exited: false, rpc: async () => [],loss:new Set(onLoss?[onLoss]:[]) };
  let releasing=false;
  const lost=()=>{current.exited=true;if(!releasing)for(const notify of current.loss)try{notify();}catch{/* A loss observer cannot stop guard teardown. */}};
  child.once("exit", lost);
  child.once("error", lost);
  let diagnostics = "";
  const collectDiagnostics = (bytes: Buffer) => { if (diagnostics.length < 1024) diagnostics += String(bytes); };
  child.stderr.on("data", collectDiagnostics);
  let confirmClose!: () => void;
  const closed = new Promise<void>(finish => { confirmClose = finish; });
  const onClose = () => { current.exited = true; confirmClose(); };
  child.once("close", onClose);
  let cancelPendingRpc: (() => void) | undefined;
  // Coldness is a property of this child, not of the caller: PowerShell startup
  // plus C# initialization affects the first round-trip of every freshly spawned
  // guard, so it gets the cold-acquire budget even outside application startup.
  let childCold = true;
  let queue = Promise.resolve();
  current.rpc = (request,startupAcquisition=false) => {
    const pending = queue.then(() => new Promise<readonly GuardEntry[]>((accept, reject) => {
      if (current.exited) return reject(denied());
      let output = "";
      const metadataImport = Array.isArray(request.paths) && (request.paths as GuardPath[]).some(path => path.gitMetadataImport);
      const timer = setTimeout(() => finish(denied()), pathGuardRpcDeadline(request.command,metadataImport,startupAcquisition||(childCold&&request.command==='acquire')));
      let exitFailureTimer: NodeJS.Timeout | undefined;
      const failed = () => {
        if (exitFailureTimer) clearTimeout(exitFailureTimer);
        exitFailureTimer = undefined;
        const error = nativeGuardFailure(diagnostics);
        guardRpcFailures.add(error);
        finish(error);
      };
      const exited = () => { exitFailureTimer ??= setTimeout(failed, exitDiagnosticsGraceMs); };
      const data = (bytes: string) => {
        output += bytes;
        if (output.length > (metadataImport ? 64 : 16) * 1024 * 1024) return finish(denied());
        if (!output.endsWith("\n")) return;
        if (output.trim() === request.id) return finish();
        try {
          const entries = parsePathGuardManifestResponse(JSON.parse(output), String(request.id), metadataImport ? 100000 : 10000);
          if (entries === null) return finish(denied());
          finish(undefined, entries);
        } catch { finish(denied()); }
      };
      const finish = (error?: Error, manifest: readonly GuardEntry[] = []) => {
        if (!error) childCold = false;
        clearTimeout(timer);
        if (exitFailureTimer) clearTimeout(exitFailureTimer);
        cancelPendingRpc = undefined;
        child.stdout.removeListener("data", data);
        child.removeListener("error", failed);
        child.removeListener("close", failed);
        child.removeListener("exit", exited);
        error ? reject(error) : accept(manifest);
      };
      cancelPendingRpc = () => finish(denied());
      child.once("error", failed); child.once("close", failed); child.once("exit", exited); child.stdout.on("data", data);
      child.stdin.write(JSON.stringify(request) + "\n");
    }));
    queue = pending.then(() => {}, () => {}); return pending;
  };
  const onError = () => {}; child.stdin.on("error", onError);
  let fulfilled = false;
  let rpcFailure: HarnessError | undefined;
  try {
    child.stderr.resume();
    const manifest = await current.rpc({ command: "acquire", id: randomUUID(), paths },options?.startupAcquisition===true);
    active(signal); if (current.exited) throw denied();
    const value = await sessions.run(current, () => action(manifest));
    if (current.exited) throw denied();
    fulfilled = true;
    return value;
  } catch (error) {
    if (error instanceof HarnessError && guardRpcFailures.has(error)) rpcFailure = error;
    throw error;
  } finally {
    releasing=true;current.loss.clear();
    // Shutdown can still deliver pipe or process errors after a timeout.
    child.on("error", onError);
    child.stdin.end();
    // Bounded teardown: the 2s graceful exit, then exactly one kill attempt
    // and at most 2s more to confirm the close. A close we cannot confirm
    // must never be claimed reaped.
    const confirmed = await new Promise<boolean>(finish => {
      const kill = setTimeout(() => { try { child.kill(); } catch { /* A refused kill leaves the close unconfirmed. */ } }, 2000);
      const bound = setTimeout(() => finish(false), 4000);
      closed.then(() => { clearTimeout(kill); clearTimeout(bound); finish(true); });
    });
    if (rpcFailure) {
      const final = nativeGuardFailure(diagnostics);
      rpcFailure.code = final.code;
      rpcFailure.details = final.details;
    }
    if (!confirmed) {
      // Invalidate the session and remove only our listeners. Node's stream
      // close handlers still account for the child process's stdio teardown.
      current.exited = true;
      current.rpc = () => Promise.reject(denied());
      cancelPendingRpc?.();
      child.removeListener("exit", lost);
      child.removeListener("error", lost);
      child.removeListener("close", onClose);
      child.stderr.removeListener("data", collectDiagnostics);
      child.stdout.on("error", onError);
      child.stderr.on("error", onError);
      for (const stream of [child.stdin, child.stdout, child.stderr]) {
        stream.destroy();
        (stream as { unref?: () => void }).unref?.();
      }
      child.unref?.();
      if (fulfilled) throw denied();
    }
  }
}

/** Delete by the opened object's identity, never a pathname check followed by unlink. */
export async function removeOwnedFile(path: string, identity: { dev: bigint | number; ino: bigint | number }, signal: AbortSignal, empty = false, directory = false): Promise<void> {
  await withPathGuard([{ path: dirname(path), leaf: false }], signal, async () => {
    await sessions.getStore()!.rpc({ command: "removeOwned", id: randomUUID(), path, dev: String(identity.dev), ino: String(identity.ino), empty, directory });
  });
}
export async function replaceOwnedFile(source: string, destination: string, identity: { dev: bigint; ino: bigint }, sha256: string, signal: AbortSignal, expectedDestinationHash?: string, beforeNativeReplace?: (destination: string) => void | Promise<void>): Promise<void> {
  const target=expectedDestinationHash===undefined?undefined:await lstat(destination,{bigint:true});
  const paths:GuardPath[]=[{path:dirname(source),leaf:false},{path:dirname(destination),leaf:false}];
  await withPathGuard(paths, signal, async () => {
    active(signal);
    // Catch edits since the capability read. Native verification repeats this
    // on one opened handle and denies in-place writes until the rename ends.
    // An external atomic save can still replace the destination pathname.
    if(target&&sha256Hex(await readBoundFile(destination,32*1024*1024))!==expectedDestinationHash)throw new HarnessError('PRECONDITION_FAILED','File changed before guarded replacement');
    active(signal);
    // Race regression coverage injects inside custody, immediately before native commit.
    await beforeNativeReplace?.(destination);
    active(signal);
    await sessions.getStore()!.rpc({ command: "replaceOwned", id: randomUUID(), source, destination, dev: String(identity.dev), ino: String(identity.ino), sha256, targetDev:target&&String(target.dev), targetIno:target&&String(target.ino), targetSha256:expectedDestinationHash });
  });
}

/** Request readOnly explicitly when the admitted bytes must stay unchanged through action. */
export async function withResourceGrant<T>(grant: ResourceGrant, dataDir: string, relativePath: string | undefined, write: boolean, signal: AbortSignal, action: (path: string) => Promise<T>, options?: { readOnly?: boolean }): Promise<T> {
  if (write && options?.readOnly === true) throw new HarnessError('CAPABILITY_DENIED', 'Read-only custody cannot authorize a write.');
  const path = await resolveGrant(grant, relativePath, write, dataDir);
  const readOnly = options?.readOnly === true || !write;
  const paths: GuardPath[] = [{ path: resolve(dataDir), leaf: false }, { path: dirname(projectMemoryDeletionLedgerPath(dataDir)), leaf: false }, { path, leaf: !write, ...(readOnly ? { readOnly: true } : {}) }];
  for (const child of PROTECTED_STORAGE_DIRECTORIES) {
    const protectedPath = join(dataDir, child);
    try { await lstat(protectedPath); paths.push({ path: protectedPath, leaf: false }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return withPathGuard(paths, signal, async () => {
    active(signal);
    const stable = await resolveGrant(grant, relativePath, write, dataDir);
    if (stable !== path) throw denied();
    // Re-check containment against the same grant root the first resolution used,
    // so a stored attachment stays readable only through its own conversation.
    assertNotStorage(stable, dataDir, await canonical(grant.path));
    return action(stable);
  });
}

/** A narrow byte-read API. The original logical path accompanies the bytes;
 * descriptor aliases never enter legacy resource callbacks, subprocess argv,
 * source names or provenance. This grants no write or execution authority. */
export async function readResourceGrant(grant: ResourceGrant, dataDir: string, relativePath: string | undefined, maxBytes: number, signal: AbortSignal): Promise<{ path: string; bytes: Buffer }> {
  active(signal);
  if (process.platform !== 'linux') return withResourceGrant(grant, dataDir, relativePath, false, signal,
    async path => ({ path, bytes: await readBoundFile(path, maxBytes) }));
  const path = await resolveGrant(grant, relativePath, false, dataDir);
  const source = await lstat(path, { bigint: true });
  if (!source.isFile() || source.isSymbolicLink() || source.nlink !== 1n) throw denied();
  const witnesses: LinuxReadWitness[] = [];
  const storageRoot = resolve(dataDir);
  for (const directory of [storageRoot, ...PROTECTED_STORAGE_DIRECTORIES.map(child => join(storageRoot, child))]) {
    try {
      const info = await lstat(directory, { bigint: true });
      if (!info.isDirectory() || info.isSymbolicLink()) throw denied();
      witnesses.push({ path: directory, dev: String(info.dev), ino: String(info.ino) });
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  const revalidate = async () => {
    active(signal);
    if (await resolveGrant(grant, relativePath, false, dataDir) !== path) throw denied();
    // Same canonical grant root as resolveGrant and withResourceGrant, so a
    // conversation's own uploaded attachment stays readable while every other
    // protected-storage path still fails closed.
    assertNotStorage(path, dataDir, await canonical(grant.path));
  };
  const bytes = await withLinuxBoundFileRead(path, signal, async descriptorPath => {
    await revalidate();
    const bytes = await readBoundFile(descriptorPath, maxBytes);
    await revalidate();
    return bytes;
  }, { identity: { dev: String(source.dev), ino: String(source.ino) }, witnesses });
  return { path, bytes };
}

/** A read-only ordinary-file capability, distinct from a pathname mutation
 * guard. Callers use the descriptor path supplied to their callback. */
export async function withBoundFileRead<T>(path: string, signal: AbortSignal, action: (descriptorPath: string) => Promise<T>, identity?: Pick<GuardEntry, 'dev' | 'ino'>): Promise<T> {
  if (process.platform === 'linux') return withLinuxBoundFileRead(path, signal, action, { identity });
  return withPathGuard([{ path, leaf: true, readOnly: true, ...identity }], signal, () => action(path));
}

/** Read and size validation use the same opened file; callers hold a descriptor
 * read scope or the existing namespace guard. */
export async function readBoundFile(path: string, maxBytes: number, identity?: Pick<GuardEntry, "dev" | "ino" | "size">): Promise<Buffer> {
  const bound = readLinuxBoundFile(path, maxBytes, identity);
  if (bound) return bound;
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1) throw denied();
    if (identity) {
      const exact = await file.stat({ bigint: true });
      if (String(exact.dev) !== identity.dev || String(exact.ino) !== identity.ino || exact.size !== BigInt(identity.size)) throw denied();
    }
    if (info.size > maxBytes) throw new HarnessError("RESOURCE_LIMIT", "Resource exceeds its byte limit");
    // Bound allocation even if another editor grows the already opened file.
    const bytes = Buffer.alloc(Math.min(info.size + 1, maxBytes + 1));
    let length = 0;
    while (length < bytes.length) { const part = await file.read(bytes, length, bytes.length - length, length); if (!part.bytesRead) break; length += part.bytesRead; }
    if (length > maxBytes || length > info.size) throw new HarnessError("RESOURCE_LIMIT", "Resource grew during read");
    const after = await file.stat();
    if (length !== info.size || after.nlink !== 1 || after.size !== info.size) throw denied();
    return bytes.subarray(0, length);
  } finally { await file.close(); }
}

/** Metadata import only: caller holds the captured source's read-only lease. */
export async function copyBoundGitMetadata(entry: GuardEntry, destination: string, signal: AbortSignal, created: (identity: {dev: bigint; ino: bigint}) => void): Promise<void> {
  active(signal);
  const source = await open(entry.path, 'r');
  try {
    const info = await source.stat({bigint:true});
    if (!info.isFile() || info.nlink !== 1n || String(info.dev) !== entry.dev || String(info.ino) !== entry.ino || info.size !== BigInt(entry.size)) throw denied();
    const target = await open(destination, 'wx', 0o600);
    try {
      const targetInfo = await target.stat({bigint:true});created(targetInfo);
      const buffer = Buffer.alloc(1024 * 1024);let offset = 0;
      while(offset < entry.size) {
        active(signal);const {bytesRead} = await source.read(buffer, 0, Math.min(buffer.length, entry.size-offset), offset);
        if(!bytesRead)throw denied();let written=0;
        while(written<bytesRead){const part=await target.write(buffer,written,bytesRead-written,offset+written);if(!part.bytesWritten)throw denied();written+=part.bytesWritten;}
        offset+=bytesRead;
      }
      const after=await source.stat({bigint:true});
      if(after.size!==info.size||after.nlink!==1n)throw denied();
    } finally {await target.close();}
  } finally {await source.close();}
}

import { spawn } from "node:child_process";
import { join } from "node:path";
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import { HarnessError } from "../contracts/index.ts";
export interface ProcessResult { status: "succeeded" | "failed" | "cancelled"; exitCode: number | null; signal: string | null; cancelled: boolean; timedOut: boolean; stdout: string; stderr: string; stdoutBytes?: Buffer; truncated: boolean; pid: number | undefined }
export function gitExecutable():string{
  const bundled=process.env.HARNESS_BUNDLED_GIT??fileURLToPath(new URL('../../.harness-tool-bundles/git/cmd/git.exe',import.meta.url));
  if(existsSync(bundled))return bundled;
  if(process.env.HARNESS_PACKAGED==='1')throw new HarnessError('CAPABILITY_DENIED','Bundled Git is missing from this installation.');
  return 'git';
}
export function processEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ["PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"]) if (process.env[name]) env[name] = process.env[name];
  return { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" };
}
export const PROCESS_INPUT_BYTE_LIMIT = 4 * 1024 * 1024;
export const PROCESS_DEFAULT_OUTPUT_BYTE_LIMIT = 256 * 1024;
export async function runProcess(command: string, args: string[], cwd: string, signal: AbortSignal, progress: (message: string) => void, timeoutMs = 120_000, environment:NodeJS.ProcessEnv={},outputLimit=PROCESS_DEFAULT_OUTPUT_BYTE_LIMIT, input?:string, rawStdout=false, windowsVerbatimArguments=false): Promise<ProcessResult> {
  if (input!==undefined&&Buffer.byteLength(input)>PROCESS_INPUT_BYTE_LIMIT) throw new HarnessError("RESOURCE_LIMIT", "Process input exceeds its byte limit");
  if (signal.aborted) throw new HarnessError("CANCELLED", "Operation cancelled before process start");
  return new Promise((resolve, reject) => {
    // codeql[js/command-line-injection] runProcess is the host's intentional general-purpose process launcher: callers pass exact commands by design. For hooks, the command is the operator's own device-level configuration stored in PROTECTED_STORAGE unreachable by agent file tools; executing it is the product feature, not injected input. shell:false, so no shell interpretation occurs.
    // codeql[js/shell-command-injection-from-environment] Same boundary: the executable path is operator-controlled configuration by design, launched without a shell.
    const child = spawn(command, args, { cwd, env: {...processEnvironment(),...environment}, shell: false, windowsHide: true, windowsVerbatimArguments, detached: process.platform !== "win32", stdio: [input===undefined?"ignore":"pipe", "pipe", "pipe"] });
    let truncated = false, cancelled = false, timedOut = false, settled = false;
    // Observability cannot interrupt process cleanup or replace its outcome.
    const report = (message: string) => { try { progress(message); } catch { /* Progress is best-effort. */ } };
    const capture = (stream: NodeJS.ReadableStream) => {
      let text = '', bytes = 0, full = false;
      const decoder = new StringDecoder('utf8');
      stream.on('data', (data: Buffer) => {
        if (full) return;
        const remaining = outputLimit - bytes;
        if (data.length > remaining) { truncated = true; full = true; data = data.subarray(0, remaining); }
        if (!data.length) return;
        bytes += data.length;
        text += decoder.write(data);
      });
      return () => full ? text : text + decoder.end();
    };
    const captureRaw = (stream: NodeJS.ReadableStream) => {
      const chunks: Buffer[] = [];
      let bytes = 0, full = false;
      stream.on('data', (chunk: Buffer) => {
        if (full) return;
        const remaining = outputLimit - bytes;
        const data = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        if (chunk.length > remaining) { truncated = true; full = true; }
        chunks.push(data); bytes += data.length;
      });
      return () => Buffer.concat(chunks);
    };
    const stdout = rawStdout ? captureRaw(child.stdout!) : capture(child.stdout!), stderr = capture(child.stderr!);
    if (input!==undefined) {
      child.stdin!.on("error", () => { /* Process exit supplies the command result. */ });
      child.stdin!.end(input);
    }
    let treeKill: Promise<void> | undefined;
    function stop() {
      if (!child.pid || settled || treeKill) return;
      report("Terminating process tree");
      if (process.platform === "win32") {
        const executable = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
        treeKill = new Promise(done => {
          const killer = spawn(executable, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, shell: false, stdio: "ignore" });
          let finished = false;
          const finish = (treeStopped: boolean) => {
            if (finished) return;
            finished = true;
            if (!treeStopped && child.exitCode === null && child.signalCode === null) {
              try { child.kill(); } catch { /* A late exit can already have retired the direct handle. */ }
            }
            done();
          };
          killer.once("error", () => finish(false));
          killer.once("close", code => finish(code === 0));
        });
      } else { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } treeKill = Promise.resolve(); }
    }
    const onAbort = () => { cancelled = true; stop(); };
    signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      if (settled || cancelled || signal.aborted) return;
      timedOut = true; stop();
    }, timeoutMs); timer.unref();
    const cleanup = () => { clearTimeout(timer); signal.removeEventListener("abort", onAbort); };
    child.once("spawn", () => { report(`Started ${command === process.execPath ? "node --test" : "git"} (PID ${child.pid})`); if (signal.aborted) onAbort(); });
    child.once("error", error => { if (settled) return; settled = true; cleanup(); reject(error); });
    child.once("close", async (exitCode, terminationSignal) => {
      if (settled) return;
      settled = true;
      cleanup(); await treeKill; report(`Process exited: ${exitCode ?? terminationSignal ?? "unknown"}`);
      const output = stdout();
      resolve({ status: cancelled ? "cancelled" : !timedOut && exitCode === 0 ? "succeeded" : "failed", exitCode, signal: terminationSignal, cancelled, timedOut, stdout: typeof output === 'string' ? output : '', stdoutBytes: typeof output === 'string' ? undefined : output, stderr: stderr(), truncated, pid: child.pid });
    });
  });
}

/** Opt-in raw stdout collection for callers that must compare exact bytes. */
export async function runProcessRaw(command: string, args: string[], cwd: string, signal: AbortSignal, progress: (message: string) => void, timeoutMs = 120_000, environment:NodeJS.ProcessEnv={},outputLimit=256*1024): Promise<ProcessResult> {
  return runProcess(command, args, cwd, signal, progress, timeoutMs, environment, outputLimit, undefined, true);
}

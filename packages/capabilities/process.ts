import { spawn } from "node:child_process";
import { join } from "node:path";
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import { HarnessError } from "../contracts/index.ts";
import type { LaunchedProcess } from "../core/project-verification.ts";
export interface ProcessResult { status: "succeeded" | "failed" | "cancelled"; exitCode: number | null; signal: string | null; cancelled: boolean; timedOut: boolean; stdout: string; stderr: string; stdoutBytes?: Buffer; truncated: boolean; pid: number | undefined; transferred?: boolean; transferWorkId?: string }
export interface ForegroundProcessTimeoutOffer {
  command: string; args: string[]; cwd: string; pid: number | undefined; startedAtMs: number;
  process: LaunchedProcess;
  settled(): boolean;
}
export type ForegroundProcessTimeoutDecision = { action: "terminate" } | { action: "continue"; workId?: string };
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
export const PROCESS_OUTPUT_EVENTS_BYTE_LIMIT = 512 * 1024;
export async function runProcess(command: string, args: string[], cwd: string, signal: AbortSignal, progress: (message: string) => void, timeoutMs = 120_000, environment:NodeJS.ProcessEnv={},outputLimit=PROCESS_DEFAULT_OUTPUT_BYTE_LIMIT, input?:string, foregroundTimeout?:(offer: ForegroundProcessTimeoutOffer)=>Promise<ForegroundProcessTimeoutDecision>, rawStdout=false, windowsVerbatimArguments=false): Promise<ProcessResult> {
  if (input!==undefined&&Buffer.byteLength(input)>PROCESS_INPUT_BYTE_LIMIT) throw new HarnessError("RESOURCE_LIMIT", "Process input exceeds its byte limit");
  if (signal.aborted) throw new HarnessError("CANCELLED", "Operation cancelled before process start");
  return new Promise((resolve, reject) => {
    // codeql[js/command-line-injection] runProcess is the host's intentional general-purpose process launcher: callers pass exact commands by design. For hooks, the command is the operator's own device-level configuration stored in PROTECTED_STORAGE unreachable by agent file tools; executing it is the product feature, not injected input. shell:false, so no shell interpretation occurs.
    // codeql[js/shell-command-injection-from-environment] Same boundary: the executable path is operator-controlled configuration by design, launched without a shell.
    const child = spawn(command, args, { cwd, env: {...processEnvironment(),...environment}, shell: false, windowsHide: true, windowsVerbatimArguments, detached: process.platform !== "win32", stdio: [input===undefined?"ignore":"pipe", "pipe", "pipe"] });
    const startedAtMs = Date.now();
    let truncated = false, cancelled = false, timedOut = false, explicitTermination = false, settled = false, transferred = false, transferWorkId: string | undefined;
    // Observability cannot interrupt process cleanup or replace its outcome.
    const report = (message: string) => { try { progress(message); } catch { /* Progress is best-effort. */ } };
    const outputEvents: { stream: 0 | 1; bytes: Uint8Array }[] = [];
    // Foreground text is a bounded head sample for the executor receipt, but
    // durable background custody needs the stream tail. Keep a rolling byte
    // window large enough for the coordinator's retained output window without
    // letting a noisy child grow host memory without bound.
    const outputEventsByteLimit = PROCESS_OUTPUT_EVENTS_BYTE_LIMIT;
    let outputEventsBytes = 0;
    const outputEventsStart: [number, number] = [0, 0];
    const stripOrphanedUtf8Continuations = () => {
      // Eviction can remove the leading bytes of a multibyte scalar while
      // leaving its continuation suffix. Drop that suffix as part of the same
      // loss instead of letting the decoder invent bytes at a wrong offset.
      for (const streamIndex of [0, 1] as const) {
        let stripping = true, index = 0;
        while (stripping && index < outputEvents.length) {
          const event = outputEvents[index]!;
          if (event.stream !== streamIndex) { index += 1; continue; }
          let dropped = 0;
          while (dropped < event.bytes.length && (event.bytes[dropped]! & 0xc0) === 0x80) dropped += 1;
          if (dropped) {
            event.bytes = event.bytes.subarray(dropped);
            outputEventsStart[streamIndex] += dropped;
            outputEventsBytes -= dropped;
          }
          if (!event.bytes.length) outputEvents.splice(index, 1);
          else { stripping = false; index += 1; }
        }
      }
    };
    const pushOutputEvent = (streamIndex: 0 | 1, data: Buffer) => {
      if (!data.length) return;
      outputEvents.push({ stream: streamIndex, bytes: new Uint8Array(data) });
      outputEventsBytes += data.length;
      let evicted = false;
      while (outputEventsBytes > outputEventsByteLimit && outputEvents.length) {
        evicted = true;
        const excess = outputEventsBytes - outputEventsByteLimit, first = outputEvents[0]!;
        if (first.bytes.length <= excess) {
          outputEventsBytes -= first.bytes.length;
          outputEventsStart[first.stream] += first.bytes.length;
          outputEvents.shift();
        } else {
          first.bytes = first.bytes.subarray(excess);
          outputEventsBytes = outputEventsByteLimit;
          outputEventsStart[first.stream] += excess;
        }
      }
      if (evicted) stripOrphanedUtf8Continuations();
    };
    const capture = (stream: NodeJS.ReadableStream, streamIndex: 0 | 1) => {
      let text = '', bytes = 0, full = false, finalized = false;
      const decoder = new StringDecoder('utf8');
      stream.on('data', (data: Buffer) => {
        pushOutputEvent(streamIndex, data);
        if (full || finalized) return;
        const remaining = outputLimit - bytes;
        if (data.length > remaining) { truncated = true; full = true; data = data.subarray(0, remaining); }
        if (!data.length) return;
        bytes += data.length;
        text += decoder.write(data);
      });
      return {
        current: () => text,
        final: () => {
          if (finalized) return text;
          finalized = true;
          if (!full) text += decoder.end();
          return text;
        },
      };
    };
    const captureRaw = (stream: NodeJS.ReadableStream) => {
      const chunks: Buffer[] = [];
      let bytes = 0, full = false;
      stream.on('data', (chunk: Buffer) => {
        pushOutputEvent(0, chunk);
        if (full) return;
        const remaining = outputLimit - bytes;
        const data = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        if (chunk.length > remaining) { truncated = true; full = true; }
        chunks.push(data); bytes += data.length;
      });
      return () => Buffer.concat(chunks);
    };
    const stdout = rawStdout ? captureRaw(child.stdout!) : capture(child.stdout!, 0), stderr = capture(child.stderr!, 1);
    if (input!==undefined) {
      child.stdin!.on("error", () => { /* Process exit supplies the command result. */ });
      child.stdin!.end(input);
    }
    let treeKill: Promise<void> | undefined;
    function stop() {
      if (!child.pid || (settled && !transferred) || treeKill) return;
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
    const exitWait = new Promise<{ exitCode: number | null; termination: 'NONE' | 'TIMEOUT' | 'CANCELLED' | 'SPAWN_ERROR' }>(resolveExit => {
      child.once('exit', exitCode => resolveExit({ exitCode, termination: cancelled || explicitTermination ? 'CANCELLED' : timedOut ? 'TIMEOUT' : 'NONE' }));
      child.once('error', () => resolveExit({ exitCode: null, termination: 'SPAWN_ERROR' }));
    });
    const closed = new Promise<void>(resolveClose => child.once('close', () => resolveClose()));
    const handle: LaunchedProcess = {
      pid: child.pid ?? 0,
      tree: async () => child.pid ? [child.pid] : [],
      wait: () => exitWait,
      terminate: async () => { explicitTermination = true; stop(); await treeKill; },
      log: async () => ({ text: (rawStdout ? '' : (stdout as {current():string}).current()) + stderr.current(), truncated }),
      stdioClosed: closed,
      outputEvents: async () => ({ start: outputEventsStart[0] + outputEventsStart[1], streamStart: [...outputEventsStart] as [number, number], events: outputEvents }),
    };
    const timer = setTimeout(() => {
      if (settled || cancelled || signal.aborted) return;
      if (!foregroundTimeout) { timedOut = true; stop(); return; }
      const offer: ForegroundProcessTimeoutOffer = { command, args: [...args], cwd, pid: child.pid, startedAtMs, process: handle, settled: () => settled || cancelled || signal.aborted || child.exitCode !== null || child.signalCode !== null };
      void Promise.resolve()
        .then(() => foregroundTimeout(offer))
        .then(decision => {
          if (settled) return;
          if (!cancelled && !signal.aborted && decision.action === 'continue' && !offer.settled() && child.pid) {
            settled = true; transferred = true; transferWorkId = decision.workId; clearTimeout(timer); signal.removeEventListener('abort', onAbort);
            resolve({ status: 'succeeded', exitCode: null, signal: null, cancelled: false, timedOut: true, stdout: rawStdout ? '' : (stdout as {current():string}).current(), stdoutBytes: rawStdout ? (stdout as () => Buffer)() : undefined, stderr: stderr.current(), truncated, pid: child.pid, transferred: true, ...(transferWorkId ? { transferWorkId } : {}) });
          } else {
            if (!cancelled && !signal.aborted) timedOut = true;
            stop();
          }
        })
        .catch(() => { if (!settled) { if (!cancelled && !signal.aborted) timedOut = true; stop(); } });
    }, timeoutMs); timer.unref();
    const cleanup = () => { clearTimeout(timer); signal.removeEventListener("abort", onAbort); };
    child.once("spawn", () => { report(`Started ${command === process.execPath ? "node --test" : "git"} (PID ${child.pid})`); if (signal.aborted) onAbort(); });
    child.once("error", error => { if (settled) return; settled = true; cleanup(); reject(error); });
    child.once("close", async (exitCode, terminationSignal) => {
      if (transferred || settled) return;
      settled = true;
      cleanup(); await treeKill; report(`Process exited: ${exitCode ?? terminationSignal ?? "unknown"}`);
      resolve({ status: cancelled ? "cancelled" : !timedOut && exitCode === 0 ? "succeeded" : "failed", exitCode, signal: terminationSignal, cancelled, timedOut, stdout: rawStdout ? '' : (stdout as {final():string}).final(), stdoutBytes: rawStdout ? (stdout as () => Buffer)() : undefined, stderr: stderr.final(), truncated, pid: child.pid });
    });
  });
}

/** Opt-in raw stdout collection for callers that must compare exact bytes. */
export async function runProcessRaw(command: string, args: string[], cwd: string, signal: AbortSignal, progress: (message: string) => void, timeoutMs = 120_000, environment:NodeJS.ProcessEnv={},outputLimit=256*1024): Promise<ProcessResult> {
  return runProcess(command, args, cwd, signal, progress, timeoutMs, environment, outputLimit, undefined, undefined, true);
}

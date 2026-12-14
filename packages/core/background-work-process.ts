import { execFile } from "node:child_process";
import { open } from "node:fs/promises";
import type { ProcessIdentityV1 } from "../contracts/background-work.ts";
import type { LaunchedProcess } from "./project-verification.ts";
import type { ExitReceipt } from "./background-work-state.ts";

const PROBE_MAX_BYTES = 64 * 1024;
const LINUX_PROC_STAT_LIMIT = 8 * 1024;

function runProbe(executable: string, args: readonly string[], timeoutMs: number): Promise<string | null> {
  return new Promise(resolve => {
    execFile(
      executable,
      [...args],
      { encoding: "utf8", timeout: timeoutMs, maxBuffer: PROBE_MAX_BYTES, windowsHide: true },
      (error, stdout) => {
        if (error) { resolve(null); return; }
        resolve(stdout);
      },
    );
  });
}

async function readLinuxProcText(path: string, limitBytes: number): Promise<string> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.allocUnsafe(limitBytes);
    let offset = 0;
    while (offset < limitBytes) {
      const { bytesRead } = await handle.read(buffer, offset, limitBytes - offset, null);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    return buffer.subarray(0, offset).toString("utf8");
  } finally {
    await handle.close();
  }
}

/** Exact creation identity: Linux uses /proc/<pid>/stat starttime (field 22);
 * Windows uses the instance creation time. Other platforms stay unproven so
 * reads/stops return UNKNOWN rather than signal a possibly reused PID. */
export async function captureCreationToken(pid: number, platform: string = process.platform): Promise<string | null> {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;
  if (platform === "linux") {
    try {
      const stat = await readLinuxProcText(`/proc/${pid}/stat`, LINUX_PROC_STAT_LIMIT);
      const rest = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
      return rest[19] ?? null;
    } catch { return null; }
  }
  if (platform === "win32") {
    try {
      // Win32 StartTime has 100ns resolution and is exposed through the OS's
      // process object. PID alone is never accepted; the ISO timestamp is the
      // creation token for exact PID+instance comparison.
      // Prefer the WMI command-line boundary because powershell.exe startup
      // can exceed the short launch-capture window on Server installations.
      const wmicOut = await runProbe("wmic.exe", ["process", "where", `processid=${pid}`, "get", "creationdate", "/format:list"], 1_500);
      const wmicToken = wmicOut !== null ? (wmicOut.match(/CreationDate=(\d{14}\.\d{6}[+-]\d{3})/)?.[1] ?? "") : "";
      if (wmicToken) return wmicToken;
      const psOut = await runProbe("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`], 5_000);
      const token = psOut !== null ? psOut.trim() : "";
      return /^\d{4}-\d{2}-\d{2}T/.test(token) ? token : null;
    } catch { return null; }
  }
  return null;
}

export async function verifyProcessIdentity(identity: ProcessIdentityV1, platform: string = process.platform): Promise<"MATCH" | "MISMATCH" | "GONE" | "UNPROVEN"> {
  if (!identity.creationToken) return "UNPROVEN";
  if (platform !== "linux" && platform !== "win32") return "UNPROVEN";
  const current = await captureCreationToken(identity.pid, platform);
  if (current === null) return "GONE";
  return current === identity.creationToken ? "MATCH" : "MISMATCH";
}

export interface CommandSession {
  workId: string;
  process: LaunchedProcess;
  launchControl: AbortController;
  identity: ProcessIdentityV1;
  output: string;
  /** Byte offset of the first retained byte in the original stream. */
  start: number;
  persistedBytes: number;
  lastPersistAt: number;
  exited: boolean;
  exitReceipt: ExitReceipt | null;
  stopOutcome: "CANCELLED" | "FAILED" | null;
  teardown: Promise<void> | null;
  /** One decoder per captured stream so multi-byte scalars split across
   * chunks are never replaced with U+FFFD. */
  decoders: TextDecoder[];
  outputCursor: number;
  streamCursor: [number, number];
  done: Promise<void>;
}

/** Bounds the retained window by BYTES on a scalar boundary; `start`
 * advances by the dropped byte count so cursors stay byte offsets. */
export function trimOutputWindow(session: Pick<CommandSession, "output" | "start">, limitBytes: number): void {
  const excess = Buffer.byteLength(session.output, "utf8") - limitBytes;
  if (excess <= 0) return;
  let chars = 0, dropped = 0;
  for (const ch of session.output) {
    dropped += Buffer.byteLength(ch, "utf8"); chars += ch.length;
    if (dropped >= excess) break;
  }
  session.output = session.output.slice(chars);
  session.start += dropped;
}

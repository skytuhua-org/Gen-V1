import { spawnSync } from "node:child_process";
import type { ProcessIdentityV1 } from "../contracts/background-work.ts";
import type { LaunchedProcess } from "./project-verification.ts";
import { readLinuxProcTextSync } from "./linux-proc-file.ts";
import type { ExitReceipt } from "./background-work-state.ts";

/** Exact creation identity: Linux uses /proc/<pid>/stat starttime (field 22);
 * Windows uses the instance creation time. Other platforms stay unproven so
 * reads/stops return UNKNOWN rather than signal a possibly reused PID. */
export function captureCreationToken(pid: number, platform: string = process.platform): string | null {
  if (platform === "linux") {
    try {
      const stat = readLinuxProcTextSync(`/proc/${pid}/stat`, 8 * 1024);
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
      const wmic = spawnSync("wmic.exe", ["process", "where", `processid=${pid}`, "get", "creationdate", "/format:list"], { encoding: "utf8", timeout: 1_500, windowsHide: true });
      const wmicToken = wmic.status === 0 ? (wmic.stdout.match(/CreationDate=(\d{14}\.\d{6}[+-]\d{3})/)?.[1] ?? "") : "";
      if (wmicToken) return wmicToken;
      const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`], { encoding: "utf8", timeout: 5_000, windowsHide: true });
      const token = result.status === 0 ? result.stdout.trim() : "";
      return /^\d{4}-\d{2}-\d{2}T/.test(token) ? token : null;
    } catch { return null; }
  }
  return null;
}

export function verifyProcessIdentity(identity: ProcessIdentityV1, platform: string = process.platform): "MATCH" | "MISMATCH" | "GONE" | "UNPROVEN" {
  if (!identity.creationToken) return "UNPROVEN";
  if (platform !== "linux" && platform !== "win32") return "UNPROVEN";
  const current = captureCreationToken(identity.pid, platform);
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

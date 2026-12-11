import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { open, readFile, stat, writeFile } from "node:fs/promises";
import { userInfo, hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { sha256Hex as sha256 } from "./hash.ts";
import { HarnessError } from "../contracts/index.ts";
import { Sha256Hex } from "../contracts/hashing.ts";
import type { LaunchedProcess } from "./project-verification.ts";
import type { OwnedCommandSpec } from "./background-work.ts";
import { stableJson } from "./security.ts";

export const WINDOWS_TASK_SCHEDULER_SUPERVISOR_ID = "windows-task-scheduler-v1";
const OUTPUT_READ_BYTES = 1024 * 1024;
const ACTIVE_STATUS_STALE_MS = 5_000;

export type { ServiceJobMetadataV1 } from "./background-work-state.ts";
import type { ServiceJobMetadataV1 } from "./background-work-state.ts";

export interface WindowsTaskSchedulerSupervisorOptions {
  jobsRoot: string;
  schtasksPath?: string;
  expectedSchtasksSha256?: string;
  nodeExecutable?: string;
  workerScript?: string;
  userIdentity?: string;
}

const positiveSafeInteger = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const isoTimestamp = z.string().datetime();
const workerTerminationSchema = z.enum(["NONE", "TIMEOUT", "CANCELLED", "SPAWN_ERROR"]);
const workerStatusIdentity = {
  specDigest: Sha256Hex,
  workerPid: positiveSafeInteger,
  childPid: positiveSafeInteger.nullable(),
  updatedAt: isoTimestamp,
  stopAcknowledged: z.boolean(),
};
export const windowsTaskSchedulerWorkerStatusSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("prepared"), ...workerStatusIdentity, startedAt: isoTimestamp.nullable() }),
  z.strictObject({ state: z.literal("running"), ...workerStatusIdentity, startedAt: isoTimestamp }),
  z.strictObject({ state: z.literal("stopping"), ...workerStatusIdentity, startedAt: isoTimestamp }),
  z.strictObject({ state: z.literal("finishing"), ...workerStatusIdentity, startedAt: isoTimestamp }),
  z.strictObject({
    state: z.literal("exited"), ...workerStatusIdentity, startedAt: isoTimestamp.nullable(),
    exitCode: z.number().int().min(0).max(4294967295).nullable(), termination: workerTerminationSchema,
  }),
]);
export const windowsTaskSchedulerExitReceiptSchema = z.strictObject({
  specDigest: Sha256Hex,
  workerPid: positiveSafeInteger,
  childPid: positiveSafeInteger.nullable(),
  exitCode: z.number().int().min(0).max(4294967295).nullable(),
  signal: z.string().max(64).nullable(),
  termination: workerTerminationSchema,
  observedAt: isoTimestamp,
  stopAcknowledged: z.boolean(),
  outputError: z.string().max(4096).optional(),
  error: z.string().max(4096).optional(),
  teardownConfirmed: z.boolean().optional(),
  teardownExitCode: z.number().int().min(0).max(4294967295).nullable().optional(),
  teardownSignal: z.string().max(64).nullable().optional(),
  teardownError: z.string().max(4096).optional(),
});
type WorkerStatus = z.infer<typeof windowsTaskSchedulerWorkerStatusSchema>;
type WorkerExitReceipt = z.infer<typeof windowsTaskSchedulerExitReceiptSchema>;
const serviceSpecTeardownSchema = z.object({ teardown: z.object({ timeoutMs: positiveSafeInteger.optional() }).optional() });

const iso = () => new Date().toISOString();
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const quoteArg = (value: string) => `"${value.replaceAll('"', '\\"')}"`;
const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");

function renameReplacing(temporary: string, path: string): void {
  let lastError: unknown;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try { renameSync(temporary, path); return; } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
    }
  }
  throw lastError;
}

function writeJsonFile(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  // Keep the prior destination until replacement; transient Windows sharing
  // violations are retried rather than creating a missing-status window.
  renameReplacing(temporary, path);
}

async function readJson<Schema extends z.ZodTypeAny>(path: string, schema: Schema): Promise<z.infer<Schema> | null> {
  try {
    const parsed = schema.safeParse(JSON.parse(await readFile(path, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}

async function readTail(path: string, maxBytes = OUTPUT_READ_BYTES): Promise<{ start: number; bytes: Buffer }> {
  try {
    const info = await stat(path);
    const start = Math.max(0, info.size - maxBytes);
    const handle = await open(path, "r");
    try {
      const bytes = Buffer.alloc(info.size - start);
      if (!bytes.length) return { start, bytes };
      let offset = 0;
      while (offset < bytes.length) {
        const count = (await handle.read(bytes, offset, bytes.length - offset, start + offset)).bytesRead;
        if (!count) break;
        offset += count;
      }
      return { start, bytes: bytes.subarray(0, offset) };
    } finally { await handle.close(); }
  } catch { return { start: 0, bytes: Buffer.alloc(0) }; }
}

export class WindowsTaskSchedulerSupervisor {
  readonly adapterId = WINDOWS_TASK_SCHEDULER_SUPERVISOR_ID;
  readonly proven: boolean;
  private readonly jobsRoot: string;
  private readonly schtasksPath: string;
  private readonly nodeExecutable: string;
  private readonly workerScript: string;
  private readonly userIdentity: string | null;

  constructor(options: WindowsTaskSchedulerSupervisorOptions) {
    this.jobsRoot = options.jobsRoot;
    this.schtasksPath = options.schtasksPath ?? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "schtasks.exe");
    this.nodeExecutable = options.nodeExecutable ?? process.execPath;
    this.workerScript = options.workerScript ?? fileURLToPath(new URL("./windows-service-worker.mjs", import.meta.url));
    const currentUser = userInfo().username, domain = process.env.USERDOMAIN ?? hostname();
    this.userIdentity = options.userIdentity ?? (process.platform === "win32" && currentUser ? domain + "\\" + currentUser : null);
    this.proven = process.platform === "win32" && existsSync(this.schtasksPath)
      && (!options.expectedSchtasksSha256 || sha256(readFileSync(this.schtasksPath)) === options.expectedSchtasksSha256.toLowerCase());
  }

  private jobName(workId: string): string {
    return `GenV1-M10-${sha256(workId).slice(0, 32)}`;
  }

  private runSchtasks(args: string[], timeoutMs = 10_000): { ok: boolean; stdout: string; stderr: string; status: number | null } {
    const result = spawnSync(this.schtasksPath, args, { encoding: "utf8", windowsHide: true, timeout: timeoutMs });
    return { ok: result.status === 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "", status: result.status };
  }

  private runAbandonedTeardown(spec: OwnedCommandSpec): void {
    const teardown = spec.teardown;
    if (!teardown) return;
    try {
      spawnSync(teardown.executable, teardown.argv, {
        cwd: teardown.cwd,
        env: { ...process.env, ...(teardown.environment ?? {}) },
        shell: false,
        windowsHide: true,
        timeout: Math.max(1, Math.min(teardown.timeoutMs ?? 30_000, 120_000)),
        stdio: "ignore",
      });
    } catch { /* The original admission failure remains authoritative; orphan sweep is the fallback evidence boundary. */ }
  }

  private async waitForStatus(job: ServiceJobMetadataV1, states: readonly string[], timeoutMs: number): Promise<WorkerStatus | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const status = await this.status(job);
      if (status?.state && states.includes(status.state)) return status;
      await sleep(100);
    }
    return null;
  }

  private paths(job: ServiceJobMetadataV1) {
    const directory = join(this.jobsRoot, job.jobName);
    return {
      directory,
      specPath: join(directory, "spec.json"),
      xmlPath: join(directory, "task.xml"),
      workerPath: join(directory, "windows-service-worker.mjs"),
      statusPath: join(directory, "status.json"),
      receiptPath: join(directory, "exit-receipt.json"),
      stopPath: join(directory, "stop-request"),
      stdoutPath: join(directory, "stdout.bin"),
      stderrPath: join(directory, "stderr.bin"),
    };
  }

  async status(job: ServiceJobMetadataV1): Promise<WorkerStatus | null> {
    const status = await readJson(this.paths(job).statusPath, windowsTaskSchedulerWorkerStatusSchema);
    if (!status || status.specDigest !== job.specDigest) return null;
    if (status.state !== "exited") {
      const updatedAtMs = Date.parse(status.updatedAt);
      if (!Number.isFinite(updatedAtMs) || Date.now() - updatedAtMs > ACTIVE_STATUS_STALE_MS) return null;
    }
    return status;
  }

  async launch(input: {
    workId: string; spec: OwnedCommandSpec; deadlineMs: number;
    onJobRegistered?: (job: ServiceJobMetadataV1) => void;
    assertCurrent?: () => void;
  }): Promise<{ job: ServiceJobMetadataV1; process: LaunchedProcess }> {
    if (!this.proven) throw new HarnessError("HOLD_SUPERVISOR", "The approved Windows Task Scheduler identity is unavailable.");
    const jobName = this.jobName(input.workId);
    const registeredAt = iso();
    const provisional: ServiceJobMetadataV1 = { adapterId: this.adapterId, jobName, specDigest: "", registeredAt };
    const paths = this.paths(provisional);
    mkdirSync(this.jobsRoot, { recursive: true });
    try { mkdirSync(paths.directory); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        this.runAbandonedTeardown(input.spec);
        throw new HarnessError("DUPLICATE_COMMAND", "A service job directory already owns this deterministic job identity.");
      }
      this.runAbandonedTeardown(input.spec);
      throw error;
    }
    const workerBytes = readFileSync(this.workerScript);
    writeFileSync(paths.workerPath, workerBytes);
    const spec = {
      schemaVersion: 1,
      nodeExecutableSha256: sha256(readFileSync(this.nodeExecutable)),
      workerScriptSha256: sha256(workerBytes),
      executable: input.spec.executable,
      argv: input.spec.argv,
      cwd: input.spec.cwd,
      environment: input.spec.environment ?? {},
      ...(input.spec.teardown ? { teardown: input.spec.teardown } : {}),
      deadlineMs: input.deadlineMs,
      statusPath: paths.statusPath,
      receiptPath: paths.receiptPath,
      stopPath: paths.stopPath,
      stdoutPath: paths.stdoutPath,
      stderrPath: paths.stderrPath,
    };
    const specDigest = sha256(stableJson(spec));
    const fullSpec = { ...spec, specDigest };
    const existing = this.runSchtasks(["/Query", "/TN", jobName], 5_000);
    if (existing.ok) {
      // This process created the still-empty directory above, so removing that
      // empty directory is safe; a pre-existing task is never overwritten.
      rmSync(paths.directory, { recursive: true, force: true });
      this.runAbandonedTeardown(input.spec);
      throw new HarnessError("DUPLICATE_COMMAND", "A Task Scheduler job already owns this deterministic job identity.");
    }
    writeJsonFile(paths.specPath, fullSpec);
    const job: ServiceJobMetadataV1 = { ...provisional, specDigest, registeredAt: iso() };
    if (!this.userIdentity) {
      this.runAbandonedTeardown(input.spec);
      throw new HarnessError("SUPERVISOR_ADMISSION_FAILED", "The exact local service account identity is unavailable.");
    }
    const action = `${quoteArg(paths.workerPath)} --bootstrap ${quoteArg(paths.specPath)}`;
    const taskXml = `<?xml version="1.0" encoding="UTF-16"?>\n<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">\n  <RegistrationInfo><Author>Gen-V1 M10 service supervisor</Author><Description>Exact owned background service job ${escapeXml(jobName)}</Description></RegistrationInfo>\n  <Principals><Principal id="Author"><UserId>${escapeXml(this.userIdentity)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>\n  <Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><AllowHardTerminate>true</AllowHardTerminate><StartWhenAvailable>false</StartWhenAvailable><RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable><AllowStartOnDemand>true</AllowStartOnDemand><Enabled>true</Enabled><Hidden>false</Hidden><RunOnlyIfIdle>false</RunOnlyIfIdle><WakeToRun>false</WakeToRun><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><Priority>7</Priority></Settings>\n  <Actions Context="Author"><Exec><Command>${escapeXml(this.nodeExecutable)}</Command><Arguments>${escapeXml(action)}</Arguments></Exec></Actions>\n</Task>\n`;
    writeFileSync(paths.xmlPath, `\ufeff${taskXml}`, "utf16le");
    // The durable owner records the exact job mapping before the external
    // scheduler publication boundary. A cancellation or store failure here
    // must prevent registration rather than create an unrecoverable task.
    try {
      input.onJobRegistered?.(job);
      input.assertCurrent?.();
    } catch (error) {
      this.runAbandonedTeardown(input.spec);
      throw error;
    }
    // XML principal InteractiveToken is the least-privilege same-user mode an
    // unprivileged account may register. Service custody is therefore bounded
    // by the owner's interactive Windows logon session; logoff is UNKNOWN.
    const created = this.runSchtasks(["/Create", "/TN", jobName, "/XML", paths.xmlPath]);
    if (!created.ok) {
      this.runAbandonedTeardown(input.spec);
      throw new HarnessError("SUPERVISOR_ADMISSION_FAILED", `Task Scheduler registration failed: ${created.stderr || created.stdout || `exit ${created.status}`}`);
    }
    let runAttempted = false;
    try {
      input.assertCurrent?.();
      runAttempted = true;
      const run = this.runSchtasks(["/Run", "/TN", jobName]);
      if (!run.ok) throw new HarnessError("CLEANUP_FAILED", `Task Scheduler start outcome is uncertain: ${run.stderr || run.stdout || `exit ${run.status}`}`);
      const started = await this.waitForStatus(job, ["running", "stopping", "finishing", "exited"], 10_000);
      if (!started) throw new HarnessError("CLEANUP_FAILED", "Task Scheduler accepted the job but the owned worker did not acknowledge start.");
      return { job, process: this.processFacade(job, started) };
    } catch (error) {
      // A detached worker may already have read the immutable spec even when
      // startup acknowledgment was lost. Retain the exact stop custody file
      // until that worker proves terminal reconciliation; deleting the job
      // directory earlier would remove the only fail-closed control channel.
      let stopWriteError: NodeJS.ErrnoException | null = null;
      try { writeFileSync(paths.stopPath, `${iso()}
`, { flag: "wx" }); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") stopWriteError = error as NodeJS.ErrnoException;
      }
      // Even when stop custody cannot be written, still remove the replay-capable
      // registration and reconcile any already-terminal worker. The outcome then
      // remains CLEANUP_FAILED rather than a filesystem error with a live task.
      const terminal = runAttempted ? await this.waitForStatus(job, ["exited"], 2_000) : null;
      this.runSchtasks(["/End", "/TN", jobName], 5_000);
      const deleted = this.runSchtasks(["/Delete", "/TN", jobName, "/F"], 5_000);
      const absent = !this.runSchtasks(["/Query", "/TN", jobName], 5_000).ok;
      // Once scheduler publication outcome is uncertain the worker may also
      // run teardown. The backend plan is idempotent; running it here as best
      // effort is safer than leaving copied payload/environment staging when
      // the worker never acknowledged start.
      this.runAbandonedTeardown(input.spec);
      if (!deleted.ok && !absent)
        throw new HarnessError("CLEANUP_FAILED", `Task Scheduler launch admission changed, but its registration could not be removed: ${deleted.stderr || deleted.stdout || `exit ${deleted.status}`}`);
      if (runAttempted && !terminal)
        throw new HarnessError("CLEANUP_FAILED", `Task Scheduler launch admission changed before exact worker custody; worker termination is unproven${stopWriteError ? ` and stop custody could not be written: ${stopWriteError.message}` : "; the stop request and job custody directory were retained"}.`);
      try { rmSync(paths.directory, { recursive: true, force: true }); } catch { /* handled by the existence check below */ }
      if (existsSync(paths.directory))
        throw new HarnessError("CLEANUP_FAILED", "Task Scheduler launch admission changed, but its local job custody directory could not be removed.");
      throw error;
    }
  }

  async reconnect(job: ServiceJobMetadataV1): Promise<LaunchedProcess | null> {
    if (!this.proven || job.adapterId !== this.adapterId) return null;
    const paths = this.paths(job);
    try {
      const raw = await readFile(paths.specPath);
      const parsed = JSON.parse(raw.toString("utf8")) as { specDigest?: string };
      const specDigest = typeof parsed.specDigest === "string" ? parsed.specDigest : null;
      const { specDigest: _omit, ...unsigned } = parsed as Record<string, unknown> & { specDigest?: string };
      void _omit;
      if (!specDigest || specDigest !== job.specDigest || sha256(stableJson(unsigned)) !== job.specDigest) return null;
      const runtime = parsed as { nodeExecutableSha256?: unknown; workerScriptSha256?: unknown };
      if (typeof runtime.nodeExecutableSha256 !== "string" || typeof runtime.workerScriptSha256 !== "string") return null;
      if (sha256(readFileSync(this.nodeExecutable)) !== runtime.nodeExecutableSha256 || sha256(readFileSync(paths.workerPath)) !== runtime.workerScriptSha256) return null;
    } catch { return null; }
    const queried = this.runSchtasks(["/Query", "/TN", job.jobName], 5_000);
    const status = await this.status(job);
    if (!status || (!queried.ok && status.state !== "exited")) return null;
    return this.processFacade(job, status);
  }

  async unregister(job: ServiceJobMetadataV1): Promise<boolean> {
    if (job.adapterId !== this.adapterId) return false;
    const status = await this.status(job);
    if (!status || status.state !== "exited") return false;
    const deleted = this.runSchtasks(["/Delete", "/TN", job.jobName, "/F"], 5_000);
    return deleted.ok || !this.runSchtasks(["/Query", "/TN", job.jobName], 5_000).ok;
  }

  private processFacade(job: ServiceJobMetadataV1, initialStatus: WorkerStatus | null): LaunchedProcess {
    const paths = this.paths(job);
    let cursor: [number, number] = [0, 0];
    let cachedStatus = initialStatus;
    const status = async () => {
      cachedStatus = await this.status(job) ?? cachedStatus;
      return cachedStatus;
    };
    const wait = async () => {
      for (;;) {
        const current = await status();
        if (current?.state === "exited") {
          const receipt: WorkerExitReceipt | null = await readJson(paths.receiptPath, windowsTaskSchedulerExitReceiptSchema);
          // The worker writes the receipt before the terminal status. A terminal
          // status without that same-worker exact receipt is corrupt evidence, not success.
          if (!receipt || receipt.specDigest !== job.specDigest || receipt.workerPid !== current.workerPid || receipt.childPid !== current.childPid) {
            throw new HarnessError("VERIFICATION_BACKEND_FAILED", "The service worker terminal receipt is missing or malformed.");
          }
          if (receipt.teardownConfirmed === false)
            throw new HarnessError("CLEANUP_FAILED", `The backend-owned service teardown was not confirmed${receipt.teardownError ? `: ${receipt.teardownError}` : "."}`);
          return { exitCode: receipt.exitCode, termination: receipt.termination };
        }
        await sleep(100);
      }
    };
    let closed: Promise<void> | null = null;
    const instance = `${initialStatus?.workerPid ?? 0}:${initialStatus?.startedAt ?? "unstarted"}`;
    return {
      pid: initialStatus?.workerPid ?? 0,
      identityToken: `windows-task-scheduler:${job.jobName}:${job.specDigest}:${instance}`,
      tree: async () => {
        const current = await status();
        return [current?.workerPid ?? 0, typeof current?.childPid === "number" ? current.childPid : 0].filter(pid => pid > 0);
      },
      wait,
      terminate: async () => {
        await writeFile(paths.stopPath, `${iso()}\n`, { flag: "wx" }).catch(error => {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        });
        let terminal = await this.waitForStatus(job, ["exited"], 5_000);
        if (!terminal) {
          const current = await this.status(job);
          const spec = await readJson(paths.specPath, serviceSpecTeardownSchema);
          if (current?.state === "finishing" && spec?.teardown) {
            const teardownMs = Math.max(1, Math.min(spec.teardown.timeoutMs ?? 30_000, 120_000));
            terminal = await this.waitForStatus(job, ["exited"], teardownMs + 2_000);
          }
        }
        if (!terminal) {
          this.runSchtasks(["/End", "/TN", job.jobName], 5_000);
          terminal = await this.waitForStatus(job, ["exited"], 5_000);
        }
        if (!terminal) throw new HarnessError("CLEANUP_FAILED", "The service worker did not acknowledge stop within the bounded wait.");
      },
      log: async () => {
        const [stdout, stderr] = await Promise.all([readTail(paths.stdoutPath), readTail(paths.stderrPath)]);
        return { text: stdout.bytes.toString("utf8") + stderr.bytes.toString("utf8"), truncated: stdout.start > 0 || stderr.start > 0 };
      },
      // Lazily start the close observer: constructing/reconnecting a facade
      // must not itself pin the host event loop with a repeating status timer.
      get stdioClosed() {
        closed ??= wait().then(() => undefined);
        void closed.catch(() => {});
        return closed;
      },
      outputEvents: async () => {
        const [stdout, stderr] = await Promise.all([readTail(paths.stdoutPath), readTail(paths.stderrPath)]);
        const events: { stream: 0 | 1; bytes: Uint8Array }[] = [];
        const streamStart: [number, number] = [stdout.start, stderr.start];
        for (const [streamIndex, stream] of [[0, stdout], [1, stderr]] as const) {
          const end = stream.start + stream.bytes.length;
          if (end > cursor[streamIndex]) {
            let offset = Math.max(0, cursor[streamIndex] - stream.start);
            // A retained tail can begin in the middle of a UTF-8 scalar. Drop
            // orphaned continuation bytes as part of the same loss; do not
            // invent replacement characters at a false boundary.
            if (stream.start > 0) while (offset < stream.bytes.length && (stream.bytes[offset]! & 0xc0) === 0x80) offset += 1;
            streamStart[streamIndex] = stream.start + offset;
            if (offset < stream.bytes.length) events.push({ stream: streamIndex, bytes: new Uint8Array(stream.bytes.subarray(offset)) });
            cursor[streamIndex] = end;
          }
        }
        return { start: streamStart[0] + streamStart[1], streamStart, events };
      },
    };
  }
}

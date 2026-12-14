import { stat } from "node:fs/promises";
import { HarnessError, type Thread } from "../contracts/index.ts";
import type { LaunchedProcess } from "./project-verification.ts";
import { canonicalRootIdentity, type RootIdentity } from "./project-trust.ts";
import { canonical } from "./security.ts";
import type { Store } from "../storage/store.ts";
import { waitForBackgroundDrain } from "./durable-wakeups.ts";
import {
  BACKGROUND_HOLD_REASONS, BACKGROUND_SCHEDULER_LIMITS,
  type BackgroundOutcome, type BackgroundOutputPublisherV1,
  type M10FlagKey, type ProcessIdentityV1,
} from "../contracts/background-work.ts";
import type { BackgroundWorkRecord, ExitReceipt, ServiceJobMetadataV1 } from "./background-work-state.ts";
import { storedExitReceipt, storedOutput, storedWork } from "./background-work-state.ts";
import type { ExecutionGateDecision, OwnedCommandSpec, ServiceSupervisorAdapter } from "./background-work-execution.ts";
import { captureCreationToken, trimOutputWindow, verifyProcessIdentity, type CommandSession } from "./background-work-process.ts";

const iso = (ms: number) => new Date(ms).toISOString();

export interface BackgroundProcessLifecycleOptions {
  store: Store;
  now: () => number;
  isEnabled: (key: M10FlagKey) => boolean;
  currentThread: (threadId: string) => Thread | null;
  draining: () => boolean;
  executionGate?: (request: { profileId: string; spec: OwnedCommandSpec }) => Promise<ExecutionGateDecision>;
  serviceSupervisor?: ServiceSupervisorAdapter | null;
  publishOutput?: BackgroundOutputPublisherV1;
  requireWork(workId: string): BackgroundWorkRecord;
  transition(work: BackgroundWorkRecord, state: BackgroundWorkRecord["state"], patch?: Partial<BackgroundWorkRecord>, note?: string): BackgroundWorkRecord;
  markUnknown(workId: string, reason: string): BackgroundWorkRecord;
  revalidateOwner(work: BackgroundWorkRecord): { ok: true } | { ok: false; blockedReason: string };
}

/** Owns supervised command launch/adoption, output-window custody, stop/exit
 * receipts, and final-output publication. The coordinator remains the public
 * authority boundary; this module owns only process lifecycle mechanics. */
export class BackgroundWorkProcessLifecycle {
  readonly sessions = new Map<string, CommandSession>();
  private readonly outputPublished = new Set<string>();
  private readonly starting = new Map<string, Promise<BackgroundWorkRecord>>();

  constructor(private readonly options: BackgroundProcessLifecycleOptions) {}

  async startCommand(workId: string): Promise<BackgroundWorkRecord> {
    const work = this.options.requireWork(workId);
    if (work.kind !== "COMMAND" || !work.command) throw new HarnessError("INVALID_INPUT", "This work is not an owned command.");
    if (work.lifetime === "APPROVED_SERVICE" && (!this.options.isEnabled("jobs.serviceLifetimeV1") || !this.options.serviceSupervisor?.proven)) throw new HarnessError("BACKGROUND_DISABLED", "Only RUN-lifetime commands are supported without an enabled proven supervisor.");
    if (!this.options.executionGate) {
      return this.options.store.internal("background.work.blocked", null, () => this.options.transition(this.options.requireWork(workId), "BLOCKED", { blockedReason: BACKGROUND_HOLD_REASONS.executionProfile })) as BackgroundWorkRecord;
    }
    const owner = this.options.revalidateOwner(work);
    if (!owner.ok) {
      return this.options.store.internal("background.work.blocked", null, () => this.options.transition(this.options.requireWork(workId), "BLOCKED", { blockedReason: owner.blockedReason })) as BackgroundWorkRecord;
    }
    // A second start while a launch is in flight awaits the same admission:
    // the caller receives the first launch's outcome, so a scheduled firing
    // sees RUNNING rather than a spurious still-QUEUED record.
    const inFlight = this.starting.get(workId);
    if (inFlight) return inFlight;
    const launch = this.launchAfterGate(work);
    this.starting.set(workId, launch);
    try {
      return await launch;
    } finally {
      if (this.starting.get(workId) === launch) this.starting.delete(workId);
    }
  }

  private async launchAfterGate(work: BackgroundWorkRecord): Promise<BackgroundWorkRecord> {
    const workId = work.workId;
    const profileId = work.profileId ?? "trusted-host";
    const decision = await this.options.executionGate!({ profileId, spec: work.command! });
    if (!decision.allowed) {
      return this.options.store.internal("background.work.blocked", null, () => this.options.transition(this.options.requireWork(workId), "BLOCKED", { blockedReason: decision.reason || BACKGROUND_HOLD_REASONS.executionProfile })) as BackgroundWorkRecord;
    }
    const current = this.options.requireWork(workId);
    if (current.state === "SETTLED" || current.state === "UNKNOWN" || this.options.draining()) return current;
    if (current.state === "RUNNING") {
      if (this.sessions.has(workId)) return current;
      // RUNNING without an owned supervised session is an orphan risk:
      // quarantine instead of spawning a second unowned process.
      this.options.markUnknown(workId, "RUNNING without an owned session cannot be restarted blindly.");
      return this.options.requireWork(workId);
    }
    // Work paused for a human does not launch until the answer lands; the
    // parked schedule is released by respondHumanStep's auto-resume.
    if (current.state === "WAITING_HUMAN") return current;
    // Custody may have drifted while the execution gate was pending.
    const drifted = this.options.revalidateOwner(current);
    if (!drifted.ok) {
      return this.options.store.internal("background.work.blocked", null, () => this.options.transition(current, "BLOCKED", { blockedReason: drifted.blockedReason })) as BackgroundWorkRecord;
    }
    return this.launch(workId, decision);
  }

  private async launch(workId: string, admission: Extract<ExecutionGateDecision, { allowed: true }>): Promise<BackgroundWorkRecord> {
    const work = this.options.requireWork(workId), spec = work.command!;
    const backend = admission.backend;
    const admissionRecord = (serviceJob?: ServiceJobMetadataV1): NonNullable<BackgroundWorkRecord["launchAdmission"]> => ({
      backendId: backend.backendId,
      backendConfigurationDigest: backend.configurationDigest ?? null,
      platformProofRef: backend.proof?.platformProofRef ?? null,
      profileId: admission.launch.profileId,
      profileVersion: admission.launch.profileVersion,
      executableSha256: admission.launch.executableSha256,
      argv: [...admission.launch.argv],
      cwd: admission.launch.cwd,
      readRoots: [...admission.launch.readRoots],
      writeRoots: [...admission.launch.writeRoots],
      networkPolicy: admission.launch.networkPolicy.mode === "none" ? { mode: "none" } : { mode: "allowlist", origins: [...admission.launch.networkPolicy.origins] },
      secretRefs: [...admission.launch.secretRefs],
      admittedAt: iso(this.options.now()),
      ...(serviceJob ? { serviceJob } : {}),
    });
    if (work.lifetime === "APPROVED_SERVICE") {
      if (!this.options.serviceSupervisor?.proven) {
        return this.options.store.internal("background.work.blocked", null, () => this.options.transition(work, "BLOCKED", { blockedReason: BACKGROUND_HOLD_REASONS.supervisor })) as BackgroundWorkRecord;
      }
      if (typeof backend.prepareServiceLaunch !== "function") {
        return this.options.store.internal("background.work.blocked", null, () => this.options.transition(work, "BLOCKED", { blockedReason: BACKGROUND_HOLD_REASONS.supervisor, error: "The admitted backend does not expose an approved durable service execution plan." })) as BackgroundWorkRecord;
      }
      const launchControl = new AbortController();
      const assertCurrent = () => {
        const current = storedWork(this.options.store, workId);
        if (!current || current.state === "SETTLED" || current.state === "UNKNOWN" || this.options.draining())
          throw new HarnessError("CANCELLED", "The background admission changed before service publication.");
        // Backend approval is revalidated at the scheduler publication fences
        // as well as during plan preparation; approval lapse must never race
        // into a new durable service registration or explicit start.
        (backend as { assertCurrent?: () => void }).assertCurrent?.();
      };
      try {
        const serviceSpec = await backend.prepareServiceLaunch({
          ...admission.launch,
          workId,
          environment: Object.freeze({ ...(spec.environment ?? {}) }),
          timeoutMs: Math.max(1_000, work.deadlineMs - this.options.now()),
          assertCurrent,
        });
        let registeredAdmission: NonNullable<BackgroundWorkRecord["launchAdmission"]> | null = null;
        const service = await this.options.serviceSupervisor.launch({
          workId,
          spec: serviceSpec,
          deadlineMs: work.deadlineMs,
          assertCurrent,
          onJobRegistered: job => {
            registeredAdmission = admissionRecord(job);
            this.options.store.internal("background.servicejob.registered", null, () => {
              const current = this.options.requireWork(workId);
              if (current.state === "SETTLED" || current.state === "UNKNOWN" || this.options.draining())
                throw new HarnessError("CANCELLED", "The background admission changed before service publication.");
              this.options.transition(current, current.state, { launchAdmission: registeredAdmission! }, "The exact service job mapping is durable before external publication.");
            });
          },
        });
        return this.attachCommandProcess(workId, service.process, launchControl, registeredAdmission ?? admissionRecord(service.job));
      } catch (error) {
        if (error instanceof HarnessError && error.code === "CANCELLED") return this.options.requireWork(workId);
        const uncertain = error instanceof HarnessError && error.code === "CLEANUP_FAILED";
        return this.options.store.internal(uncertain ? "background.work.unknown" : "background.work.failed", null, () => this.options.transition(this.options.requireWork(workId), uncertain ? "UNKNOWN" : "SETTLED", uncertain ? { error: error instanceof Error ? error.message : String(error) } : { outcome: "FAILED", settledAtMs: this.options.now(), error: error instanceof Error ? error.message : String(error) })) as BackgroundWorkRecord;
      }
    }
    if (typeof backend.launchObserved !== "function") {
      return this.options.store.internal("background.work.blocked", null, () => this.options.transition(work, "BLOCKED", { blockedReason: BACKGROUND_HOLD_REASONS.executionProfile, error: "The admitted backend exposes no observed launch custody." })) as BackgroundWorkRecord;
    }
    const launchControl = new AbortController();
    let processHandle: LaunchedProcess;
    try {
      const rootPaths = [...new Set([spec.cwd, ...admission.launch.readRoots, ...admission.launch.writeRoots])];
      const rootIdentities: RootIdentity[] = [];
      for (const root of rootPaths) rootIdentities.push(await canonicalRootIdentity(root));
      const executablePath = await canonical(admission.launch.executable);
      const executableInfo = await stat(executablePath, { bigint: true });
      if (!executableInfo.isFile()) throw new HarnessError("INVALID_RESOURCE", "The admitted executable is not a regular file.");
      processHandle = await backend.launchObserved({
        ...admission.launch,
        environment: Object.freeze({ ...(spec.environment ?? {}) }),
        timeoutMs: Math.max(1_000, work.deadlineMs - this.options.now()),
        rootIdentities,
        executableIdentity: { dev: String(executableInfo.dev), ino: String(executableInfo.ino) },
        signal: launchControl.signal,
        assertCurrent: () => {
          const current = storedWork(this.options.store, workId);
          if (!current || current.state === "SETTLED" || current.state === "UNKNOWN" || current.state === "BLOCKED" || this.options.draining())
            throw new HarnessError("CANCELLED", "The background admission changed before native launch.");
        },
      });
    } catch (error) {
      // A cancel/admission lapse already owns the record state; never overwrite
      // settled/unknown/blocked custody with a stale launch failure. This matches
      // the approved-service launch path exactly.
      if (error instanceof HarnessError && error.code === "CANCELLED") return this.options.requireWork(workId);
      const uncertain = error instanceof HarnessError && error.code === "CLEANUP_FAILED";
      return this.options.store.internal(uncertain ? "background.work.unknown" : "background.work.failed", null, () => this.options.transition(this.options.requireWork(workId), uncertain ? "UNKNOWN" : "SETTLED", uncertain ? { error: error instanceof Error ? error.message : String(error) } : { outcome: "FAILED", settledAtMs: this.options.now(), error: error instanceof Error ? error.message : String(error) })) as BackgroundWorkRecord;
    }
    return this.attachCommandProcess(workId, processHandle, launchControl, admissionRecord());
  }

  /** Attach an already-owned native process without spawning or replaying it.
   * Used by backend launches and by the foreground-timeout handoff. */
  async attachCommandProcess(workId: string, processHandle: LaunchedProcess, launchControl: AbortController, launchAdmission: NonNullable<BackgroundWorkRecord["launchAdmission"]>): Promise<BackgroundWorkRecord> {
    if (!Number.isSafeInteger(processHandle.pid) || processHandle.pid <= 0) {
      try { await processHandle.terminate(); } catch { /* teardown failure remains below */ }
      return this.options.store.internal("background.work.unknown", null, () => this.options.transition(this.options.requireWork(workId), "UNKNOWN", { error: "The backend did not return positive owned-process identity." })) as BackgroundWorkRecord;
    }
    const beforeAttach = this.options.requireWork(workId);
    const serviceReconnect = beforeAttach.state === "RUNNING" && beforeAttach.lifetime === "APPROVED_SERVICE"
      && beforeAttach.launchAdmission?.serviceJob?.jobName === launchAdmission.serviceJob?.jobName
      && beforeAttach.launchAdmission?.serviceJob?.specDigest === launchAdmission.serviceJob?.specDigest;
    if (beforeAttach.state === "SETTLED" || beforeAttach.state === "UNKNOWN" || (beforeAttach.state === "RUNNING" && !serviceReconnect) || this.options.draining() || this.sessions.has(workId)) {
      let teardownFailure: string | null = null;
      try { await processHandle.terminate(); } catch (error) { teardownFailure = error instanceof Error ? error.message : String(error); }
      if (!teardownFailure && launchAdmission.serviceJob && this.options.serviceSupervisor?.unregister) {
        try {
          if (!(await this.options.serviceSupervisor.unregister(launchAdmission.serviceJob))) teardownFailure = "The unadopted service task registration could not be removed.";
        } catch (error) { teardownFailure = error instanceof Error ? error.message : String(error); }
      }
      if (teardownFailure) return this.options.markUnknown(workId, teardownFailure);
      return this.options.requireWork(workId);
    }
    const identity: ProcessIdentityV1 = {
      pid: processHandle.pid,
      creationToken: processHandle.identityToken ?? await captureCreationToken(processHandle.pid),
      platform: process.platform,
      capturedAt: iso(this.options.now()),
    };
    let exited = false;
    const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
    const session: CommandSession = {
      workId, process: processHandle, launchControl, identity, output: "", start: 0, persistedBytes: 0, lastPersistAt: 0, exited: false, exitReceipt: null, stopOutcome: null, teardown: null,
      decoders: [new TextDecoder("utf-8", { ignoreBOM: true }), new TextDecoder("utf-8", { ignoreBOM: true })],
      outputCursor: 0,
      streamCursor: [0, 0],
      done: Promise.resolve(),
    };
    const deadlineTimer = setTimeout(() => {
      // deadlineMs is part of the approved execution budget. Adoption must
      // enforce it even though the backend never launched this original child.
      session.stopOutcome ??= "FAILED";
      session.teardown ??= session.process.terminate();
      void session.teardown.catch(() => {
        try { this.options.markUnknown(workId, "Deadline teardown was requested but not confirmed."); } catch { /* A closed host store leaves the durable pre-close state as evidence. */ }
      });
    }, Math.min(Math.max(1, this.options.requireWork(workId).deadlineMs - this.options.now()), 2_147_483_647));
    deadlineTimer.unref?.();
    const collectOutput = async (force: boolean, flush = false) => {
      let changed = false;
      if (processHandle.outputEvents) {
        const observed = await processHandle.outputEvents();
        let lostBeforeConsumption = 0;
        for (const streamIndex of [0, 1] as const) {
          const streamStart = observed.streamStart[streamIndex];
          if (streamStart > session.streamCursor[streamIndex]) {
            lostBeforeConsumption += streamStart - session.streamCursor[streamIndex];
            session.streamCursor[streamIndex] = streamStart;
            session.decoders[streamIndex] = new TextDecoder("utf-8", { ignoreBOM: true });
          }
        }
        if (lostBeforeConsumption) {
          // A plain output string cannot represent a hole in the middle of a
          // retained buffer. Drop the older prefix as well so `start` remains
          // the exact original-stream byte offset of a contiguous suffix.
          session.output = "";
          session.outputCursor += lostBeforeConsumption;
          session.start = session.outputCursor;
          changed = true;
        }
        const positions: [number, number] = [observed.streamStart[0], observed.streamStart[1]];
        for (const event of observed.events) {
          const stream = event.stream, eventStart = positions[stream], end = eventStart + event.bytes.length, cursor = session.streamCursor[stream];
          if (end > cursor) {
            const offset = Math.max(0, cursor - eventStart), bytes = event.bytes.subarray(offset);
            session.output += session.decoders[stream]!.decode(Buffer.from(bytes), { stream: true });
            session.outputCursor += end - Math.max(cursor, eventStart);
            session.streamCursor[stream] = end;
            changed = true;
          }
          positions[stream] = end;
        }
        if (flush) for (const decoder of session.decoders) {
          const tail = decoder.decode();
          if (tail) { session.output += tail; changed = true; }
        }
        if (changed) trimOutputWindow(session, BACKGROUND_SCHEDULER_LIMITS.outputWindowBytes);
      } else {
        const log = await processHandle.log();
        if (log.text !== session.output) {
          session.output = log.text;
          changed = true;
          trimOutputWindow(session, BACKGROUND_SCHEDULER_LIMITS.outputWindowBytes);
        }
        if (log.truncated && session.output.length === 0) {
          session.output = "";
          changed = true;
        }
      }
      if ((changed || force) && admissionPublished) this.persistOutput(session, force);
    };
    let releaseMonitoring!: () => void;
    let admissionPublished = false;
    const monitoringGate = new Promise<void>(resolve => { releaseMonitoring = resolve; });
    const polling = (async () => {
      await monitoringGate;
      while (!exited) {
        await pause(250);
        try { await collectOutput(false); } catch { /* final collection decides */ }
      }
    })();
    void polling.catch(() => {});
    session.done = (async () => {
      try {
        await monitoringGate;
        let terminal: Awaited<ReturnType<LaunchedProcess["wait"]>> | null = null;
        let failure: unknown = null;
        try { terminal = await processHandle.wait(); }
        catch (error) { failure = error; }
        if (session.stopOutcome && session.teardown) {
          try { await session.teardown; }
          catch (error) { failure ??= error; }
        }
        exited = true;
        session.exited = true;
        try { await collectOutput(true); } catch (error) { failure ??= error; }
        await polling.catch(() => {});
        const exitCode = terminal?.exitCode ?? null;
        session.exitReceipt = { pid: identity.pid, creationToken: identity.creationToken, exitCode, signal: null, observedAt: iso(this.options.now()) };
        let serviceTeardownFailure: string | null = null;
        if (admissionPublished && !failure && terminal && launchAdmission.serviceJob && this.options.serviceSupervisor?.unregister) {
          try {
            if (!(await this.options.serviceSupervisor.unregister(launchAdmission.serviceJob))) serviceTeardownFailure = "The service process exited, but its replay-capable task registration could not be removed.";
          } catch (error) {
            serviceTeardownFailure = error instanceof Error ? error.message : String(error);
          }
        }
        if (admissionPublished) {
          this.options.store.internal("background.command.exited", null, () => {
            this.options.store.put("backgroundExitReceipt", workId, null, session.exitReceipt);
            this.options.store.put("backgroundOutput", workId, null, { workId, output: session.output, start: session.start, updatedAt: iso(this.options.now()) });
            const current = storedWork(this.options.store, workId);
            if (!current || current.state === "SETTLED" || current.state === "UNKNOWN") return;
            if (failure || serviceTeardownFailure) {
              this.options.transition(current, "UNKNOWN", { error: serviceTeardownFailure ?? (failure instanceof Error ? failure.message : String(failure)) });
              return;
            }
            // The exact backend-owned wait receipt is direct process evidence even
            // when a short-lived process exits before an OS creation-token query.
            if (current.processIdentity && current.processIdentity.pid === identity.pid && current.processIdentity.creationToken === identity.creationToken) {
              const outcome: BackgroundOutcome = terminal?.termination === "TIMEOUT" || terminal?.termination === "SPAWN_ERROR" ? "FAILED" : terminal?.termination === "NONE" ? (exitCode === 0 ? "SUCCEEDED" : "FAILED") : terminal?.termination === "CANCELLED" ? (session.stopOutcome ?? "CANCELLED") : session.stopOutcome ?? (exitCode === 0 ? "SUCCEEDED" : "FAILED");
              this.options.transition(current, "SETTLED", { outcome, settledAtMs: this.options.now(), error: outcome === "SUCCEEDED" ? null : outcome === "CANCELLED" ? "Cancelled before exit." : `Exited with code ${exitCode ?? "null"}${terminal?.termination && terminal.termination !== "NONE" ? ` (${terminal.termination})` : ""}` });
            } else {
              this.options.transition(current, "UNKNOWN", { error: "Exit receipt identity does not match the admitted process." });
            }
          });
          // Process exit and output close are distinct custody events. A child may
          // inherit stdout and produce a tail after the root exit; the canonical
          // digest is published only after that stream-close boundary.
          if (!failure && processHandle.stdioClosed) await processHandle.stdioClosed;
          if (!failure) {
            try { await collectOutput(true, true); } catch (error) { failure = error; }
            this.options.store.internal("background.command.output.closed", null, () => {
              this.options.store.put("backgroundOutput", workId, null, { workId, output: session.output, start: session.start, updatedAt: iso(this.options.now()) });
            });
          }
          await this.publishFinalOutput(workId);
        }
      } finally {
        // A slow-draining superseded session must never clear the custody of a
        // newer session registered for the same work after a launch retry.
        if (this.sessions.get(workId) === session) this.sessions.delete(workId);
        clearTimeout(deadlineTimer);
      }
    })();
    void session.done.catch(() => {
      if (admissionPublished) {
        try { this.options.markUnknown(workId, "Background command exit bookkeeping failed."); } catch { /* A closed host store leaves the durable pre-close state as evidence. */ }
      }
      process.emitWarning("Background command exit bookkeeping failed.", { code: "BACKGROUND_EXIT_BOOKKEEPING_FAILED" });
    });
    this.sessions.set(workId, session);
    try {
      const started = this.options.store.internal("background.command.started", null, () => {
        const current = this.options.requireWork(workId);
        this.options.store.put("backgroundOutput", workId, null, { workId, output: "", start: 0, updatedAt: iso(this.options.now()) });
        return this.options.transition({ ...current, launchAdmission }, "RUNNING", { processIdentity: identity, startedAtMs: this.options.now(), leaseGeneration: current.leaseGeneration + 1, leaseExpiresAtMs: this.options.now() + BACKGROUND_SCHEDULER_LIMITS.leaseMs });
      }) as BackgroundWorkRecord;
      admissionPublished = true;
      // The durable admission and exact identity are published before any exit
      // receipt can transition the row. A fast service exit is then a normal
      // RUNNING -> SETTLED transition, never a race that loses launch custody.
      releaseMonitoring();
      return started;
    } catch (startupError) {
      releaseMonitoring();
      let teardownFailed = false;
      try { await processHandle.terminate(); }
      catch { teardownFailed = true; }
      if (launchAdmission.serviceJob && !serviceReconnect && this.options.serviceSupervisor?.unregister) {
        try {
          if (!(await this.options.serviceSupervisor.unregister(launchAdmission.serviceJob))) teardownFailed = true;
        } catch { teardownFailed = true; }
      }
      try { await waitForBackgroundDrain(session.done, BACKGROUND_SCHEDULER_LIMITS.shutdownDrainMs); } catch { /* The exit-bookkeeping rejection is recorded by the monitor observer. */ }
      if (!session.exited) teardownFailed = true;
      if (this.sessions.get(workId) === session) this.sessions.delete(workId);
      clearTimeout(deadlineTimer);
      if (teardownFailed) {
        try { this.options.markUnknown(workId, "Process teardown could not be confirmed after startup registration failed."); } catch { /* Preserve the original startup failure when the store is unavailable. */ }
      }
      throw startupError;
    }
  }

  /** Adopt a still-running foreground process into an already admitted work
   * record. This never spawns or replays the command; the caller must prove
   * the handle is the original approved child and supply its admission metadata. */
  async adoptCommandProcess(workId: string, processHandle: LaunchedProcess, launchAdmission: NonNullable<BackgroundWorkRecord["launchAdmission"]>): Promise<BackgroundWorkRecord> {
    const work = this.options.requireWork(workId);
    if (this.options.draining()) throw new HarnessError("HOST_CLOSING", "Gen is closing. Saved work is retained.");
    if (!work.command) throw new HarnessError("INVALID_INPUT", "Only command work can adopt a process.");
    if (work.state !== "QUEUED" && work.state !== "BLOCKED") throw new HarnessError("INVALID_INPUT", "Only pending command work can adopt a foreground process.");
    if (launchAdmission.profileId !== work.profileId || launchAdmission.cwd !== work.command.cwd || launchAdmission.argv.length !== work.command.argv.length || launchAdmission.argv.some((arg, index) => arg !== work.command!.argv[index]))
      throw new HarnessError("CAPABILITY_DENIED", "Foreground transfer metadata does not match the admitted command.");
    if (this.sessions.has(workId)) throw new HarnessError("DUPLICATE_COMMAND", "This work already has an owned process.");
    const verdict = this.options.revalidateOwner(work);
    if (!verdict.ok) throw new HarnessError("CAPABILITY_DENIED", `Foreground transfer is unavailable: ${verdict.blockedReason}`);
    return this.attachCommandProcess(workId, processHandle, new AbortController(), launchAdmission);
  }

  private persistOutput(session: CommandSession, force: boolean): void {
    const stamp = this.options.now();
    if (!force && stamp - session.lastPersistAt < 250) return;
    session.lastPersistAt = stamp;
    session.persistedBytes = Buffer.byteLength(session.output, "utf8");
    this.options.store.internal("background.command.output", null, () => {
      this.options.store.put("backgroundOutput", session.workId, null, { workId: session.workId, output: session.output, start: session.start, updatedAt: iso(stamp) });
    });
  }

  /** Historical output read for the owning UI. `cursor` is a byte offset in
   * the original stream; `start` is the byte offset of the retained window. */
  readOutput(workId: string, threadId: string, cursor = 0): { workId: string; output: string; start: number; cursor: number; exited: boolean; exitCode: number | null; truncated: boolean } {
    const work = this.options.requireWork(workId);
    if (work.owner.threadId !== threadId) throw new HarnessError("CAPABILITY_DENIED", "Output belongs to another task.");
    const thread = this.options.currentThread(threadId);
    if (!thread || this.options.store.get("archivedThread", threadId)) throw new HarnessError("NOT_FOUND", "The owning task is unavailable.");
    const session = this.sessions.get(workId);
    // Live work revalidates the full admission binding (run, epoch, scope,
    // account, authority). A settled read is historical evidence and only
    // requires owner-identity continuity: the same thread still exists under
    // the same scope and account even if a newer run or epoch has started.
    if (session || work.state !== "SETTLED") {
      const verdict = this.options.revalidateOwner(work);
      if (!verdict.ok) throw new HarnessError("CAPABILITY_DENIED", `Output is unavailable: ${verdict.blockedReason}`);
    } else if ((thread.projectId ?? null) !== work.owner.projectId || (thread.workspaceId ?? null) !== work.owner.workspaceId || (thread.accountId ?? null) !== work.owner.accountBinding) {
      throw new HarnessError("CAPABILITY_DENIED", "Output is unavailable: owner scope or account drifted.");
    }
    const stored = storedOutput(this.options.store, workId) ?? { output: "", start: 0 };
    const output = session ? session.output : stored.output, start = session ? session.start : stored.start;
    const receipt = storedExitReceipt(this.options.store, workId);
    const bytes = Buffer.from(output, "utf8");
    const offset = Math.max(0, Math.min(cursor - start, bytes.length));
    return {
      workId, output: bytes.subarray(offset).toString("utf8"), start, cursor: start + bytes.length,
      exited: session ? session.exited : work.state === "SETTLED" || receipt !== null,
      exitCode: receipt?.exitCode ?? null, truncated: cursor < start,
    };
  }

  /** D03: PID plus creation identity must match before stop. Without identity
   * proof the work becomes UNKNOWN and no signal is sent to a reused PID. */
  async stopCommand(workId: string, stopOutcome: "CANCELLED" | "FAILED" = "CANCELLED"): Promise<{ stopped: boolean; state: BackgroundWorkRecord["state"] }> {
    const work = this.options.requireWork(workId), session = this.sessions.get(workId);
    if (work.state === "SETTLED") return { stopped: true, state: work.state };
    if (!session) {
      if (work.state === "RUNNING") this.options.markUnknown(workId, "No owned session is attached to this host.");
      return { stopped: false, state: this.options.requireWork(workId).state };
    }
    if (session.exited) { const current = this.options.requireWork(workId); return { stopped: current.state === "SETTLED", state: current.state }; }
    const identity = work.processIdentity ?? session.identity;
    // A backend-owned immutable instance token binds terminate() more strongly
    // than a host PID. Ordinary host processes still require a live
    // PID+creation-token match before any stop attempt.
    const backendOwned = identity.creationToken?.startsWith("windows-container:") === true || identity.creationToken?.startsWith("windows-appcontainer:") === true || identity.creationToken?.startsWith("windows-task-scheduler:") === true;
    if (!backendOwned) {
      const verdict = await verifyProcessIdentity(identity);
      if (verdict !== "MATCH") {
        this.options.store.internal("background.command.identity", null, () => {
          const current = this.options.requireWork(workId);
          if (current.state !== "SETTLED") this.options.transition(current, "UNKNOWN", { error: verdict === "MISMATCH" ? "PID was reused; the owned process identity no longer matches." : verdict === "GONE" ? "The process vanished without an exit receipt." : "Process identity is unproven on this platform." });
        });
        return { stopped: false, state: "UNKNOWN" };
      }
    }
    try {
      session.stopOutcome = stopOutcome;
      session.teardown = session.process.terminate();
      await session.teardown;
    } catch {
      this.options.markUnknown(workId, "Backend teardown was requested but not confirmed.");
      return { stopped: false, state: "UNKNOWN" };
    }
    await waitForBackgroundDrain(session.done, BACKGROUND_SCHEDULER_LIMITS.shutdownDrainMs);
    const after = this.options.requireWork(workId);
    if (!session.exited) {
      this.options.markUnknown(workId, "Teardown was not acknowledged within the bounded wait.");
      return { stopped: false, state: "UNKNOWN" };
    }
    return { stopped: after.state === "SETTLED", state: after.state };
  }

  /** S03: after host loss a RUN-lifetime command is UNKNOWN until an exact
   * owned-process exit/teardown receipt resolves it. No survival promise. */
  resolveProcessExit(workId: string, receipt: ExitReceipt): BackgroundWorkRecord {
    const next = this.options.store.internal("background.command.reconciled", null, () => {
      const work = this.options.requireWork(workId);
      if (work.state !== "UNKNOWN") throw new HarnessError("INVALID_INPUT", "Only uncertain work can be reconciled.");
      const identity = work.processIdentity;
      if (!identity || identity.pid !== receipt.pid || identity.creationToken === null || identity.creationToken !== receipt.creationToken)
        throw new HarnessError("RECONCILIATION_REQUIRED", "The exit receipt does not prove the exact owned process.");
      this.options.store.put("backgroundExitReceipt", workId, null, receipt);
      const outcome: BackgroundOutcome = receipt.exitCode === 0 ? "SUCCEEDED" : "FAILED";
      return this.options.transition(work, "SETTLED", { outcome, settledAtMs: this.options.now() });
    }) as BackgroundWorkRecord;
    // No canonical handle here: the exit receipt proves termination, not
    // stream close — the retained snapshot may predate the final tail, so a
    // minted digest could not cover it. The drawer still reads the retained
    // evidence via readOutput's owner-continuity path.
    return next;
  }

  /** T03 (#2014): publishes the finalized retained window into canonical M04
   * custody exactly once, after stream close. The minted handle lands on the
   * work record's outputRef; legacy bw-result:
   * rows are no longer minted and never become canonical records. */
  async publishFinalOutput(workId: string): Promise<void> {
    if (!this.options.publishOutput || this.outputPublished.has(workId)) return;
    this.outputPublished.add(workId);
    try {
      const work = storedWork(this.options.store, workId);
      const stored = storedOutput(this.options.store, workId);
      const bytes = stored ? Buffer.from(stored.output, "utf8") : Buffer.alloc(0);
      if (!work || work.state !== "SETTLED" || !bytes.length) { this.outputPublished.delete(workId); return; }
      const handle = await this.options.publishOutput({ workId, owner: work.owner, effectId: work.effectId ?? null, bytes, startByte: stored?.start ?? 0, omittedBytes: stored?.start ?? 0 });
      if (handle) this.options.store.internal("background.output.published", null, () => {
        const current = this.options.requireWork(workId);
        this.options.store.put("backgroundWork", workId, current.owner.threadId, { ...current, outputRef: handle.handle });
      });
    } catch { this.outputPublished.delete(workId); }
  }
}

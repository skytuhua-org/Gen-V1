import { HarnessError, type HostCommand } from "../contracts/index.ts";
import { BACKGROUND_SCHEDULER_LIMITS, type M10FlagKey } from "../contracts/background-work.ts";
import type { Store } from "../storage/store.ts";
import type { LaunchedProcess } from "./project-verification.ts";
import { canonical } from "./security.ts";
import { waitForBackgroundDrain, type DurableWakeupScheduler } from "./durable-wakeups.ts";
import type { BackgroundWorkRecord } from "./background-work-state.ts";
import { storedExitReceipt, storedWakeup, storedWork, storedWorks } from "./background-work-state.ts";
import type { CommandSession } from "./background-work-process.ts";
import type { ExecutionGateDecision, OwnedCommandSpec, ServiceSupervisorAdapter } from "./background-work-execution.ts";

export interface BackgroundWorkRecoveryOperations {
  readonly store: Store;
  readonly scheduler: DurableWakeupScheduler;
  readonly now: () => number;
  readonly isEnabled: (key: M10FlagKey) => boolean;
  readonly executionGate?: (request: { profileId: string; spec: OwnedCommandSpec }) => Promise<ExecutionGateDecision>;
  readonly serviceSupervisor?: ServiceSupervisorAdapter | null;
  readonly sessions: Map<string, CommandSession>;
  readonly idleControls: Map<string, AbortController>;
  readonly executorWork: Set<Promise<unknown>>;
  readonly transition: (work: BackgroundWorkRecord, state: BackgroundWorkRecord["state"], patch?: Partial<BackgroundWorkRecord>, note?: string) => BackgroundWorkRecord;
  readonly markUnknown: (workId: string, reason: string) => BackgroundWorkRecord;
  readonly revalidateOwner: (work: BackgroundWorkRecord) => { ok: true } | { ok: false; blockedReason: string };
  readonly attachCommandProcess: (workId: string, processHandle: LaunchedProcess, launchControl: AbortController, launchAdmission: NonNullable<BackgroundWorkRecord["launchAdmission"]>) => Promise<BackgroundWorkRecord>;
  readonly stopCommand: (workId: string, stopOutcome?: "CANCELLED" | "FAILED") => Promise<{ stopped: boolean; state: BackgroundWorkRecord["state"] }>;
  readonly beginDrain: () => void;
  readonly onPaused?: () => void;
}

/** Compare service root authority, not its legacy string spelling. New
 * admissions already store canonical roots; canonicalizing them again is
 * stable, while unavailable roots fail closed. */
async function canonicalServiceRoots(roots: readonly string[] | undefined): Promise<string[] | null> {
  if (!roots) return null;
  try { return await Promise.all(roots.map(root => canonical(root))); }
  catch { return null; }
}

async function recoverServiceProcesses(ops: BackgroundWorkRecoveryOperations): Promise<void> {
  const available = ops.isEnabled("jobs.serviceLifetimeV1") && ops.serviceSupervisor?.proven === true;
  if (!available) {
    for (const work of storedWorks(ops.store))
      if (work.state === "RUNNING" && work.kind === "COMMAND" && work.lifetime === "APPROVED_SERVICE" && work.launchAdmission?.serviceJob && !storedExitReceipt(ops.store, work.workId))
        ops.markUnknown(work.workId, "The enabled proven service supervisor is unavailable after restart.");
    return;
  }
  for (const work of storedWorks(ops.store)) {
    const serviceJob = work.launchAdmission?.serviceJob;
    if (work.state !== "RUNNING" || work.kind !== "COMMAND" || work.lifetime !== "APPROVED_SERVICE" || !serviceJob || storedExitReceipt(ops.store, work.workId) || ops.sessions.has(work.workId)) continue;
    try {
      const owner = ops.revalidateOwner(work);
      if (!owner.ok) {
        ops.markUnknown(work.workId, `The service owner can no longer be revalidated (${owner.blockedReason}).`);
        continue;
      }
      if (!ops.executionGate || !work.command) {
        ops.markUnknown(work.workId, "The service execution policy is unavailable after restart.");
        continue;
      }
      const decision = await ops.executionGate({ profileId: work.profileId ?? "trusted-host", spec: work.command });
      const admitted = work.launchAdmission;
      const [decisionReadRoots, decisionWriteRoots, admittedReadRoots, admittedWriteRoots] = decision.allowed && admitted
        ? await Promise.all([
          canonicalServiceRoots(decision.launch.readRoots),
          canonicalServiceRoots(decision.launch.writeRoots),
          canonicalServiceRoots(admitted.readRoots),
          canonicalServiceRoots(admitted.writeRoots),
        ])
        : [null, null, null, null];
      const sameLaunch = decision.allowed && admitted
        && decision.backend.backendId === admitted.backendId
        && (decision.backend.configurationDigest ?? null) === admitted.backendConfigurationDigest
        && (decision.backend.proof?.platformProofRef ?? null) === admitted.platformProofRef
        && decision.launch.profileId === admitted.profileId
        && decision.launch.profileVersion === admitted.profileVersion
        && decision.launch.executableSha256 === admitted.executableSha256
        && decision.launch.cwd === admitted.cwd
        && JSON.stringify(decision.launch.argv) === JSON.stringify(admitted.argv)
        && decisionReadRoots !== null && JSON.stringify(decisionReadRoots) === JSON.stringify(admittedReadRoots)
        && decisionWriteRoots !== null && JSON.stringify(decisionWriteRoots) === JSON.stringify(admittedWriteRoots)
        && JSON.stringify(decision.launch.networkPolicy) === JSON.stringify(admitted.networkPolicy)
        && JSON.stringify(decision.launch.secretRefs) === JSON.stringify(admitted.secretRefs)
        && typeof decision.backend.prepareServiceLaunch === "function";
      if (!sameLaunch) {
        ops.markUnknown(work.workId, decision.allowed ? "The service execution proof or approved launch changed while the host was away." : `The service execution policy no longer admits the work (${decision.reason}).`);
        continue;
      }
      const processHandle = await ops.serviceSupervisor.reconnect(serviceJob);
      if (!processHandle) {
        ops.markUnknown(work.workId, "The approved supervisor could not prove the exact service job after restart.");
        continue;
      }
      if (!work.launchAdmission) throw new HarnessError("BACKGROUND_STORE_INVALID", "Service work lacks its launch admission.");
      if (!work.processIdentity?.creationToken || processHandle.identityToken !== work.processIdentity.creationToken) {
        ops.markUnknown(work.workId, "The supervisor job instance changed while the host was away; no replay or foreign control is allowed.");
        continue;
      }
      await ops.attachCommandProcess(work.workId, processHandle, new AbortController(), work.launchAdmission);
    } catch (error) {
      ops.markUnknown(work.workId, error instanceof Error ? error.message : String(error));
    }
  }
}

export function recoverBackgroundWork(ops: BackgroundWorkRecoveryOperations): void {
  ops.scheduler.recover();
  ops.store.internal("background.work.recovered", null, () => {
    for (const work of storedWorks(ops.store)) {
      if (work.state === "QUEUED" && work.kind === "COMMAND" && work.lifetime === "APPROVED_SERVICE" && work.launchAdmission?.serviceJob) {
        // The exact job mapping is durable before publication. If the host
        // disappeared before process custody reached RUNNING, whether the
        // service actually started is uncertain; never replay or control it.
        ops.transition(work, "UNKNOWN", { error: "The host interrupted service launch after registration but before exact process custody was recorded." });
      } else if (work.state === "QUEUED" && work.kind === "COMMAND" && work.effectId?.startsWith("operation:")) {
        // A foreground handoff may commit its durable work row and then lose
        // the host before the original child is adopted. That row is proof
        // of interruption, never permission to spawn a replacement.
        ops.transition(work, "UNKNOWN", { error: "The host interrupted foreground transfer before process custody was recorded." });
      } else if (work.state === "RUNNING" && work.kind === "COMMAND" && work.lifetime !== "APPROVED_SERVICE" && !storedExitReceipt(ops.store, work.workId)) {
        // Host loss: no survival promise. The exact owned-process receipt
        // alone can resolve this uncertainty.
        ops.transition(work, "UNKNOWN", { error: "The host restarted before an exit receipt was observed." });
      } else if (work.state === "RUNNING" && work.idleProfileId) {
        ops.transition(work, "QUEUED", { error: "The host restarted; idle work waits for its next occurrence." });
      }
    }
    for (const occurrence of ops.scheduler.occurrences()) {
      if (occurrence.state !== "UNKNOWN") continue;
      const wakeup = storedWakeup(ops.store, occurrence.wakeupId);
      const work = wakeup ? storedWork(ops.store, wakeup.taskId) : null;
      if (work && work.state !== "SETTLED" && work.state !== "UNKNOWN" && !(work.kind === "COMMAND" && work.lifetime === "APPROVED_SERVICE" && work.launchAdmission?.serviceJob)) ops.transition(work, "UNKNOWN", { error: "A dispatched occurrence is uncertain after restart." });
    }
  });
  void recoverServiceProcesses(ops).catch(() => {});
}

export async function drainBackgroundWork(ops: BackgroundWorkRecoveryOperations, boundedMs: number = BACKGROUND_SCHEDULER_LIMITS.shutdownDrainMs): Promise<{ cancelled: number; uncertain: number }> {
  ops.beginDrain();
  for (const control of ops.idleControls.values()) control.abort();
  const wakeups = await ops.scheduler.drain(boundedMs);
  let cancelled = 0, uncertain = wakeups.uncertain;
  ops.store.internal("background.work.draining", null, () => {
    for (const work of storedWorks(ops.store)) {
      const pending = work.state === "QUEUED" || work.state === "WAITING_EVENT";
      // Pending idle work has not started external execution for this
      // occurrence; its durable wakeup is the restart recovery authority.
      if (pending && work.idleProfileId === null) {
        ops.transition(work, "SETTLED", { outcome: "CANCELLED", settledAtMs: ops.now(), error: "Cancelled during shutdown." });
        cancelled++;
      }
    }
  });
  const stops = [...ops.sessions.keys()]
    .filter(workId => storedWork(ops.store, workId)?.lifetime !== "APPROVED_SERVICE")
    .map(workId => ops.stopCommand(workId).catch(() => ({ stopped: false, state: "UNKNOWN" as const })));
  await waitForBackgroundDrain(Promise.allSettled(stops), boundedMs);
  ops.store.internal("background.work.drained", null, () => {
    for (const [workId, session] of ops.sessions) {
      const work = storedWork(ops.store, workId);
      if (work && work.state === "RUNNING" && !session.exited && work.lifetime !== "APPROVED_SERVICE") {
        ops.transition(work, "UNKNOWN", { error: "Shutdown could not confirm owned teardown." });
        uncertain++;
      }
    }
  });
  await waitForBackgroundDrain(Promise.allSettled([...ops.executorWork]), boundedMs);
  return { cancelled, uncertain };
}

/** G03 rollback: pause wakeups and intake, preserve receipts, stop only
 * owned jobs; uncertain processes stay quarantined for inspection. */
export function pauseAllBackgroundWork(ops: BackgroundWorkRecoveryOperations, command: HostCommand): { paused: number; stopped: number; quarantined: number } {
  return ops.store.command(command, () => {
    let paused = 0;
    for (const wakeup of ops.scheduler.allSchedules()) {
      if (!wakeup.paused && wakeup.state !== "CANCELLED") { ops.scheduler.pauseRecord(wakeup.wakeupId); paused++; }
    }
    let stopped = 0, quarantined = 0;
    for (const work of storedWorks(ops.store)) {
      if (work.state === "UNKNOWN") { quarantined++; continue; }
      if (work.state === "RUNNING") {
        if (ops.sessions.has(work.workId)) queueMicrotask(() => { void ops.stopCommand(work.workId, "FAILED").catch(() => {}); });
        else ops.idleControls.get(work.workId)?.abort();
        stopped++;
        continue;
      }
      if (work.state === "QUEUED" || work.state === "WAITING_EVENT" || work.state === "WAITING_HUMAN") {
        ops.transition(work, "SETTLED", { outcome: "CANCELLED", settledAtMs: ops.now(), error: "Paused by rollback." });
        stopped++;
      }
    }
    ops.onPaused?.();
    return { paused, stopped, quarantined };
  }).result as { paused: number; stopped: number; quarantined: number };
}

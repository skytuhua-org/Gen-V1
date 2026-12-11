import { randomUUID } from "node:crypto";
import { HarnessError, type HostCommand, type Thread } from "../contracts/index.ts";
import type { ToolOwner } from "../contracts/tool-effects.ts";
import {
  BACKGROUND_HOLD_REASONS, BACKGROUND_SCHEDULER_LIMITS, backgroundWorkV1Schema,
  type BackgroundWorkKind, type M10FlagKey,
} from "../contracts/background-work.ts";
import type { Store } from "../storage/store.ts";
import type { BackgroundWorkRecord } from "./background-work-state.ts";
import { storedIdleOptIn, storedIntake, storedWork, storedWorks } from "./background-work-state.ts";
import type { OwnedCommandSpec } from "./background-work-execution.ts";
import type { WakeupRegistrationInput } from "./durable-wakeup-lifecycle.ts";

const iso = (ms: number) => new Date(ms).toISOString();

export interface BackgroundWorkAdmissionInput {
  workId?: string;
  owner: ToolOwner;
  kind: BackgroundWorkKind;
  title: string;
  lifetime?: "RUN" | "APPROVED_SERVICE";
  deadlineMs?: number;
  effectId?: string | null;
  command?: OwnedCommandSpec & { profileId: string };
  idle?: { projectId: string; profileId: string; intervalMs: number };
  parentThreadId?: string | null;
  advisory?: boolean;
  intakeId?: string;
}

export interface IdleOptInInput {
  projectId: string;
  profileId: string;
  enabled: boolean;
  intervalMs: number;
}

export type IdleOptInRecord = IdleOptInInput & { updatedAt: string };

export interface BackgroundWorkAdmissionDependencies {
  store: Store;
  now: () => number;
  isEnabled: (key: M10FlagKey) => boolean;
  currentThread: (threadId: string) => Thread | null;
  draining: () => boolean;
  executionGateAvailable: boolean;
  forkApiAvailable: boolean;
  serviceSupervisorProven: () => boolean;
  registerWakeup: (input: WakeupRegistrationInput) => unknown;
  cancelWork: (work: BackgroundWorkRecord, note: string) => BackgroundWorkRecord;
}

/** Admission and idle opt-in custody for background work. The coordinator
 * retains lifecycle/process custody; this boundary owns only validation and
 * durable admission record creation inside the host Store transaction. */
export class BackgroundWorkAdmissionHost {
  constructor(private readonly dependencies: BackgroundWorkAdmissionDependencies) {}

  admit(command: HostCommand, input: BackgroundWorkAdmissionInput): BackgroundWorkRecord {
    const d = this.dependencies;
    if (!d.isEnabled("jobs.backgroundV1")) throw new HarnessError("BACKGROUND_DISABLED", "Background work is not enabled by this host.");
    if (d.draining()) throw new HarnessError("HOST_CLOSING", "Gen is closing. Saved work is retained.");
    const thread = d.currentThread(input.owner.threadId);
    if (!thread || d.store.get("archivedThread", input.owner.threadId)) throw new HarnessError("NOT_FOUND", "The owning task is unavailable.");
    if (input.owner.runId !== null && (thread.runId !== input.owner.runId || thread.epoch !== input.owner.epoch))
      throw new HarnessError("CANCELLED_RUN", "This run no longer has authority.");
    if (input.owner.projectId !== (thread.projectId ?? null)) throw new HarnessError("CAPABILITY_DENIED", "Background work must stay with its admitted project.");
    if (input.parentThreadId && input.parentThreadId !== input.owner.threadId) throw new HarnessError("CAPABILITY_DENIED", "Review source custody must stay with its owning task.");
    if (input.command) {
      const spec = input.command;
      if (typeof spec.executable !== "string" || !spec.executable.trim() || !Array.isArray(spec.argv) || spec.argv.some(arg => typeof arg !== "string") || typeof spec.cwd !== "string" || !spec.cwd.trim() || typeof spec.profileId !== "string" || !spec.profileId.trim())
        throw new HarnessError("INVALID_INPUT", "Command launch requires an exact executable, argv, cwd and approved profile.");
    }
    if (input.idle && input.kind !== "MAINTENANCE" && input.kind !== "REVIEW")
      throw new HarnessError("INVALID_INPUT", "Idle work is limited to read-only verification or organization proposals.");
    if ((input.lifetime ?? "RUN") === "APPROVED_SERVICE" && input.kind !== "COMMAND")
      throw new HarnessError("INVALID_INPUT", "The approved Windows service supervisor can own only exact command work.");
    return d.store.command(command, () => {
      const stamp = d.now(), workId = input.workId ?? randomUUID();
      if (storedWork(d.store, workId)) throw new HarnessError("DUPLICATE_COMMAND", "Work already admitted.");
      let state: BackgroundWorkRecord["state"] = "QUEUED", blockedReason: string | null = null;
      const lifetime = input.lifetime ?? "RUN";
      if (lifetime === "APPROVED_SERVICE" && (!d.isEnabled("jobs.serviceLifetimeV1") || !d.serviceSupervisorProven())) {
        // S03/G01: service lifetime remains closed unless the host composes a
        // proven approved supervisor behind its explicit capability flag.
        state = "BLOCKED"; blockedReason = BACKGROUND_HOLD_REASONS.supervisor;
      } else if (input.kind === "REVIEW" && !d.forkApiAvailable) {
        // S07: review/idle work needs a callable, tested fork API on the wrapper.
        state = "BLOCKED"; blockedReason = BACKGROUND_HOLD_REASONS.forkApi;
      } else if (input.kind === "COMMAND" && (!d.executionGateAvailable || !input.command)) {
        state = "BLOCKED"; blockedReason = BACKGROUND_HOLD_REASONS.executionProfile;
      } else if (input.kind === "EXTERNAL_TASK") {
        const intake = input.intakeId ? storedIntake(d.store, input.intakeId) : null;
        if (!intake || intake.disposition !== "APPROVED") { state = "BLOCKED"; blockedReason = "INTAKE_APPROVAL_REQUIRED"; }
      }
      if ((input.kind === "MAINTENANCE" || input.kind === "REVIEW") && input.idle) this.assertIdleAdmission(input.idle, workId);
      const v1 = backgroundWorkV1Schema.parse({
        workId, owner: input.owner, kind: input.kind, effectId: input.effectId ?? null,
        processIdentity: null, lifetime, state, outcome: null, blockedReason,
        leaseGeneration: 0, leaseExpiresAtMs: null, deadlineMs: input.deadlineMs ?? stamp + 10 * 60_000, outputRef: null,
      });
      const record: BackgroundWorkRecord = {
        ...v1, title: input.title.slice(0, 200),
        command: input.command ? { executable: input.command.executable, argv: input.command.argv.slice(0, 64), cwd: input.command.cwd, ...(input.command.environment ? { environment: input.command.environment } : {}) } : null,
        profileId: input.command?.profileId ?? null, intakeId: input.intakeId ?? null,
        projectId: input.idle?.projectId ?? input.owner.projectId, idleProfileId: input.idle ? input.idle.profileId : null,
        parentThreadId: input.parentThreadId ?? null, advisory: input.advisory === true, invalidated: false,
        startedAtMs: null, settledAtMs: null, lastRunAtMs: null, error: null,
        createdAt: iso(stamp), updatedAt: iso(stamp), history: [{ from: null, to: state, at: iso(stamp) }],
      };
      d.store.put("backgroundWork", workId, input.owner.threadId, record);
      if (input.idle && state === "QUEUED") {
        d.registerWakeup({
          wakeupId: `${workId}:idle`, taskId: workId,
          trigger: { kind: "INTERVAL_UTC", anchorMs: stamp, intervalMs: input.idle.intervalMs }, deadlineMs: record.deadlineMs,
        });
      }
      return record;
    }).result as BackgroundWorkRecord;
  }

  configureIdle(command: HostCommand, input: IdleOptInInput): IdleOptInRecord {
    const d = this.dependencies;
    if (!Number.isSafeInteger(input.intervalMs) || input.intervalMs < BACKGROUND_SCHEDULER_LIMITS.idleMinIntervalMs)
      throw new HarnessError("INVALID_INPUT", `Idle interval must be at least ${BACKGROUND_SCHEDULER_LIMITS.idleMinIntervalMs}ms.`);
    return d.store.command(command, () => {
      const key = JSON.stringify([input.projectId, input.profileId]);
      const record = { projectId: input.projectId, profileId: input.profileId, enabled: input.enabled === true, intervalMs: input.intervalMs, updatedAt: iso(d.now()) };
      d.store.put("backgroundIdleOptIn", key, null, record);
      if (!record.enabled) {
        for (const work of storedWorks(d.store).filter(work => work.idleProfileId === input.profileId && work.projectId === input.projectId && ["QUEUED", "RUNNING"].includes(work.state)))
          d.cancelWork(work, "Idle opt-in was withdrawn.");
      }
      return record;
    }).result as IdleOptInRecord;
  }

  private assertIdleAdmission(idle: { projectId: string; profileId: string; intervalMs: number }, workId: string): void {
    const d = this.dependencies;
    if (!d.isEnabled("jobs.idleReviewV1")) throw new HarnessError("BACKGROUND_DISABLED", "Idle background work is not enabled by this host.");
    const optIn = storedIdleOptIn(d.store, JSON.stringify([idle.projectId, idle.profileId]));
    if (!optIn?.enabled) throw new HarnessError("IDLE_OPT_IN_REQUIRED", "Idle work requires a persisted per-project/profile opt-in.");
    if (!Number.isSafeInteger(idle.intervalMs) || idle.intervalMs < BACKGROUND_SCHEDULER_LIMITS.idleMinIntervalMs)
      throw new HarnessError("INVALID_INPUT", `Idle interval must be at least ${BACKGROUND_SCHEDULER_LIMITS.idleMinIntervalMs}ms.`);
    const existing = storedWorks(d.store).find(work =>
      work.idleProfileId === idle.profileId && work.projectId === idle.projectId && work.workId !== workId && ["QUEUED", "RUNNING", "WAITING_EVENT"].includes(work.state));
    if (existing) throw new HarnessError("IDLE_LIMIT", "One idle job per profile is allowed.");
  }
}

import { HarnessError, type HostCommand, type Thread } from "../contracts/index.ts";
import type { ToolOwner } from "../contracts/tool-effects.ts";
import { humanStepV1Schema, type HumanStepV1, type M10FlagKey } from "../contracts/background-work.ts";
import { Store, digest } from "../storage/store.ts";
import { validateJson } from "./widgets.ts";
import type { BackgroundWorkRecord } from "./background-work-state.ts";
import { storedHumanAnswerReceipt, storedHumanStep, storedHumanSteps, storedRequest } from "./background-work-state.ts";

const iso = (ms: number) => new Date(ms).toISOString();

export interface BackgroundHumanStepScheduler {
  resumeBlockedForWork(taskId: string, blockedReason: string): void;
  hostEvent(eventKind: string, correlationKey: string, hostEventId: string): unknown;
}

export interface BackgroundHumanStepHost {
  store: Store;
  now: () => number;
  isEnabled: (key: M10FlagKey) => boolean;
  currentThread: (threadId: string) => Thread | null;
  enqueueFollowUp?: (input: { id: string; threadId: string; content: string }) => void;
  scheduler: BackgroundHumanStepScheduler;
  requireWork: (workId: string) => BackgroundWorkRecord;
  transition: (work: BackgroundWorkRecord, state: BackgroundWorkRecord["state"], patch?: Partial<BackgroundWorkRecord>, note?: string) => BackgroundWorkRecord;
  revalidateOwner: (work: BackgroundWorkRecord) => { ok: true } | { ok: false; blockedReason: string };
}

/** Human-question custody for background work. The coordinator retains process,
 * wakeup and owner lifecycle authority; this boundary owns request supersession,
 * answer replay/conflict detection, durable follow-up admission and decline
 * semantics without widening authority. */
export class BackgroundWorkHumanSteps {
  constructor(private readonly host: BackgroundHumanStepHost) {}

  requestHumanStep(command: HostCommand, input: { requestId: string; owner: ToolOwner; questionRevision: number; responseSchema: Record<string, unknown>; requiredAction: "answer" | "approval" | "credential"; workId: string }): HumanStepV1 {
    if (!this.host.isEnabled("jobs.backgroundV1")) throw new HarnessError("BACKGROUND_DISABLED", "Background work is not enabled by this host.");
    return this.host.store.command(command, () => {
      const work = this.host.requireWork(input.workId);
      if (work.owner.threadId !== input.owner.threadId) throw new HarnessError("CAPABILITY_DENIED", "The human step must belong to the work owner.");
      if (input.requiredAction === "credential" && Object.keys(input.responseSchema).length)
        throw new HarnessError("CREDENTIAL_SURFACE_REQUIRED", "Credential entry uses the secure host surface, never plaintext message content.");
      const previous = storedHumanStep(this.host.store, input.requestId);
      if (previous && previous.questionRevision >= input.questionRevision && previous.deliveryState === "PENDING")
        throw new HarnessError("STALE_REQUEST", "A newer or equal request revision is already pending.");
      if (previous && previous.deliveryState === "PENDING")
        this.host.store.put("humanStep", input.requestId, previous.owner.threadId, { ...previous, deliveryState: "SUPERSEDED" });
      const step = humanStepV1Schema.parse({
        requestId: input.requestId, owner: input.owner, questionRevision: input.questionRevision,
        responseSchema: input.responseSchema, requiredAction: input.requiredAction, deliveryState: "PENDING",
        resumeBinding: { workId: input.workId, threadId: work.owner.threadId },
      });
      this.host.store.put("humanStep", input.requestId, input.owner.threadId, step);
      if (work.state !== "SETTLED" && work.state !== "UNKNOWN") this.host.transition(work, "WAITING_HUMAN", {}, "Waiting for a human response.");
      return step;
    }).result as HumanStepV1;
  }

  respondHumanStep(command: HostCommand, input: { requestId: string; revision: number; response: unknown }): { inputId: string; replayed: boolean; requestRevision: number } {
    const accepted = this.host.store.command(command, () => {
      const step = storedHumanStep(this.host.store, input.requestId);
      if (!step) throw new HarnessError("NOT_FOUND", "Human step unavailable.");
      if (command.threadId !== step.owner.threadId) throw new HarnessError("CAPABILITY_DENIED", "This response belongs to another task.");
      const receiptKey = JSON.stringify([input.requestId, input.revision]);
      const prior = storedHumanAnswerReceipt(this.host.store, receiptKey, step.owner.threadId);
      const responseDigest = digest(input.response);
      if (prior) {
        if (prior.responseDigest === responseDigest) return { inputId: prior.inputId, replayed: true, requestRevision: prior.requestRevision };
        throw new HarnessError("CONFLICT", "A different answer was already accepted for this request revision.");
      }
      if (step.deliveryState === "SUPERSEDED" || step.deliveryState === "DECLINED" || input.revision !== step.questionRevision)
        throw new HarnessError("STALE_REQUEST", "This question revision is no longer pending.");
      if (step.deliveryState === "ANSWERED") throw new HarnessError("STALE_REQUEST", "This question was already answered.");
      if (step.requiredAction === "credential") throw new HarnessError("CREDENTIAL_SURFACE_REQUIRED", "Use the secure credential surface; answers are not a secret-entry channel.");
      validateJson(step.responseSchema, input.response);
      const work = this.host.requireWork(step.resumeBinding.workId);
      if (work.owner.threadId !== step.owner.threadId) throw new HarnessError("CAPABILITY_DENIED", "The resume binding changed owner.");
      // A stale answer must not cross a revoked or drifted owner boundary: the
      // question was issued under the admitted run/epoch, project and account.
      const owner = this.host.revalidateOwner(work);
      if (!owner.ok) throw new HarnessError("CAPABILITY_DENIED", `The owning task can no longer receive this response (${owner.blockedReason}).`);
      const inputId = `human:${input.requestId}:${input.revision}`;
      const ownerThread = this.host.currentThread(work.owner.threadId);
      if (!ownerThread) throw new HarnessError("CAPABILITY_DENIED", "The owning task can no longer receive this response (OWNER_REVOKED).");
      const envelope = { type: "human-step-response", requestId: input.requestId, requestRevision: input.revision, workId: work.workId, response: input.response };
      if (!this.host.store.get("outbox", inputId)) {
        if (!this.host.enqueueFollowUp) throw new HarnessError("FOLLOW_UP_UNAVAILABLE", "This host cannot enqueue the durable follow-up.");
        this.host.enqueueFollowUp({ id: inputId, threadId: step.resumeBinding.threadId, content: `Human response for ${input.requestId}\n${JSON.stringify(envelope)}` });
      }
      // Stop/revocation consumes one epoch before any post-stop run, so only
      // the current or immediately following foreground epoch can be this continuation.
      const ownerContinuations = [...(work.ownerContinuations ?? []).filter(item => item.inputId !== inputId), { inputId, epoch: null, runId: null, acceptedEpoch: ownerThread.epoch + 1 }].slice(-32);
      const continuedWork = this.host.transition(work, work.state, { ownerContinuations }, "Human response admitted as a bounded owner continuation.");
      this.host.store.put("humanAnswerReceipt", receiptKey, step.owner.threadId, { responseDigest, inputId, requestRevision: input.revision, acceptedAt: iso(this.host.now()), commandId: command.id });
      this.host.store.put("humanStep", input.requestId, step.owner.threadId, { ...step, deliveryState: "ANSWERED" });
      const request = storedRequest(this.host.store, input.requestId);
      if (request && request.threadId === step.owner.threadId && request.status === "pending" && request.revision === input.revision)
        this.host.store.put("request", request.id, request.threadId, { ...request, revision: request.revision + 1, status: "accepted", response: input.response });
      if (continuedWork.state === "WAITING_HUMAN") this.host.transition(continuedWork, "QUEUED", {}, "Human response accepted; one durable follow-up enqueued.");
      return { inputId, replayed: false, requestRevision: input.revision, workId: work.workId };
    }).result as { inputId: string; replayed: boolean; requestRevision: number; workId?: string };
    if (!accepted.replayed && accepted.workId) {
      // Release schedules parked by the human wait, then surface the answer as
      // an allowlisted host event for host-event wakeups bound to it.
      this.host.scheduler.resumeBlockedForWork(accepted.workId, "WAITING_HUMAN");
      this.host.scheduler.hostEvent("humanStep.answered", input.requestId, accepted.inputId);
      this.host.scheduler.hostEvent("humanStep.answered", accepted.workId, accepted.inputId);
    }
    return { inputId: accepted.inputId, replayed: accepted.replayed, requestRevision: accepted.requestRevision };
  }

  declineHumanStep(command: HostCommand, input: { requestId: string; revision: number }): { declined: true; workId: string } {
    return this.host.store.command(command, () => {
      const step = storedHumanStep(this.host.store, input.requestId);
      if (!step) throw new HarnessError("NOT_FOUND", "Human step unavailable.");
      if (command.threadId !== step.owner.threadId) throw new HarnessError("CAPABILITY_DENIED", "This response belongs to another task.");
      if (step.deliveryState !== "PENDING" || input.revision !== step.questionRevision)
        throw new HarnessError("STALE_REQUEST", "This question revision is no longer pending.");
      const work = this.host.requireWork(step.resumeBinding.workId);
      const owner = this.host.revalidateOwner(work);
      if (!owner.ok) throw new HarnessError("CAPABILITY_DENIED", `The owning task can no longer receive this response (${owner.blockedReason}).`);
      this.host.store.put("humanStep", input.requestId, step.owner.threadId, { ...step, deliveryState: "DECLINED" });
      const request = storedRequest(this.host.store, input.requestId);
      if (request && request.threadId === step.owner.threadId && request.status === "pending")
        this.host.store.put("request", request.id, request.threadId, { ...request, revision: request.revision + 1, status: "withdrawn" });
      // Decline settles the request as declined, never approved; no approval
      // grant is created and no follow-up is enqueued.
      if (work.state !== "SETTLED" && work.state !== "UNKNOWN") this.host.transition(work, "SETTLED", { outcome: "CANCELLED", settledAtMs: this.host.now(), error: "The human step was declined." });
      return { declined: true as const, workId: work.workId };
    }).result as { declined: true; workId: string };
  }

  humanSteps(threadId?: string): HumanStepV1[] {
    // Bounded like works(), but pending steps rank first: a step the host is
    // waiting on must never age out of the read surface behind history.
    return storedHumanSteps(this.host.store)
      .filter(step => threadId === undefined || step.owner.threadId === threadId)
      .sort((a, b) => (a.deliveryState === "PENDING" ? 0 : 1) - (b.deliveryState === "PENDING" ? 0 : 1))
      .slice(0, 200);
  }
}

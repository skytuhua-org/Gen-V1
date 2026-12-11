import { randomUUID } from "node:crypto";
import { HarnessError } from "../contracts/index.ts";
import { Store } from "../storage/store.ts";
import {
  admissionForOccurrence,
  storedOccurrence,
  storedWakeupRecord,
  type WakeupRecord,
} from "./durable-wakeups-state.ts";
import { wakeupIso } from "./durable-wakeup-lifecycle.ts";
import { BACKGROUND_SCHEDULER_LIMITS, type BackgroundOccurrenceV1 } from "../contracts/background-work.ts";

export interface WakeupDelivery { wakeup: WakeupRecord; occurrence: BackgroundOccurrenceV1 }
export type DeliveryOutcome =
  | { status: "DELIVERED"; receiptRef?: string }
  | { status: "UNCERTAIN"; reason: string }
  | { status: "BLOCKED"; blockedReason: string }
  | { status: "FAILED"; error: string; transient?: boolean };

export interface WakeupInFlight {
  wakeupId: string;
  promise: Promise<void>;
  claimGeneration: number;
  scheduleRevision: number;
}

export interface WakeupDeliveryCustodyOptions {
  store: Store;
  deliver: (delivery: WakeupDelivery) => Promise<DeliveryOutcome>;
  revalidate?: (delivery: WakeupDelivery) => { ok: true } | { ok: false; blockedReason: string };
  now: () => number;
  limits: typeof BACKGROUND_SCHEDULER_LIMITS;
  inFlight: Map<string, WakeupInFlight>;
  draining: () => boolean;
}

/** Claimed-occurrence delivery custody. The scheduler owns when work becomes
 * due; this boundary owns admission identity, retry/outcome transitions and
 * lease heartbeats for the exact claim generation already admitted. */
export class DurableWakeupDeliveryCustody {
  private readonly store: Store;
  private readonly now: () => number;
  private readonly deliver: (delivery: WakeupDelivery) => Promise<DeliveryOutcome>;
  private readonly revalidate?: WakeupDeliveryCustodyOptions["revalidate"];
  private readonly limits: typeof BACKGROUND_SCHEDULER_LIMITS;
  private readonly inFlight: Map<string, WakeupInFlight>;
  private readonly draining: () => boolean;

  constructor(options: WakeupDeliveryCustodyOptions) {
    this.store = options.store;
    this.deliver = options.deliver;
    this.revalidate = options.revalidate;
    this.now = options.now;
    this.limits = options.limits;
    this.inFlight = options.inFlight;
    this.draining = options.draining;
  }

  dispatch(delivery: WakeupDelivery): void {
    const key = delivery.occurrence.occurrenceKey;
    const entry = { wakeupId: delivery.wakeup.wakeupId, promise: Promise.resolve(), claimGeneration: delivery.occurrence.claimGeneration, scheduleRevision: delivery.occurrence.scheduleRevision };
    entry.promise = this.dispatchOnce(delivery).catch(() => {}).finally(() => {
      if (this.inFlight.get(key) === entry) this.inFlight.delete(key);
    });
    this.inFlight.set(key, entry);
  }

  private async dispatchOnce(delivery: WakeupDelivery): Promise<void> {
    const key = delivery.occurrence.occurrenceKey;
    const current = storedWakeupRecord(this.store, delivery.wakeup.wakeupId);
    if (!current || current.paused || current.state === "CANCELLED") {
      this.store.internal("background.occurrence.cancelled", null, () => {
        if (!this.setOccurrenceIfCurrentClaim(key, delivery.occurrence.claimGeneration, { state: "CANCELLED", leaseExpiresAtMs: null })) return;
        const wakeup = storedWakeupRecord(this.store, delivery.wakeup.wakeupId);
        if (wakeup?.state === "CLAIMED" && wakeup.occurrenceKey === key)
          this.store.put("backgroundWakeup", wakeup.wakeupId, null, this.pendingAfterCancelledClaim(wakeup, this.now()));
      });
      return;
    }
    const revalidation = this.revalidate?.(delivery) ?? { ok: true as const };
    if (!revalidation.ok) {
      // A WAITING_HUMAN block is a deferral, not a consumption: the claimed
      // firing stays claimable under its own occurrence key so a later resume
      // can deliver it (host events never re-arrive with the same identity).
      const held = revalidation.blockedReason === "WAITING_HUMAN";
      this.store.internal("background.occurrence.blocked", null, () => {
        if (!this.setOccurrenceIfCurrentClaim(key, delivery.occurrence.claimGeneration, held ? { state: "PENDING", leaseExpiresAtMs: null } : { state: "CANCELLED", leaseExpiresAtMs: null })) return;
        const wakeup = storedWakeupRecord(this.store, delivery.wakeup.wakeupId);
        if (wakeup?.state === "CLAIMED" && wakeup.occurrenceKey === key) this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: "BLOCKED", blockedReason: revalidation.blockedReason, leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: wakeupIso(this.now()) });
      });
      return;
    }
    // Persist the dispatch intent and the single admission receipt before any
    // executor call. A crash after this point is uncertain, never replayable.
    const admitted = this.store.internal("background.occurrence.admitted", null, () => {
      const occurrence = storedOccurrence(this.store, key);
      if (!occurrence || occurrence.state !== "CLAIMED" || occurrence.dispatch !== "NOT_DISPATCHED") return null;
      // One admission receipt per occurrence key: a proven NOT_DISPATCHED
      // reconciliation reuses the original receipt identity.
      const priorAdmission = admissionForOccurrence(this.store, occurrence);
      const admissionId = priorAdmission?.admissionId ?? randomUUID();
      const next: BackgroundOccurrenceV1 = { ...occurrence, dispatch: "DISPATCHED_UNCONFIRMED", admissionId, updatedAt: wakeupIso(this.now()) };
      this.store.put("backgroundOccurrence", key, null, next);
      if (!priorAdmission) this.store.put("backgroundAdmission", key, null, { occurrenceKey: key, admissionId, wakeupId: occurrence.wakeupId, admittedAt: wakeupIso(this.now()) });
      return next;
    }) as BackgroundOccurrenceV1 | null;
    if (!admitted) return;
    const attempts = this.limits.retryAttempts;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      let outcome: DeliveryOutcome;
      const currentWakeup = storedWakeupRecord(this.store, delivery.wakeup.wakeupId) ?? delivery.wakeup;
      try { outcome = await this.deliver({ wakeup: currentWakeup, occurrence: admitted }); }
      catch (error) {
        const code = (error as HarnessError)?.code;
        outcome = code === "OPERATION_OUTCOME_UNKNOWN" ? { status: "UNCERTAIN", reason: error instanceof Error ? error.message : String(error) } : { status: "FAILED", error: error instanceof Error ? error.message : String(error) };
      }
      if (outcome.status === "DELIVERED") {
        this.store.internal("background.occurrence.delivered", null, () => {
          if (!this.setOccurrenceIfCurrentClaim(key, admitted.claimGeneration, { state: "DELIVERED", dispatch: "RECEIPT_CONFIRMED", leaseExpiresAtMs: null })) return;
          const wakeup = storedWakeupRecord(this.store, delivery.wakeup.wakeupId);
          if (!wakeup || wakeup.scheduleRevision !== admitted.scheduleRevision || wakeup.state === "CANCELLED") return;
          const stamp = this.now();
          const lastRunAtMs = Math.max(wakeup.lastRunAtMs ?? stamp, stamp);
          if (wakeup.state === "CLAIMED" && wakeup.occurrenceKey === key) {
            this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: wakeup.trigger.kind === "AT_UTC" ? "DELIVERED" : "PENDING", leaseExpiresAtMs: null, occurrenceKey: null, lastRunAtMs, blockedReason: null, updatedAt: wakeupIso(stamp) });
          } else if (wakeup.trigger.kind === "INTERVAL_UTC" && wakeup.lastRunAtMs !== lastRunAtMs) {
            // A successful older occurrence contributes history, not ownership.
            this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, lastRunAtMs, updatedAt: wakeupIso(stamp) });
          }
        });
        return;
      }
      if (outcome.status === "UNCERTAIN") {
        this.store.internal("background.occurrence.unknown", null, () => {
          if (!this.setOccurrenceIfCurrentClaim(key, admitted.claimGeneration, { state: "UNKNOWN", leaseExpiresAtMs: null })) return;
          const wakeup = storedWakeupRecord(this.store, delivery.wakeup.wakeupId);
          if (wakeup?.state === "CLAIMED" && wakeup.occurrenceKey === key) this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: "PENDING", leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: wakeupIso(this.now()) });
        });
        return;
      }
      if (outcome.status === "BLOCKED") {
        // Same deferral rule as the revalidation path: a human wait holds the
        // firing for redelivery; any other block consumes it.
        const held = outcome.blockedReason === "WAITING_HUMAN";
        this.store.internal("background.occurrence.blocked", null, () => {
          if (!this.setOccurrenceIfCurrentClaim(key, admitted.claimGeneration, held ? { state: "PENDING", dispatch: "NOT_DISPATCHED", leaseExpiresAtMs: null } : { state: "CANCELLED", leaseExpiresAtMs: null })) return;
          const wakeup = storedWakeupRecord(this.store, delivery.wakeup.wakeupId);
          if (wakeup?.state === "CLAIMED" && wakeup.occurrenceKey === key) this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: "BLOCKED", blockedReason: outcome.blockedReason, leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: wakeupIso(this.now()) });
        });
        return;
      }
      // S11: only host-classified transient read failures retry, with fixed
      // 1000ms/2000ms delays. Cancellation/authorization/validation failures
      // and uncertain nonreplayable dispatches never retry.
      if (!outcome.transient || attempt >= attempts) {
        this.store.internal("background.occurrence.blocked", null, () => {
          if (!this.setOccurrenceIfCurrentClaim(key, admitted.claimGeneration, { state: "CANCELLED", leaseExpiresAtMs: null })) return;
          const wakeup = storedWakeupRecord(this.store, delivery.wakeup.wakeupId);
          if (wakeup?.state === "CLAIMED" && wakeup.occurrenceKey === key) this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: "BLOCKED", blockedReason: "DELIVERY_FAILED", leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: wakeupIso(this.now()) });
        });
        return;
      }
      const delay = this.limits.retryDelaysMs[attempt - 1] ?? 2_000;
      await new Promise(resolve => setTimeout(resolve, delay));
      if (this.draining()) {
        this.store.internal("background.occurrence.unknown", null, () => {
          if (!this.setOccurrenceIfCurrentClaim(key, admitted.claimGeneration, { state: "UNKNOWN", leaseExpiresAtMs: null })) return;
          const wakeup = storedWakeupRecord(this.store, admitted.wakeupId);
          if (wakeup?.state === "CLAIMED" && wakeup.occurrenceKey === key)
            this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: "PENDING", leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: wakeupIso(this.now()) });
        });
        return;
      }
      const still = storedOccurrence(this.store, key);
      if (!still || still.state !== "CLAIMED" || still.claimGeneration !== admitted.claimGeneration) return;
      const wakeup = storedWakeupRecord(this.store, admitted.wakeupId);
      if (!wakeup || wakeup.state === "CANCELLED") {
        // The preceding failure was a known transient read failure, so no
        // unsettled write is being discarded by cancelling this retry.
        this.store.internal("background.occurrence.cancelled", null, () => {
          this.setOccurrenceIfCurrentClaim(key, admitted.claimGeneration, { state: "CANCELLED", leaseExpiresAtMs: null });
        });
        return;
      }
      if (wakeup.paused) {
        // A known transient read failure has no unresolved effect. Hold the
        // firing for explicit resume, preserving its occurrence/admission IDs.
        this.store.internal("background.occurrence.held", null, () => {
          if (!this.setOccurrenceIfCurrentClaim(key, admitted.claimGeneration, { state: "PENDING", dispatch: "NOT_DISPATCHED", leaseExpiresAtMs: null })) return;
          if (wakeup.state === "CLAIMED" && wakeup.occurrenceKey === key)
            this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: "PENDING", leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: wakeupIso(this.now()) });
        });
        return;
      }
    }
  }

  /** A cancelled occurrence remains historical, so re-arming one-shot work
   * needs a fresh revision/key rather than reusing the cancelled receipt key. */
  pendingAfterCancelledClaim(wakeup: WakeupRecord, stamp: number): WakeupRecord {
    const rearmAtUtc = wakeup.trigger.kind === "AT_UTC" ? wakeup.trigger.dueAtMs : null;
    return {
      ...wakeup,
      state: "PENDING",
      scheduleRevision: rearmAtUtc !== null ? wakeup.scheduleRevision + 1 : wakeup.scheduleRevision,
      nextDueAtMs: rearmAtUtc ?? wakeup.nextDueAtMs,
      leaseExpiresAtMs: null,
      occurrenceKey: null,
      updatedAt: wakeupIso(stamp),
    };
  }

  setOccurrenceIfCurrentClaim(key: string, claimGeneration: number, patch: Partial<BackgroundOccurrenceV1>): boolean {
    const occurrence = storedOccurrence(this.store, key);
    if (!occurrence || occurrence.state !== "CLAIMED" || occurrence.claimGeneration !== claimGeneration) return false;
    this.store.put("backgroundOccurrence", key, null, { ...occurrence, ...patch, updatedAt: wakeupIso(this.now()) });
    return true;
  }

  heartbeat(): void {
    if (this.draining()) return;
    const stamp = this.now();
    for (const [key, owner] of this.inFlight) {
      try {
        this.store.internal("background.occurrence.heartbeat", null, () => {
          const occurrence = storedOccurrence(this.store, key);
          const wakeup = storedWakeupRecord(this.store, owner.wakeupId);
          if (!occurrence || occurrence.state !== "CLAIMED" || occurrence.claimGeneration !== owner.claimGeneration || occurrence.scheduleRevision !== owner.scheduleRevision) return;
          if (!wakeup || wakeup.state !== "CLAIMED" || wakeup.occurrenceKey !== key || wakeup.scheduleRevision !== owner.scheduleRevision) return;
          this.store.put("backgroundOccurrence", key, null, { ...occurrence, leaseExpiresAtMs: stamp + this.limits.leaseMs, updatedAt: wakeupIso(stamp) });
          this.store.put("backgroundWakeup", owner.wakeupId, null, { ...wakeup, leaseExpiresAtMs: stamp + this.limits.leaseMs, updatedAt: wakeupIso(stamp) });
        });
      } catch {
        // A failed renewal leaves the durable lease unchanged. Expiry and
        // reconciliation still own recovery; keep renewing independent leases.
      }
    }
  }
}

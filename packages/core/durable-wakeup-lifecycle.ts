import { randomUUID } from "node:crypto";
import { HarnessError } from "../contracts/index.ts";
import type { Store } from "../storage/store.ts";
import {
  allOccurrences,
  storedOccurrence,
  storedWakeupRecord,
  type WakeupRecord,
} from "./durable-wakeups-state.ts";
import {
  wakeupTriggerSchema,
  wakeupV1Schema,
  type BackgroundOccurrenceV1,
  type WakeupTriggerV1,
} from "../contracts/background-work.ts";

export const wakeupIso = (ms: number) => new Date(ms).toISOString();

/** Subtracting two safe timestamps can exceed safe integer precision. */
export function anchoredWakeupDue(anchorMs: number, intervalMs: number, stamp: number, next: boolean): number | null {
  if (stamp <= anchorMs) return anchorMs;
  const anchor = BigInt(anchorMs), interval = BigInt(intervalMs);
  const elapsed = BigInt(stamp) - anchor;
  const slots = (elapsed + (next ? interval - 1n : 0n)) / interval;
  const due = Number(anchor + slots * interval);
  return Number.isSafeInteger(due) ? due : null;
}

export interface WakeupRegistrationInput {
  wakeupId?: string;
  taskId: string;
  trigger: unknown;
  scheduleTimezone?: string | null;
  deadlineMs?: number;
}

/** Transaction-safe registration for callers already inside a Store write. */
export function registerWakeupRecord(store: Store, input: WakeupRegistrationInput, now: () => number): WakeupRecord {
  let trigger: WakeupTriggerV1;
  try { trigger = wakeupTriggerSchema.parse(input.trigger); }
  catch { throw new HarnessError("SCHEDULE_KIND_UNSUPPORTED", "Only UTC one-shot, UTC interval and allowlisted host events are supported."); }
  {
    const stamp = now(), wakeupId = input.wakeupId ?? randomUUID();
    if (storedWakeupRecord(store, wakeupId)) throw new HarnessError("DUPLICATE_COMMAND", "Wakeup already registered.");
    const nextDueAtMs = trigger.kind === "AT_UTC" ? trigger.dueAtMs
      : trigger.kind === "INTERVAL_UTC" ? anchoredWakeupDue(trigger.anchorMs, trigger.intervalMs, stamp, true)
      : null;
    const v1 = wakeupV1Schema.parse({
      wakeupId, taskId: input.taskId, scheduleRevision: 1, trigger,
      scheduleTimezone: input.scheduleTimezone ?? null, occurrenceKey: null,
      state: "PENDING", claimGeneration: 0, leaseExpiresAtMs: null,
      deadlineMs: input.deadlineMs ?? stamp + 24 * 60 * 60 * 1000,
    });
    const record: WakeupRecord = {
      ...v1, nextDueAtMs, lastProcessedDueAtMs: null, paused: false, skippedTotal: 0,
      lastRunAtMs: null, blockedReason: null, createdAt: wakeupIso(stamp), updatedAt: wakeupIso(stamp),
    };
    store.put("backgroundWakeup", wakeupId, null, record);
    return record;
  }
}

export function requireWakeupRecord(store: Store, wakeupId: string): WakeupRecord {
  const wakeup = storedWakeupRecord(store, wakeupId);
  if (!wakeup) throw new HarnessError("NOT_FOUND", "Wakeup unavailable.");
  return wakeup;
}

export function pauseWakeupRecord(store: Store, wakeupId: string, now: () => number): WakeupRecord {
  const wakeup = requireWakeupRecord(store, wakeupId);
  const next = { ...wakeup, paused: true, updatedAt: wakeupIso(now()) };
  store.put("backgroundWakeup", wakeupId, null, next);
  return next;
}

/** A blocked AT_UTC wakeup cleared its due instant and cancelled its claimed
 * occurrence before delivery; unblocking it must re-arm the firing or it can
 * never deliver. Bumping scheduleRevision mints a fresh occurrence key for
 * the same due instant, so the cancelled receipt stays as history while the
 * firing becomes claimable again. A firing deferred by a human wait keeps a
 * PENDING occurrence under its original key, so no new key is minted for it.
 * Interval schedules already carry a future nextDueAtMs and host-event
 * wakeups re-arm on the next event, so they need only the state flip.
 * `clearPaused` stays an explicit operator decision: the auto-resume path
 * never releases a schedule the operator paused. */
export function resumeWakeupRecord(store: Store, wakeup: WakeupRecord, clearPaused: boolean, now: () => number): WakeupRecord {
  const unblocking = wakeup.state === "BLOCKED";
  const held = unblocking ? allOccurrences(store).some(item => item.wakeupId === wakeup.wakeupId && item.state === "PENDING" && item.dispatch === "NOT_DISPATCHED") : false;
  let next = { ...wakeup, paused: clearPaused ? false : wakeup.paused, state: unblocking ? "PENDING" : wakeup.state, blockedReason: unblocking ? null : wakeup.blockedReason, updatedAt: wakeupIso(now()) };
  if (unblocking && !held && wakeup.trigger.kind === "AT_UTC" && wakeup.nextDueAtMs === null)
    next = { ...next, scheduleRevision: wakeup.scheduleRevision + 1, nextDueAtMs: wakeup.trigger.dueAtMs };
  store.put("backgroundWakeup", wakeup.wakeupId, null, next);
  return next;
}

export function cancelWakeupRecord(store: Store, wakeupId: string, now: () => number): WakeupRecord {
  const wakeup = requireWakeupRecord(store, wakeupId);
  const stamp = now();
  for (const occurrence of allOccurrences(store).filter(item => item.wakeupId === wakeupId)) {
    if ((occurrence.state === "CLAIMED" || occurrence.state === "PENDING") && occurrence.dispatch === "NOT_DISPATCHED")
      store.put("backgroundOccurrence", occurrence.occurrenceKey, null, { ...occurrence, state: "CANCELLED", leaseExpiresAtMs: null, updatedAt: wakeupIso(stamp) });
  }
  const next: WakeupRecord = { ...wakeup, state: "CANCELLED", paused: true, nextDueAtMs: null, leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: wakeupIso(stamp) };
  store.put("backgroundWakeup", wakeupId, null, next);
  return next;
}

export function reconcileWakeupOccurrence(store: Store, occurrenceKey: string, receipt: { observed: "DELIVERED" | "NOT_DISPATCHED"; receiptRef?: string }, now: () => number): BackgroundOccurrenceV1 {
  const occurrence = storedOccurrence(store, occurrenceKey);
  if (!occurrence) throw new HarnessError("NOT_FOUND", "Occurrence unavailable.");
  if (occurrence.state !== "UNKNOWN" && !(occurrence.state === "CLAIMED" && occurrence.dispatch === "DISPATCHED_UNCONFIRMED"))
    throw new HarnessError("INVALID_INPUT", "Only an uncertain occurrence can be reconciled.");
  const stamp = now();
  const wakeup = storedWakeupRecord(store, occurrence.wakeupId);
  const cancelled = wakeup?.state === "CANCELLED";
  // Late evidence settles history, but cannot reverse an operator cancellation.
  const next: BackgroundOccurrenceV1 = receipt.observed === "DELIVERED"
    ? { ...occurrence, state: "DELIVERED", dispatch: "RECEIPT_CONFIRMED", leaseExpiresAtMs: null, updatedAt: wakeupIso(stamp) }
    : { ...occurrence, state: cancelled ? "CANCELLED" : "PENDING", dispatch: "NOT_DISPATCHED", leaseExpiresAtMs: null, updatedAt: wakeupIso(stamp) };
  store.put("backgroundOccurrence", occurrenceKey, null, next);
  if (wakeup && !cancelled) {
    const lastRunAtMs = receipt.observed === "DELIVERED" ? Math.max(wakeup.lastRunAtMs ?? stamp, stamp) : wakeup.lastRunAtMs;
    const anotherClaim = wakeup.state === "CLAIMED" && wakeup.occurrenceKey !== occurrenceKey;
    if (anotherClaim || wakeup.state === "BLOCKED") {
      // An older receipt may update history, not the live lease or a newer block.
      if (wakeup.trigger.kind === "INTERVAL_UTC" && lastRunAtMs !== wakeup.lastRunAtMs)
        store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, lastRunAtMs, updatedAt: wakeupIso(stamp) });
    } else {
      store.put("backgroundWakeup", wakeup.wakeupId, null, {
        ...wakeup,
        state: receipt.observed === "DELIVERED" && wakeup.trigger.kind === "AT_UTC" ? "DELIVERED" : "PENDING",
        nextDueAtMs: receipt.observed === "NOT_DISPATCHED" && wakeup.trigger.kind === "AT_UTC" ? wakeup.trigger.dueAtMs : wakeup.nextDueAtMs,
        lastRunAtMs, leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: wakeupIso(stamp),
      });
    }
  }
  return next;
}

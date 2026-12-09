import { randomUUID } from "node:crypto";
import { z } from "zod";
import { HarnessError, type HostCommand } from "../contracts/index.ts";
import { Store, sqliteJson as sqlJson, type SchedulerRow } from "../storage/store.ts";
import {
  BACKGROUND_HOST_EVENTS, BACKGROUND_SCHEDULER_LIMITS, occurrenceKeyForEvent, occurrenceKeyForTime,
  wakeupTriggerSchema, wakeupV1Schema, backgroundOccurrenceV1Schema,
  type BackgroundOccurrenceV1, type WakeupTriggerV1, type WakeupV1,
} from "../contracts/background-work.ts";

/** M10 S01: one scheduler over the existing Store. Claims are synchronous
 * transactions; dispatch happens outside them. A lease is custody, not proof
 * of dispatch: an expired lease after an uncertain submission never authorizes
 * a second submit (D02). */

export interface WakeupRecord extends WakeupV1 {
  nextDueAtMs: number | null;
  lastProcessedDueAtMs: number | null;
  paused: boolean;
  skippedTotal: number;
  lastRunAtMs: number | null;
  blockedReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WakeupDelivery { wakeup: WakeupRecord; occurrence: BackgroundOccurrenceV1 }
export type DeliveryOutcome =
  | { status: "DELIVERED"; receiptRef?: string }
  | { status: "UNCERTAIN"; reason: string }
  | { status: "BLOCKED"; blockedReason: string }
  | { status: "FAILED"; error: string; transient?: boolean };

export interface WakeupSchedulerOptions {
  store: Store;
  deliver: (delivery: WakeupDelivery) => Promise<DeliveryOutcome>;
  revalidate?: (delivery: WakeupDelivery) => { ok: true } | { ok: false; blockedReason: string };
  enabled?: () => boolean;
  now?: () => number;
  limits?: Partial<Pick<typeof BACKGROUND_SCHEDULER_LIMITS, "tickMs" | "dueBatchLimit" | "leaseMs" | "heartbeatMs" | "retryAttempts" | "retryDelaysMs">>;
}

const wakeupRecordSchema = wakeupV1Schema.extend({
  nextDueAtMs: z.number().int().nullable(),
  lastProcessedDueAtMs: z.number().int().nullable(),
  paused: z.boolean(),
  skippedTotal: z.number().int().nonnegative(),
  lastRunAtMs: z.number().int().nullable(),
  blockedReason: z.string().min(1).nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
const skippedRangeSchema = z.strictObject({
  wakeupId: z.string().min(1).max(200),
  scheduleRevision: z.number().int().positive(),
  firstDueAtMs: z.number().int(),
  lastDueAtMs: z.number().int(),
  intervalMs: z.number().int().positive(),
  nextDueAtMs: z.number().int(),
  createdAt: z.string().min(1),
  turn: z.number().int().nonnegative(),
});
const admissionSchema = z.strictObject({
  occurrenceKey: z.string().min(1).max(600),
  admissionId: z.string().min(1).max(200),
  wakeupId: z.string().min(1).max(200),
  admittedAt: z.string().min(1),
});

function invalidSchedulerState(): never {
  throw new HarnessError("BACKGROUND_STORE_INVALID", "Durable background scheduler state is invalid.");
}
function parseSchedulerState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidSchedulerState();
  return parsed.data;
}
function parseSchedulerJson(body: string): unknown {
  try { return JSON.parse(body); }
  catch { invalidSchedulerState(); }
}
function checkedOccurrence(value: unknown): BackgroundOccurrenceV1 {
  const occurrence = parseSchedulerState(backgroundOccurrenceV1Schema, value);
  const canonicalKey = occurrence.hostEventId !== null && occurrence.scheduledDueAtMs === null
    ? occurrenceKeyForEvent(occurrence.wakeupId, occurrence.scheduleRevision, occurrence.hostEventId)
    : occurrence.hostEventId === null && occurrence.scheduledDueAtMs !== null
      ? occurrenceKeyForTime(occurrence.wakeupId, occurrence.scheduleRevision, occurrence.scheduledDueAtMs)
      : null;
  if (canonicalKey !== occurrence.occurrenceKey) invalidSchedulerState();
  return occurrence;
}

interface SkippedRange {
  wakeupId: string;
  scheduleRevision: number;
  firstDueAtMs: number;
  lastDueAtMs: number;
  intervalMs: number;
  nextDueAtMs: number;
  createdAt: string;
  turn: number;
}

const SKIPPED_RANGE_KIND = "backgroundOccurrenceBackfill";
const CLAIM_SKIP_LIMIT = 64;
const BACKFILL_SKIP_LIMIT = 256;

const iso = (ms: number) => new Date(ms).toISOString();

/** Subtracting two safe timestamps can exceed safe integer precision. */
function anchoredDue(anchorMs: number, intervalMs: number, stamp: number, next: boolean): number | null {
  if (stamp <= anchorMs) return anchorMs;
  const anchor = BigInt(anchorMs), interval = BigInt(intervalMs);
  const elapsed = BigInt(stamp) - anchor;
  const slots = (elapsed + (next ? interval - 1n : 0n)) / interval;
  const due = Number(anchor + slots * interval);
  return Number.isSafeInteger(due) ? due : null;
}

export async function waitForBackgroundDrain(work: Promise<unknown>, boundedMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([work, new Promise<void>(resolve => { timer = setTimeout(resolve, boundedMs); })]);
  } finally {
    clearTimeout(timer);
  }
}

export class DurableWakeupScheduler {
  private readonly store: Store;
  private readonly now: () => number;
  private readonly deliver: (delivery: WakeupDelivery) => Promise<DeliveryOutcome>;
  private readonly revalidate?: WakeupSchedulerOptions["revalidate"];
  private readonly enabled: () => boolean;
  private readonly limits: typeof BACKGROUND_SCHEDULER_LIMITS;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private draining = false;
  private readonly inFlight = new Map<string, { wakeupId: string; promise: Promise<void>; claimGeneration: number; scheduleRevision: number }>();
  // Resume a full page on the next tick. A malformed or in-flight candidate
  // may remain due across ticks; it must not permanently consume the budget.
  private dueCursor: { dueAt: number; rowId: number } | null = null;
  private expiredCursor: number | null = null;
  private entityRow(kind: string, id: string): { value: unknown } | null {
    const row = this.store.db.prepare("SELECT body FROM entities WHERE kind=? AND id=?").get(kind, id) as { body: string } | undefined;
    return row ? { value: parseSchedulerJson(row.body) } : null;
  }
  private entityRows(kind: string): { id: string; value: unknown }[] {
    return (this.store.db.prepare("SELECT id, body FROM entities WHERE kind=? ORDER BY rowid").all(kind) as { id: string; body: string }[])
      .map(row => ({ id: row.id, value: parseSchedulerJson(row.body) }));
  }
  private recoveryOccurrences(): BackgroundOccurrenceV1[] {
    return (this.store.db.prepare("SELECT id, body FROM entities WHERE kind='backgroundOccurrence' ORDER BY rowid").all() as { id: string; body: string }[]).flatMap(row => {
      let value: unknown;
      try { value = JSON.parse(row.body); } catch { return []; }
      if (!value || typeof value !== "object" || Array.isArray(value)) return [];
      const state = (value as { state?: unknown }).state;
      if (!["PENDING", "CLAIMED", "DELIVERED", "SKIPPED", "CANCELLED", "UNKNOWN"].includes(String(state))) return [];
      if (state !== "CLAIMED" || (value as { dispatch?: unknown }).dispatch !== "DISPATCHED_UNCONFIRMED") return [];
      const occurrence = checkedOccurrence(value);
      if (occurrence.occurrenceKey !== row.id) invalidSchedulerState();
      return [occurrence];
    });
  }
  private recoveryWakeups(): WakeupRecord[] {
    return (this.store.db.prepare("SELECT id, body FROM entities WHERE kind='backgroundWakeup' ORDER BY rowid").all() as { id: string; body: string }[]).flatMap(row => {
      let value: unknown;
      try { value = JSON.parse(row.body); } catch { return []; }
      if (!value || typeof value !== "object" || Array.isArray(value)) return [];
      if ((value as { state?: unknown }).state !== "PENDING") return [];
      const wakeup = parseSchedulerState(wakeupRecordSchema, value);
      if (wakeup.wakeupId !== row.id) invalidSchedulerState();
      return [wakeup];
    });
  }
  private heldOccurrences(wakeupId: string): BackgroundOccurrenceV1[] {
    return (this.store.db.prepare("SELECT id, body FROM entities WHERE kind='backgroundOccurrence' ORDER BY rowid").all() as { id: string; body: string }[]).flatMap(row => {
      let value: unknown;
      try { value = JSON.parse(row.body); } catch { return []; }
      if (!value || typeof value !== "object" || Array.isArray(value)) return [];
      const candidate = value as { wakeupId?: unknown; state?: unknown; dispatch?: unknown };
      if (candidate.wakeupId !== wakeupId || candidate.state !== "PENDING" || candidate.dispatch !== "NOT_DISPATCHED") return [];
      const occurrence = checkedOccurrence(value);
      if (occurrence.occurrenceKey !== row.id) invalidSchedulerState();
      return [occurrence];
    });
  }

  private recoveryClaimedWakeup(wakeupId: string): WakeupRecord | null {
    const row = this.store.db.prepare("SELECT body FROM entities WHERE kind='backgroundWakeup' AND id=?").get(wakeupId) as { body: string } | undefined;
    if (!row) return null;
    let value: unknown;
    try { value = JSON.parse(row.body); } catch { return null; }
    if (!value || typeof value !== "object" || Array.isArray(value) || (value as { state?: unknown }).state !== "CLAIMED") return null;
    const wakeup = parseSchedulerState(wakeupRecordSchema, value);
    if (wakeup.wakeupId !== wakeupId) invalidSchedulerState();
    return wakeup;
  }

  private getWakeup(wakeupId: string): WakeupRecord | null {
    const row = this.entityRow("backgroundWakeup", wakeupId);
    if (row === null) return null;
    const wakeup = parseSchedulerState(wakeupRecordSchema, row.value);
    if (wakeup.wakeupId !== wakeupId) invalidSchedulerState();
    return wakeup;
  }
  private allWakeups(): WakeupRecord[] {
    return this.entityRows("backgroundWakeup").map(({ id, value }) => {
      const wakeup = parseSchedulerState(wakeupRecordSchema, value);
      if (wakeup.wakeupId !== id) invalidSchedulerState();
      return wakeup;
    });
  }
  private getOccurrence(key: string): BackgroundOccurrenceV1 | null {
    const row = this.entityRow("backgroundOccurrence", key);
    if (row === null) return null;
    const occurrence = checkedOccurrence(row.value);
    if (occurrence.occurrenceKey !== key) invalidSchedulerState();
    return occurrence;
  }
  private allOccurrences(): BackgroundOccurrenceV1[] {
    return this.entityRows("backgroundOccurrence").map(({ id, value }) => {
      const occurrence = checkedOccurrence(value);
      if (occurrence.occurrenceKey !== id) invalidSchedulerState();
      return occurrence;
    });
  }
  private getSkippedRange(id: string): SkippedRange | null {
    const row = this.entityRow(SKIPPED_RANGE_KIND, id);
    if (row === null) return null;
    const range = parseSchedulerState(skippedRangeSchema, row.value);
    if (id !== occurrenceKeyForTime(range.wakeupId, range.scheduleRevision, range.firstDueAtMs)) invalidSchedulerState();
    return range;
  }
  private getAdmission(key: string): z.infer<typeof admissionSchema> | null {
    const row = this.entityRow("backgroundAdmission", key);
    if (row === null) return null;
    const admission = parseSchedulerState(admissionSchema, row.value);
    if (admission.occurrenceKey !== key) invalidSchedulerState();
    return admission;
  }
  private admissionForOccurrence(occurrence: BackgroundOccurrenceV1): z.infer<typeof admissionSchema> | null {
    const admission = this.getAdmission(occurrence.occurrenceKey);
    if (occurrence.admissionId === null) {
      if (admission) invalidSchedulerState();
      return null;
    }
    if (!admission || admission.admissionId !== occurrence.admissionId || admission.wakeupId !== occurrence.wakeupId) invalidSchedulerState();
    return admission;
  }

  constructor(options: WakeupSchedulerOptions) {
    this.store = options.store;
    this.deliver = options.deliver;
    this.revalidate = options.revalidate;
    this.enabled = options.enabled ?? (() => true);
    this.now = options.now ?? (() => Date.now());
    this.limits = { ...BACKGROUND_SCHEDULER_LIMITS, ...options.limits };
  }

  start(): void {
    if (this.tickTimer || this.draining) return;
    this.tickTimer = setInterval(() => { void this.tick().catch(() => {}); }, this.limits.tickMs);
    this.tickTimer.unref();
    this.heartbeatTimer = setInterval(() => this.heartbeat(), this.limits.heartbeatMs);
    this.heartbeatTimer.unref();
  }
  stop(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.tickTimer = null; this.heartbeatTimer = null;
  }

  register(command: HostCommand, input: { wakeupId?: string; taskId: string; trigger: unknown; scheduleTimezone?: string | null; deadlineMs?: number }): WakeupRecord {
    return this.store.command(command, () => this.registerRecord(input)).result as WakeupRecord;
  }

  /** Transaction-safe registration for callers already inside a Store write. */
  registerRecord(input: { wakeupId?: string; taskId: string; trigger: unknown; scheduleTimezone?: string | null; deadlineMs?: number }): WakeupRecord {
    let trigger: WakeupTriggerV1;
    try { trigger = wakeupTriggerSchema.parse(input.trigger); }
    catch { throw new HarnessError("SCHEDULE_KIND_UNSUPPORTED", "Only UTC one-shot, UTC interval and allowlisted host events are supported."); }
    {
      const stamp = this.now(), wakeupId = input.wakeupId ?? randomUUID();
      if (this.getWakeup(wakeupId)) throw new HarnessError("DUPLICATE_COMMAND", "Wakeup already registered.");
      const nextDueAtMs = trigger.kind === "AT_UTC" ? trigger.dueAtMs
        : trigger.kind === "INTERVAL_UTC" ? anchoredDue(trigger.anchorMs, trigger.intervalMs, stamp, true)
        : null;
      const v1 = wakeupV1Schema.parse({
        wakeupId, taskId: input.taskId, scheduleRevision: 1, trigger,
        scheduleTimezone: input.scheduleTimezone ?? null, occurrenceKey: null,
        state: "PENDING", claimGeneration: 0, leaseExpiresAtMs: null,
        deadlineMs: input.deadlineMs ?? stamp + 24 * 60 * 60 * 1000,
      });
      const record: WakeupRecord = {
        ...v1, nextDueAtMs, lastProcessedDueAtMs: null, paused: false, skippedTotal: 0,
        lastRunAtMs: null, blockedReason: null, createdAt: iso(stamp), updatedAt: iso(stamp),
      };
      this.store.put("backgroundWakeup", wakeupId, null, record);
      return record;
    }
  }

  /** Host events are allowlisted and correlated by exact key; the payload is
   * never execution authority. */
  hostEvent(eventKind: string, correlationKey: string, hostEventId: string): WakeupDelivery[] {
    if (this.draining || !this.enabled()) return [];
    if (!(BACKGROUND_HOST_EVENTS as readonly string[]).includes(eventKind))
      throw new HarnessError("SCHEDULE_KIND_UNSUPPORTED", "Host event is not allowlisted.");
    const claimed: WakeupDelivery[] = [];
    let claimFailure: unknown;
    for (const wakeup of this.allWakeups()) {
      if (wakeup.paused || wakeup.state === "CANCELLED" || wakeup.state === "DELIVERED" || wakeup.state === "BLOCKED") continue;
      if (wakeup.trigger.kind !== "HOST_EVENT" || wakeup.trigger.eventKind !== eventKind || wakeup.trigger.correlationKey !== correlationKey) continue;
      const key = occurrenceKeyForEvent(wakeup.wakeupId, wakeup.scheduleRevision, hostEventId);
      let delivery: WakeupDelivery | null = null;
      try { delivery = this.claimOccurrence(wakeup.wakeupId, key, { hostEventId, scheduledDueAtMs: null }); }
      catch (error) { if ((error as HarnessError)?.code !== "BACKGROUND_STORE_INVALID") throw error; claimFailure ??= error; }
      if (delivery) claimed.push(delivery);
    }
    for (const delivery of claimed) this.dispatch(delivery);
    if (claimFailure) throw claimFailure;
    return claimed;
  }

  async tick(): Promise<WakeupDelivery[]> {
    if (this.draining || !this.enabled()) return [];
    const stamp = this.now(), claimed: WakeupDelivery[] = [];
    let claimFailure: unknown;
    const due = this.store.dueWakeupRows(stamp, this.limits.dueBatchLimit, this.dueCursor);
    for (const row of due) {
      try {
        const delivery = this.claimDueWakeup(row, stamp);
        if (delivery) claimed.push(delivery);
      } catch (error) {
        if ((error as HarnessError)?.code !== "BACKGROUND_STORE_INVALID") throw error;
        claimFailure ??= error;
      }
    }
    const last = due.at(-1);
    this.dueCursor = last && due.length === this.limits.dueBatchLimit && claimed.length < due.length
      ? { dueAt: last.dueAt, rowId: last.rowId } : null;
    for (const delivery of claimed) this.dispatch(delivery);
    // Reconcile expired claims within the same bounded inspection: a lease
    // expiry after an uncertain dispatch never authorizes a second submit.
    // S01: at most 50 due records inspected per tick, shared across new due
    // wakeups and expired claims needing reconciliation.
    const remaining = this.limits.dueBatchLimit - due.length;
    for (const row of this.expiredOccurrences(stamp, remaining)) {
      try {
        const delivery = this.recoverExpiredOccurrence(row);
        if (delivery) { claimed.push(delivery); this.dispatch(delivery); }
      } catch (error) {
        if ((error as HarnessError)?.code !== "BACKGROUND_STORE_INVALID") throw error;
        claimFailure ??= error;
      }
    }
    this.materializeSkippedRange();
    if (this.store.hasInvalidSchedulerJson()) invalidSchedulerState();
    if (claimFailure) throw claimFailure;
    return claimed;
  }

  private claimDueWakeup(row: SchedulerRow, stamp: number): WakeupDelivery | null {
    const wakeup = parseSchedulerState(wakeupRecordSchema, parseSchedulerJson(row.body));
    if (wakeup.wakeupId !== row.id) invalidSchedulerState();
    const trigger = wakeup.trigger;
    if (trigger.kind === "AT_UTC")
      return this.claimOccurrence(wakeup.wakeupId, occurrenceKeyForTime(wakeup.wakeupId, wakeup.scheduleRevision, trigger.dueAtMs), { scheduledDueAtMs: trigger.dueAtMs, hostEventId: null });
    if (trigger.kind !== "INTERVAL_UTC" || stamp < trigger.anchorMs) return null;
    // Admit only the latest anchored instant on a forward jump. Earlier
    // missed slots are recorded as skipped; consumed keys cannot redeliver.
    const latestDue = anchoredDue(trigger.anchorMs, trigger.intervalMs, stamp, false);
    if (latestDue === null) return null;
    return this.claimOccurrence(wakeup.wakeupId, occurrenceKeyForTime(wakeup.wakeupId, wakeup.scheduleRevision, latestDue), { scheduledDueAtMs: latestDue, hostEventId: null, intervalAnchor: trigger });
  }

  private recoverExpiredOccurrence(row: SchedulerRow): WakeupDelivery | null {
    const occurrence = checkedOccurrence(parseSchedulerJson(row.body));
    if (occurrence.occurrenceKey !== row.id) invalidSchedulerState();
    const wakeup = this.getWakeup(occurrence.wakeupId);
    if (!wakeup || wakeup.paused || wakeup.state === "CANCELLED" || wakeup.state === "DELIVERED" || wakeup.state === "BLOCKED") return null;
    if (occurrence.dispatch !== "NOT_DISPATCHED") {
      this.store.internal("background.occurrence.expired", null, () => {
        const current = this.getOccurrence(occurrence.occurrenceKey);
        if (!current || current.state !== "CLAIMED") return;
        this.store.put("backgroundOccurrence", occurrence.occurrenceKey, null, { ...current, state: "UNKNOWN", leaseExpiresAtMs: null, updatedAt: iso(this.now()) });
        const owner = this.getWakeup(occurrence.wakeupId);
        if (owner?.state === "CLAIMED" && owner.occurrenceKey === occurrence.occurrenceKey) this.store.put("backgroundWakeup", owner.wakeupId, null, { ...owner, state: "PENDING", leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: iso(this.now()) });
      });
      return null;
    }
    return this.claimOccurrence(wakeup.wakeupId, occurrence.occurrenceKey, {
      scheduledDueAtMs: occurrence.scheduledDueAtMs, hostEventId: occurrence.hostEventId,
      ...(wakeup.trigger.kind === "INTERVAL_UTC" ? { intervalAnchor: wakeup.trigger } : {}),
    });
  }

  /** The skipped ledger can be large. Limit lease reads before decoding rows. */
  private expiredOccurrences(stamp: number, limit: number): SchedulerRow[] {
    if (limit <= 0) return [];
    const rows = this.store.expiredWakeupOccurrenceRows(stamp, limit, this.expiredCursor);
    this.expiredCursor = rows.length === limit ? rows[rows.length - 1]!.rowId : null;
    return rows;
  }

  /** Materialize one bounded slice. The cursor and its rows share the transaction. */
  private materializeSkippedRange(): void {
    const next = this.store.db.prepare(`
      SELECT id FROM entities INDEXED BY wakeup_backfill_turn WHERE kind = 'backgroundOccurrenceBackfill'
      ORDER BY ${sqlJson('body', '$.turn')}, rowid LIMIT 1
    `).get() as { id: string } | undefined;
    if (!next) return;
    this.store.internal("background.occurrence.backfill", null, () => {
      const range = this.getSkippedRange(next.id);
      if (!range) return;
      const cursor = this.writeSkipped(range, BACKFILL_SKIP_LIMIT);
      if (cursor === null) this.store.remove(SKIPPED_RANGE_KIND, next.id);
      else this.store.put(SKIPPED_RANGE_KIND, next.id, null, { ...range, nextDueAtMs: cursor, turn: this.store.sequence + 1 });
    });
  }

  private writeSkipped(range: SkippedRange, limit: number): number | null {
    const { wakeupId, scheduleRevision, lastDueAtMs, intervalMs, createdAt } = range;
    let due = range.nextDueAtMs;
    for (let count = 0; count < limit && due <= lastDueAtMs; count++, due += intervalMs) {
      const key = occurrenceKeyForTime(wakeupId, scheduleRevision, due);
      if (this.getOccurrence(key)) continue;
      this.store.put("backgroundOccurrence", key, null, backgroundOccurrenceV1Schema.parse({
        occurrenceKey: key, wakeupId, scheduleRevision, scheduledDueAtMs: due, hostEventId: null,
        state: "SKIPPED", dispatch: "NOT_DISPATCHED", claimGeneration: 0, admissionId: null,
        leaseExpiresAtMs: null, createdAt, updatedAt: createdAt,
      }));
    }
    return due <= lastDueAtMs ? due : null;
  }

  /** One synchronous claim transaction per occurrence. Re-reads inside the
   * transaction so two racing schedulers produce exactly one admission. */
  private claimOccurrence(wakeupId: string, key: string, input: { scheduledDueAtMs: number | null; hostEventId: string | null; intervalAnchor?: { anchorMs: number; intervalMs: number } }): WakeupDelivery | null {
    return this.store.internal("background.occurrence.claimed", null, () => {
      const wakeup = this.getWakeup(wakeupId);
      if (!wakeup || wakeup.paused || wakeup.state === "CANCELLED" || wakeup.state === "DELIVERED" || wakeup.state === "BLOCKED") return null;
      const expectedKey = input.scheduledDueAtMs !== null
        ? occurrenceKeyForTime(wakeupId, wakeup.scheduleRevision, input.scheduledDueAtMs)
        : input.hostEventId !== null ? occurrenceKeyForEvent(wakeupId, wakeup.scheduleRevision, input.hostEventId) : null;
      if (key !== expectedKey) return null;
      const stamp = this.now();
      let occurrence = this.getOccurrence(key);
      // An expired existing lease may be reclaimed. Creating a new row behind
      // the durable cadence would instead revive an occurrence already skipped.
      if (!occurrence && input.intervalAnchor && input.scheduledDueAtMs !== null
        && wakeup.nextDueAtMs !== null && input.scheduledDueAtMs < wakeup.nextDueAtMs) return null;
      if (occurrence) {
        if (occurrence.state === "DELIVERED" || occurrence.state === "SKIPPED" || occurrence.state === "CANCELLED" || occurrence.state === "UNKNOWN") return null;
        if (occurrence.state === "CLAIMED") {
          if (occurrence.leaseExpiresAtMs !== null && occurrence.leaseExpiresAtMs > stamp) return null;
          if (occurrence.dispatch !== "NOT_DISPATCHED") {
            // Lease expiry alone never proves a previous dispatch did not occur.
            const unknown: BackgroundOccurrenceV1 = { ...occurrence, state: "UNKNOWN", leaseExpiresAtMs: null, updatedAt: iso(stamp) };
            this.store.put("backgroundOccurrence", key, null, unknown);
            if (wakeup.occurrenceKey === key)
              this.store.put("backgroundWakeup", wakeupId, null, { ...wakeup, state: "PENDING", leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: iso(stamp) });
            return null;
          }
          occurrence = { ...occurrence, claimGeneration: occurrence.claimGeneration + 1, leaseExpiresAtMs: stamp + this.limits.leaseMs, updatedAt: iso(stamp) };
        } else {
          occurrence = { ...occurrence, state: "CLAIMED", claimGeneration: occurrence.claimGeneration + 1, leaseExpiresAtMs: stamp + this.limits.leaseMs, updatedAt: iso(stamp) };
        }
      } else {
        occurrence = backgroundOccurrenceV1Schema.parse({
          occurrenceKey: key, wakeupId, scheduleRevision: wakeup.scheduleRevision,
          scheduledDueAtMs: input.scheduledDueAtMs, hostEventId: input.hostEventId,
          state: "CLAIMED", dispatch: "NOT_DISPATCHED", claimGeneration: 1, admissionId: null,
          leaseExpiresAtMs: stamp + this.limits.leaseMs, createdAt: iso(stamp), updatedAt: iso(stamp),
        });
      }
      this.admissionForOccurrence(occurrence);
      // Lease recovery may reclaim an earlier firing after a newer interval
      // has already advanced the cadence. Reclaim only the old occurrence.
      if (input.intervalAnchor && input.scheduledDueAtMs !== null && wakeup.lastProcessedDueAtMs !== null && input.scheduledDueAtMs < wakeup.lastProcessedDueAtMs) {
        this.store.put("backgroundOccurrence", key, null, occurrence);
        return { wakeup, occurrence };
      }
      let nextDueAtMs = wakeup.nextDueAtMs, skippedTotal = wakeup.skippedTotal, lastProcessedDueAtMs = wakeup.lastProcessedDueAtMs;
      if (input.intervalAnchor && input.scheduledDueAtMs !== null) {
        const { anchorMs, intervalMs } = input.intervalAnchor;
        const previousDue = Math.max(wakeup.nextDueAtMs ?? anchorMs, wakeup.lastProcessedDueAtMs !== null ? wakeup.lastProcessedDueAtMs + intervalMs : anchorMs);
        // The initial anchor does not count as a skipped interval.
        const firstDueAtMs = Math.max(previousDue, anchorMs + intervalMs);
        if (firstDueAtMs < input.scheduledDueAtMs) {
          const missed = Number((BigInt(input.scheduledDueAtMs) - BigInt(firstDueAtMs)) / BigInt(intervalMs));
          if (!Number.isSafeInteger(skippedTotal + missed)) {
            this.store.put("backgroundWakeup", wakeupId, null, {
              ...wakeup, state: "BLOCKED", blockedReason: "SCHEDULE_OCCURRENCE_LIMIT", updatedAt: iso(stamp),
            });
            return null;
          }
          skippedTotal += missed;
          const range: SkippedRange = {
            wakeupId, scheduleRevision: wakeup.scheduleRevision, firstDueAtMs,
            lastDueAtMs: input.scheduledDueAtMs - intervalMs, intervalMs,
            nextDueAtMs: firstDueAtMs, createdAt: iso(stamp), turn: this.store.sequence + 1,
          };
          const cursor = this.writeSkipped(range, CLAIM_SKIP_LIMIT);
          if (cursor !== null) {
            const rangeId = occurrenceKeyForTime(wakeupId, wakeup.scheduleRevision, firstDueAtMs);
            this.store.put(SKIPPED_RANGE_KIND, rangeId, null, { ...range, nextDueAtMs: cursor });
          }
        }
        const next = input.scheduledDueAtMs + intervalMs;
        nextDueAtMs = Number.isSafeInteger(next) ? next : null;
        lastProcessedDueAtMs = input.scheduledDueAtMs;
      } else if (wakeup.trigger.kind === "AT_UTC") {
        nextDueAtMs = null;
        lastProcessedDueAtMs = input.scheduledDueAtMs;
      }
      this.store.put("backgroundOccurrence", key, null, occurrence);
      const next: WakeupRecord = { ...wakeup, state: "CLAIMED", claimGeneration: wakeup.claimGeneration + 1, leaseExpiresAtMs: stamp + this.limits.leaseMs, occurrenceKey: key, nextDueAtMs, skippedTotal, lastProcessedDueAtMs, updatedAt: iso(stamp) };
      this.store.put("backgroundWakeup", wakeupId, null, next);
      return { wakeup: next, occurrence };
    }) as WakeupDelivery | null;
  }

  private dispatch(delivery: WakeupDelivery): void {
    const key = delivery.occurrence.occurrenceKey;
    const entry = { wakeupId: delivery.wakeup.wakeupId, promise: Promise.resolve(), claimGeneration: delivery.occurrence.claimGeneration, scheduleRevision: delivery.occurrence.scheduleRevision };
    entry.promise = this.dispatchOnce(delivery).catch(() => {}).finally(() => {
      if (this.inFlight.get(key) === entry) this.inFlight.delete(key);
    });
    this.inFlight.set(key, entry);
  }

  private async dispatchOnce(delivery: WakeupDelivery): Promise<void> {
    const key = delivery.occurrence.occurrenceKey;
    const current = this.getWakeup(delivery.wakeup.wakeupId);
    if (!current || current.paused || current.state === "CANCELLED") {
      this.store.internal("background.occurrence.cancelled", null, () => {
        if (!this.setOccurrenceIfCurrentClaim(key, delivery.occurrence.claimGeneration, { state: "CANCELLED", leaseExpiresAtMs: null })) return;
        const wakeup = this.getWakeup(delivery.wakeup.wakeupId);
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
        const wakeup = this.getWakeup(delivery.wakeup.wakeupId);
        if (wakeup?.state === "CLAIMED" && wakeup.occurrenceKey === key) this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: "BLOCKED", blockedReason: revalidation.blockedReason, leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: iso(this.now()) });
      });
      return;
    }
    // Persist the dispatch intent and the single admission receipt before any
    // executor call. A crash after this point is uncertain, never replayable.
    const admitted = this.store.internal("background.occurrence.admitted", null, () => {
      const occurrence = this.getOccurrence(key);
      if (!occurrence || occurrence.state !== "CLAIMED" || occurrence.dispatch !== "NOT_DISPATCHED") return null;
      // One admission receipt per occurrence key: a proven NOT_DISPATCHED
      // reconciliation reuses the original receipt identity.
      const priorAdmission = this.admissionForOccurrence(occurrence);
      const admissionId = priorAdmission?.admissionId ?? randomUUID();
      const next: BackgroundOccurrenceV1 = { ...occurrence, dispatch: "DISPATCHED_UNCONFIRMED", admissionId, updatedAt: iso(this.now()) };
      this.store.put("backgroundOccurrence", key, null, next);
      if (!priorAdmission) this.store.put("backgroundAdmission", key, null, { occurrenceKey: key, admissionId, wakeupId: occurrence.wakeupId, admittedAt: iso(this.now()) });
      return next;
    }) as BackgroundOccurrenceV1 | null;
    if (!admitted) return;
    const attempts = this.limits.retryAttempts;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      let outcome: DeliveryOutcome;
      const currentWakeup = this.getWakeup(delivery.wakeup.wakeupId) ?? delivery.wakeup;
      try { outcome = await this.deliver({ wakeup: currentWakeup, occurrence: admitted }); }
      catch (error) {
        const code = (error as HarnessError)?.code;
        outcome = code === "OPERATION_OUTCOME_UNKNOWN" ? { status: "UNCERTAIN", reason: error instanceof Error ? error.message : String(error) } : { status: "FAILED", error: error instanceof Error ? error.message : String(error) };
      }
      if (outcome.status === "DELIVERED") {
        this.store.internal("background.occurrence.delivered", null, () => {
          if (!this.setOccurrenceIfCurrentClaim(key, admitted.claimGeneration, { state: "DELIVERED", dispatch: "RECEIPT_CONFIRMED", leaseExpiresAtMs: null })) return;
          const wakeup = this.getWakeup(delivery.wakeup.wakeupId);
          if (!wakeup || wakeup.scheduleRevision !== admitted.scheduleRevision || wakeup.state === "CANCELLED") return;
          const stamp = this.now();
          const lastRunAtMs = Math.max(wakeup.lastRunAtMs ?? stamp, stamp);
          if (wakeup.state === "CLAIMED" && wakeup.occurrenceKey === key) {
            this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: wakeup.trigger.kind === "AT_UTC" ? "DELIVERED" : "PENDING", leaseExpiresAtMs: null, occurrenceKey: null, lastRunAtMs, blockedReason: null, updatedAt: iso(stamp) });
          } else if (wakeup.trigger.kind === "INTERVAL_UTC" && wakeup.lastRunAtMs !== lastRunAtMs) {
            // A successful older occurrence contributes history, not ownership.
            this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, lastRunAtMs, updatedAt: iso(stamp) });
          }
        });
        return;
      }
      if (outcome.status === "UNCERTAIN") {
        this.store.internal("background.occurrence.unknown", null, () => {
          if (!this.setOccurrenceIfCurrentClaim(key, admitted.claimGeneration, { state: "UNKNOWN", leaseExpiresAtMs: null })) return;
          const wakeup = this.getWakeup(delivery.wakeup.wakeupId);
          if (wakeup?.state === "CLAIMED" && wakeup.occurrenceKey === key) this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: "PENDING", leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: iso(this.now()) });
        });
        return;
      }
      if (outcome.status === "BLOCKED") {
        // Same deferral rule as the revalidation path: a human wait holds the
        // firing for redelivery; any other block consumes it.
        const held = outcome.blockedReason === "WAITING_HUMAN";
        this.store.internal("background.occurrence.blocked", null, () => {
          if (!this.setOccurrenceIfCurrentClaim(key, admitted.claimGeneration, held ? { state: "PENDING", dispatch: "NOT_DISPATCHED", leaseExpiresAtMs: null } : { state: "CANCELLED", leaseExpiresAtMs: null })) return;
          const wakeup = this.getWakeup(delivery.wakeup.wakeupId);
          if (wakeup?.state === "CLAIMED" && wakeup.occurrenceKey === key) this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: "BLOCKED", blockedReason: outcome.blockedReason, leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: iso(this.now()) });
        });
        return;
      }
      // S11: only host-classified transient read failures retry, with fixed
      // 1000ms/2000ms delays. Cancellation/authorization/validation failures
      // and uncertain nonreplayable dispatches never retry.
      if (!outcome.transient || attempt >= attempts) {
        this.store.internal("background.occurrence.blocked", null, () => {
          if (!this.setOccurrenceIfCurrentClaim(key, admitted.claimGeneration, { state: "CANCELLED", leaseExpiresAtMs: null })) return;
          const wakeup = this.getWakeup(delivery.wakeup.wakeupId);
          if (wakeup?.state === "CLAIMED" && wakeup.occurrenceKey === key) this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: "BLOCKED", blockedReason: "DELIVERY_FAILED", leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: iso(this.now()) });
        });
        return;
      }
      const delay = this.limits.retryDelaysMs[attempt - 1] ?? 2_000;
      await new Promise(resolve => setTimeout(resolve, delay));
      if (this.draining) {
        this.store.internal("background.occurrence.unknown", null, () => {
          if (!this.setOccurrenceIfCurrentClaim(key, admitted.claimGeneration, { state: "UNKNOWN", leaseExpiresAtMs: null })) return;
          const wakeup = this.getWakeup(admitted.wakeupId);
          if (wakeup?.state === "CLAIMED" && wakeup.occurrenceKey === key)
            this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: "PENDING", leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: iso(this.now()) });
        });
        return;
      }
      const still = this.getOccurrence(key);
      if (!still || still.state !== "CLAIMED" || still.claimGeneration !== admitted.claimGeneration) return;
      const wakeup = this.getWakeup(admitted.wakeupId);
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
            this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: "PENDING", leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: iso(this.now()) });
        });
        return;
      }
    }
  }

  /** A cancelled occurrence remains historical, so re-arming one-shot work
   * needs a fresh revision/key rather than reusing the cancelled receipt key. */
  private pendingAfterCancelledClaim(wakeup: WakeupRecord, stamp: number): WakeupRecord {
    const rearmAtUtc = wakeup.trigger.kind === "AT_UTC" ? wakeup.trigger.dueAtMs : null;
    return {
      ...wakeup,
      state: "PENDING",
      scheduleRevision: rearmAtUtc !== null ? wakeup.scheduleRevision + 1 : wakeup.scheduleRevision,
      nextDueAtMs: rearmAtUtc ?? wakeup.nextDueAtMs,
      leaseExpiresAtMs: null,
      occurrenceKey: null,
      updatedAt: iso(stamp),
    };
  }

  private setOccurrenceIfCurrentClaim(key: string, claimGeneration: number, patch: Partial<BackgroundOccurrenceV1>): boolean {
    const occurrence = this.getOccurrence(key);
    if (!occurrence || occurrence.state !== "CLAIMED" || occurrence.claimGeneration !== claimGeneration) return false;
    this.store.put("backgroundOccurrence", key, null, { ...occurrence, ...patch, updatedAt: iso(this.now()) });
    return true;
  }

  private heartbeat(): void {
    if (this.draining) return;
    const stamp = this.now();
    for (const [key, owner] of this.inFlight) {
      try {
        this.store.internal("background.occurrence.heartbeat", null, () => {
          const occurrence = this.getOccurrence(key);
          const wakeup = this.getWakeup(owner.wakeupId);
          if (!occurrence || occurrence.state !== "CLAIMED" || occurrence.claimGeneration !== owner.claimGeneration || occurrence.scheduleRevision !== owner.scheduleRevision) return;
          if (!wakeup || wakeup.state !== "CLAIMED" || wakeup.occurrenceKey !== key || wakeup.scheduleRevision !== owner.scheduleRevision) return;
          this.store.put("backgroundOccurrence", key, null, { ...occurrence, leaseExpiresAtMs: stamp + this.limits.leaseMs, updatedAt: iso(stamp) });
          this.store.put("backgroundWakeup", owner.wakeupId, null, { ...wakeup, leaseExpiresAtMs: stamp + this.limits.leaseMs, updatedAt: iso(stamp) });
        });
      } catch {
        // A failed renewal leaves the durable lease unchanged. Expiry and
        // reconciliation still own recovery; keep renewing independent leases.
      }
    }
  }

  /** Restart reconciliation runs before any replacement delivery: an
   * uncertain dispatched occurrence becomes UNKNOWN and waits for an observed
   * receipt; a never-dispatched claim is reclaimable only after lease expiry. */
  recover(): void {
    this.store.internal("background.wakeups.recovered", null, () => {
      const stamp = this.now();
      for (const occurrence of this.recoveryOccurrences()) {
        if (occurrence.state !== "CLAIMED") continue;
        if (occurrence.dispatch === "DISPATCHED_UNCONFIRMED") {
          this.store.put("backgroundOccurrence", occurrence.occurrenceKey, null, { ...occurrence, state: "UNKNOWN", leaseExpiresAtMs: null, updatedAt: iso(stamp) });
          const wakeup = this.recoveryClaimedWakeup(occurrence.wakeupId);
          if (wakeup?.state === "CLAIMED" && wakeup.occurrenceKey === occurrence.occurrenceKey) this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: "PENDING", leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: iso(stamp) });
        }
      }
    });
    // A host interruption can strand a held firing: the resume committed the
    // wakeup PENDING but deliverHeld never claimed its deferred occurrence.
    // Redeliver every held occurrence bound to a live wakeup. Corruption in
    // one claim must not strand unrelated claims, but it still surfaces after
    // those healthy claims have been dispatched.
    let recoveryFailure: unknown;
    for (const wakeup of this.recoveryWakeups()) {
      try { this.deliverHeld(wakeup); }
      catch (error) {
        if ((error as HarnessError)?.code !== "BACKGROUND_STORE_INVALID") throw error;
        recoveryFailure ??= error;
      }
    }
    if (recoveryFailure) throw recoveryFailure;
  }

  reconcile(command: HostCommand, occurrenceKey: string, receipt: { observed: "DELIVERED" | "NOT_DISPATCHED"; receiptRef?: string }): BackgroundOccurrenceV1 {
    return this.store.command(command, () => {
      const occurrence = this.getOccurrence(occurrenceKey);
      if (!occurrence) throw new HarnessError("NOT_FOUND", "Occurrence unavailable.");
      if (occurrence.state !== "UNKNOWN" && !(occurrence.state === "CLAIMED" && occurrence.dispatch === "DISPATCHED_UNCONFIRMED"))
        throw new HarnessError("INVALID_INPUT", "Only an uncertain occurrence can be reconciled.");
      const stamp = this.now();
      const wakeup = this.getWakeup(occurrence.wakeupId);
      const cancelled = wakeup?.state === "CANCELLED";
      // Late evidence settles history, but cannot reverse an operator cancellation.
      const next: BackgroundOccurrenceV1 = receipt.observed === "DELIVERED"
        ? { ...occurrence, state: "DELIVERED", dispatch: "RECEIPT_CONFIRMED", leaseExpiresAtMs: null, updatedAt: iso(stamp) }
        : { ...occurrence, state: cancelled ? "CANCELLED" : "PENDING", dispatch: "NOT_DISPATCHED", leaseExpiresAtMs: null, updatedAt: iso(stamp) };
      this.store.put("backgroundOccurrence", occurrenceKey, null, next);
      if (wakeup && !cancelled) {
        const lastRunAtMs = receipt.observed === "DELIVERED" ? Math.max(wakeup.lastRunAtMs ?? stamp, stamp) : wakeup.lastRunAtMs;
        const anotherClaim = wakeup.state === "CLAIMED" && wakeup.occurrenceKey !== occurrenceKey;
        if (anotherClaim || wakeup.state === "BLOCKED") {
          // An older receipt may update history, not the live lease or a newer block.
          if (wakeup.trigger.kind === "INTERVAL_UTC" && lastRunAtMs !== wakeup.lastRunAtMs)
            this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, lastRunAtMs, updatedAt: iso(stamp) });
        } else {
          this.store.put("backgroundWakeup", wakeup.wakeupId, null, {
            ...wakeup,
            state: receipt.observed === "DELIVERED" && wakeup.trigger.kind === "AT_UTC" ? "DELIVERED" : "PENDING",
            nextDueAtMs: receipt.observed === "NOT_DISPATCHED" && wakeup.trigger.kind === "AT_UTC" ? wakeup.trigger.dueAtMs : wakeup.nextDueAtMs,
            lastRunAtMs, leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: iso(stamp),
          });
        }
      }
      return next;
    }).result as BackgroundOccurrenceV1;
  }

  pause(command: HostCommand, wakeupId: string): WakeupRecord {
    return this.store.command(command, () => this.pauseRecord(wakeupId)).result as WakeupRecord;
  }
  pauseRecord(wakeupId: string): WakeupRecord {
    const wakeup = this.requireWakeup(wakeupId);
    const next = { ...wakeup, paused: true, updatedAt: iso(this.now()) };
    this.store.put("backgroundWakeup", wakeupId, null, next);
    return next;
  }
  resume(command: HostCommand, wakeupId: string): WakeupRecord {
    const resumed = this.store.command(command, () => this.resumeRecord(this.requireWakeup(wakeupId), true)).result as WakeupRecord;
    this.deliverHeld(resumed);
    return resumed;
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
  private resumeRecord(wakeup: WakeupRecord, clearPaused: boolean): WakeupRecord {
    const unblocking = wakeup.state === "BLOCKED";
    const held = unblocking ? this.allOccurrences().some(item => item.wakeupId === wakeup.wakeupId && item.state === "PENDING" && item.dispatch === "NOT_DISPATCHED") : false;
    let next = { ...wakeup, paused: clearPaused ? false : wakeup.paused, state: unblocking ? "PENDING" : wakeup.state, blockedReason: unblocking ? null : wakeup.blockedReason, updatedAt: iso(this.now()) };
    if (unblocking && !held && wakeup.trigger.kind === "AT_UTC" && wakeup.nextDueAtMs === null)
      next = { ...next, scheduleRevision: wakeup.scheduleRevision + 1, nextDueAtMs: wakeup.trigger.dueAtMs };
    this.store.put("backgroundWakeup", wakeup.wakeupId, null, next);
    return next;
  }

  /** After an unblock, re-claim and dispatch any occurrence that was held
   * (PENDING, never dispatched) by the block. An operator-paused wakeup keeps
   * its firing held until the explicit resume, and a disabled feature never
   * executes — the occurrence stays durable for an enabled resume/recover. */
  private deliverHeld(wakeup: WakeupRecord): void {
    if (this.draining || !this.enabled() || wakeup.paused || wakeup.state !== "PENDING") return;
    let claimFailure: unknown;
    for (const occurrence of this.heldOccurrences(wakeup.wakeupId)) {
      let delivery: WakeupDelivery | null = null;
      try {
        delivery = this.claimOccurrence(wakeup.wakeupId, occurrence.occurrenceKey, {
          scheduledDueAtMs: occurrence.scheduledDueAtMs, hostEventId: occurrence.hostEventId,
          ...(wakeup.trigger.kind === "INTERVAL_UTC" ? { intervalAnchor: wakeup.trigger } : {}),
        });
      } catch (error) {
        if ((error as HarnessError)?.code !== "BACKGROUND_STORE_INVALID") throw error;
        claimFailure ??= error;
      }
      if (delivery) this.dispatch(delivery);
    }
    if (claimFailure) throw claimFailure;
  }

  /** Auto-resume only wakeups parked for a specific reason (for example a
   * human wait that has now been answered); operator-paused schedules keep
   * their pause, and otherwise-blocked schedules stay untouched. */
  resumeBlockedForWork(taskId: string, blockedReason: string): void {
    const resumed = this.store.internal("background.wakeups.resumedForWork", taskId, () => {
      const out: WakeupRecord[] = [];
      for (const wakeup of this.allWakeups()) {
        if (wakeup.taskId !== taskId || wakeup.state !== "BLOCKED" || wakeup.blockedReason !== blockedReason) continue;
        out.push(this.resumeRecord(wakeup, false));
      }
      return out;
    }) as WakeupRecord[];
    let claimFailure: unknown;
    for (const wakeup of resumed) {
      try { this.deliverHeld(wakeup); }
      catch (error) {
        if ((error as HarnessError)?.code !== "BACKGROUND_STORE_INVALID") throw error;
        claimFailure ??= error;
      }
    }
    if (claimFailure) throw claimFailure;
  }
  cancel(command: HostCommand, wakeupId: string): WakeupRecord {
    return this.store.command(command, () => this.cancelRecord(wakeupId)).result as WakeupRecord;
  }
  cancelRecord(wakeupId: string): WakeupRecord {
    const wakeup = this.requireWakeup(wakeupId);
    const stamp = this.now();
    for (const occurrence of this.allOccurrences().filter(item => item.wakeupId === wakeupId)) {
      if ((occurrence.state === "CLAIMED" || occurrence.state === "PENDING") && occurrence.dispatch === "NOT_DISPATCHED")
        this.store.put("backgroundOccurrence", occurrence.occurrenceKey, null, { ...occurrence, state: "CANCELLED", leaseExpiresAtMs: null, updatedAt: iso(stamp) });
    }
    const next: WakeupRecord = { ...wakeup, state: "CANCELLED", paused: true, nextDueAtMs: null, leaseExpiresAtMs: null, occurrenceKey: null, updatedAt: iso(stamp) };
    this.store.put("backgroundWakeup", wakeupId, null, next);
    return next;
  }

  private requireWakeup(wakeupId: string): WakeupRecord {
    const wakeup = this.getWakeup(wakeupId);
    if (!wakeup) throw new HarnessError("NOT_FOUND", "Wakeup unavailable.");
    return wakeup;
  }

  /** S12 shutdown: no new admission, cancel eligible work, bounded wait for
   * owned dispatch, record uncertainty. Never settles on disappearance. */
  async drain(boundedMs: number = BACKGROUND_SCHEDULER_LIMITS.shutdownDrainMs): Promise<{ cancelled: number; uncertain: number }> {
    this.draining = true;
    this.stop();
    let cancelled = 0;
    this.store.internal("background.wakeups.draining", null, () => {
      const stamp = this.now();
      for (const occurrence of this.allOccurrences()) {
        if (occurrence.state === "CLAIMED" && occurrence.dispatch === "NOT_DISPATCHED") {
          this.store.put("backgroundOccurrence", occurrence.occurrenceKey, null, { ...occurrence, state: "CANCELLED", leaseExpiresAtMs: null, updatedAt: iso(stamp) });
          const wakeup = this.getWakeup(occurrence.wakeupId);
          if (wakeup?.state === "CLAIMED" && wakeup.occurrenceKey === occurrence.occurrenceKey && wakeup.scheduleRevision === occurrence.scheduleRevision)
            this.store.put("backgroundWakeup", wakeup.wakeupId, null, this.pendingAfterCancelledClaim(wakeup, stamp));
          cancelled++;
        }
      }
    });
    const waiters = [...this.inFlight.values()].map(owner => owner.promise);
    let uncertain = 0;
    await waitForBackgroundDrain(Promise.allSettled(waiters), boundedMs);
    this.store.internal("background.wakeups.drained", null, () => {
      const stamp = this.now();
      for (const [key, owner] of this.inFlight) {
        if (!this.setOccurrenceIfCurrentClaim(key, owner.claimGeneration, { state: "UNKNOWN", leaseExpiresAtMs: null })) continue;
        const wakeup = this.getWakeup(owner.wakeupId);
        // Clear only the lease for this exact firing. A newer interval may
        // already own the schedule; the retained UNKNOWN receipt never retries.
        if (wakeup?.state === "CLAIMED" && wakeup.scheduleRevision === owner.scheduleRevision && wakeup.occurrenceKey === key)
          this.store.put("backgroundWakeup", wakeup.wakeupId, null, { ...wakeup, state: "PENDING", occurrenceKey: null, leaseExpiresAtMs: null, updatedAt: iso(stamp) });
        uncertain++;
      }
    });
    return { cancelled, uncertain };
  }

  get busy(): boolean { return this.inFlight.size > 0; }
  /** Display read: bounded to the UI schema cap. Lifecycle code must use
   * allSchedules() — a capped list can never drive pause or cancel. */
  schedules(): WakeupRecord[] {
    return this.allWakeups()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 200);
  }
  /** Unbounded inventory for lifecycle operations (pauseAll, cancelWork). */
  allSchedules(): WakeupRecord[] { return this.allWakeups(); }
  occurrences(wakeupId?: string): BackgroundOccurrenceV1[] {
    return this.allOccurrences().filter(item => wakeupId === undefined || item.wakeupId === wakeupId);
  }
}

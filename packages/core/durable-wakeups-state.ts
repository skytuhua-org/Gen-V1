import { z } from "zod";
import { HarnessError } from "../contracts/index.ts";
import { Store } from "../storage/store.ts";
import { checkedDurableState, parseDurableStateJson } from "../storage/durable-rows.ts";
import {
  occurrenceKeyForEvent,
  occurrenceKeyForTime,
  wakeupV1Schema,
  backgroundOccurrenceV1Schema,
  type BackgroundOccurrenceV1,
  type WakeupV1,
} from "../contracts/background-work.ts";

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

export const wakeupRecordSchema = wakeupV1Schema.extend({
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
export type WakeupAdmission = z.infer<typeof admissionSchema>;

export function invalidSchedulerState(): never {
  throw new HarnessError("BACKGROUND_STORE_INVALID", "Durable background scheduler state is invalid.");
}
export const parseSchedulerState = <T>(schema: z.ZodType<T>, value: unknown): T => checkedDurableState(schema, value, invalidSchedulerState);
export const parseSchedulerJson = (body: string): unknown => parseDurableStateJson(body, invalidSchedulerState);
export function checkedOccurrence(value: unknown): BackgroundOccurrenceV1 {
  const occurrence = parseSchedulerState(backgroundOccurrenceV1Schema, value);
  const canonicalKey = occurrence.hostEventId !== null && occurrence.scheduledDueAtMs === null
    ? occurrenceKeyForEvent(occurrence.wakeupId, occurrence.scheduleRevision, occurrence.hostEventId)
    : occurrence.hostEventId === null && occurrence.scheduledDueAtMs !== null
      ? occurrenceKeyForTime(occurrence.wakeupId, occurrence.scheduleRevision, occurrence.scheduledDueAtMs)
      : null;
  if (canonicalKey !== occurrence.occurrenceKey) invalidSchedulerState();
  return occurrence;
}

export interface SkippedRange {
  wakeupId: string;
  scheduleRevision: number;
  firstDueAtMs: number;
  lastDueAtMs: number;
  intervalMs: number;
  nextDueAtMs: number;
  createdAt: string;
  turn: number;
}

export const SKIPPED_RANGE_KIND = "backgroundOccurrenceBackfill";

function schedulerEntityRow(store: Store, kind: string, id: string): { value: unknown } | null {
  const row = store.db.prepare("SELECT body FROM entities WHERE kind=? AND id=?").get(kind, id) as { body: string } | undefined;
  return row ? { value: parseSchedulerJson(row.body) } : null;
}
function schedulerEntityRows(store: Store, kind: string): { id: string; value: unknown }[] {
  return (store.db.prepare("SELECT id, body FROM entities WHERE kind=? ORDER BY rowid").all(kind) as { id: string; body: string }[])
    .map(row => ({ id: row.id, value: parseSchedulerJson(row.body) }));
}
export function recoveryOccurrences(store: Store): BackgroundOccurrenceV1[] {
  return (store.db.prepare("SELECT id, body FROM entities WHERE kind='backgroundOccurrence' ORDER BY rowid").all() as { id: string; body: string }[]).flatMap(row => {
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
export function recoveryWakeups(store: Store): WakeupRecord[] {
  return (store.db.prepare("SELECT id, body FROM entities WHERE kind='backgroundWakeup' ORDER BY rowid").all() as { id: string; body: string }[]).flatMap(row => {
    let value: unknown;
    try { value = JSON.parse(row.body); } catch { return []; }
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    if ((value as { state?: unknown }).state !== "PENDING") return [];
    const wakeup = parseSchedulerState(wakeupRecordSchema, value);
    if (wakeup.wakeupId !== row.id) invalidSchedulerState();
    return [wakeup];
  });
}
export function heldOccurrences(store: Store, wakeupId: string): BackgroundOccurrenceV1[] {
  return (store.db.prepare("SELECT id, body FROM entities WHERE kind='backgroundOccurrence' ORDER BY rowid").all() as { id: string; body: string }[]).flatMap(row => {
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

export function recoveryClaimedWakeup(store: Store, wakeupId: string): WakeupRecord | null {
  const row = store.db.prepare("SELECT body FROM entities WHERE kind='backgroundWakeup' AND id=?").get(wakeupId) as { body: string } | undefined;
  if (!row) return null;
  let value: unknown;
  try { value = JSON.parse(row.body); } catch { return null; }
  if (!value || typeof value !== "object" || Array.isArray(value) || (value as { state?: unknown }).state !== "CLAIMED") return null;
  const wakeup = parseSchedulerState(wakeupRecordSchema, value);
  if (wakeup.wakeupId !== wakeupId) invalidSchedulerState();
  return wakeup;
}

export function storedWakeupRecord(store: Store, wakeupId: string): WakeupRecord | null {
  const row = schedulerEntityRow(store, "backgroundWakeup", wakeupId);
  if (row === null) return null;
  const wakeup = parseSchedulerState(wakeupRecordSchema, row.value);
  if (wakeup.wakeupId !== wakeupId) invalidSchedulerState();
  return wakeup;
}
export function allWakeupRecords(store: Store): WakeupRecord[] {
  return schedulerEntityRows(store, "backgroundWakeup").map(({ id, value }) => {
    const wakeup = parseSchedulerState(wakeupRecordSchema, value);
    if (wakeup.wakeupId !== id) invalidSchedulerState();
    return wakeup;
  });
}
export function storedOccurrence(store: Store, key: string): BackgroundOccurrenceV1 | null {
  const row = schedulerEntityRow(store, "backgroundOccurrence", key);
  if (row === null) return null;
  const occurrence = checkedOccurrence(row.value);
  if (occurrence.occurrenceKey !== key) invalidSchedulerState();
  return occurrence;
}
export function allOccurrences(store: Store): BackgroundOccurrenceV1[] {
  return schedulerEntityRows(store, "backgroundOccurrence").map(({ id, value }) => {
    const occurrence = checkedOccurrence(value);
    if (occurrence.occurrenceKey !== id) invalidSchedulerState();
    return occurrence;
  });
}
export function storedSkippedRange(store: Store, id: string): SkippedRange | null {
  const row = schedulerEntityRow(store, SKIPPED_RANGE_KIND, id);
  if (row === null) return null;
  const range = parseSchedulerState(skippedRangeSchema, row.value);
  if (id !== occurrenceKeyForTime(range.wakeupId, range.scheduleRevision, range.firstDueAtMs)) invalidSchedulerState();
  return range;
}
function storedAdmission(store: Store, key: string): WakeupAdmission | null {
  const row = schedulerEntityRow(store, "backgroundAdmission", key);
  if (row === null) return null;
  const admission = parseSchedulerState(admissionSchema, row.value);
  if (admission.occurrenceKey !== key) invalidSchedulerState();
  return admission;
}
export function admissionForOccurrence(store: Store, occurrence: BackgroundOccurrenceV1): WakeupAdmission | null {
  const admission = storedAdmission(store, occurrence.occurrenceKey);
  if (occurrence.admissionId === null) {
    if (admission) invalidSchedulerState();
    return null;
  }
  if (!admission || admission.admissionId !== occurrence.admissionId || admission.wakeupId !== occurrence.wakeupId) invalidSchedulerState();
  return admission;
}

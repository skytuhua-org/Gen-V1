import { z } from "zod";
import { HarnessError } from "../contracts/index.ts";
import {
  toolEffectSchema,
  approvalSchema,
  type ApprovalV1,
  type ToolEffectRecord,
} from "../contracts/tool-effects.ts";
import type { Store } from "../storage/store.ts";

export const TOOL_EFFECT_TRANSITION_CAP = 200;
const effectTransitionSchema = z.strictObject({
  from: z.enum(["PREPARED", "DISPATCHED", "SUCCEEDED", "FAILED", "CANCELLED", "DENIED", "UNKNOWN_EXTERNAL_OUTCOME"]).nullable(),
  to: z.enum(["PREPARED", "DISPATCHED", "SUCCEEDED", "FAILED", "CANCELLED", "DENIED", "UNKNOWN_EXTERNAL_OUTCOME"]),
  at: z.string(),
  note: z.string().optional(),
});
const storedToolEffectSchema = toolEffectSchema.extend({
  threadId: z.string().min(1),
  transitions: z.array(effectTransitionSchema).max(TOOL_EFFECT_TRANSITION_CAP),
  outcome: z.strictObject({ value: z.unknown().optional(), error: z.string().optional() }).optional(),
});

function invalidEffectState(): never {
  throw new HarnessError("EFFECT_STORE_INVALID", "Durable tool effect state is invalid.");
}
function checkedEffectState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidEffectState();
  return parsed.data;
}
function parseEffectJson(body: string): unknown {
  try { return JSON.parse(body); }
  catch { invalidEffectState(); }
}
function effectValue(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  const row = store.db.prepare("SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?").get(kind, id) as { threadId: string | null; body: string } | undefined;
  return row === undefined ? null : { threadId: row.threadId, value: parseEffectJson(row.body) };
}
function checkedToolEffect(value: unknown, rowThreadId: string | null): ToolEffectRecord {
  const effect = checkedEffectState(storedToolEffectSchema, value);
  if (effect.threadId !== effect.owner.threadId || rowThreadId !== effect.threadId) invalidEffectState();
  return effect;
}
export function storedToolEffect(store: Store, invocationId: string): ToolEffectRecord | null {
  const row = effectValue(store, "toolEffect", invocationId);
  if (row === null) return null;
  const effect = checkedToolEffect(row.value, row.threadId);
  if (effect.invocationId !== invocationId) invalidEffectState();
  return effect;
}
export function storedToolEffects(store: Store): ToolEffectRecord[] {
  return (store.db.prepare("SELECT id, thread_id AS threadId, body FROM entities WHERE kind='toolEffect' ORDER BY rowid").all() as { id: string; threadId: string | null; body: string }[]).flatMap(row => {
    let value: unknown;
    try { value = JSON.parse(row.body); } catch { return []; }
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const state = (value as { state?: unknown }).state;
    // Terminal receipts carry no positive rollback authority. Preserve valid
    // inventory rows, but malformed terminal residue cannot block recovery of
    // unrelated live effects; live rows below remain strict.
    if (state !== "PREPARED" && state !== "DISPATCHED") {
      try {
        const effect = checkedToolEffect(value, row.threadId);
        if (effect.invocationId !== row.id) invalidEffectState();
        return [effect];
      } catch (error) {
        if (error instanceof HarnessError && error.code === "EFFECT_STORE_INVALID") return [];
        throw error;
      }
    }
    const effect = checkedToolEffect(value, row.threadId);
    if (effect.invocationId !== row.id) invalidEffectState();
    return [effect];
  });
}
/** Startup recovery only interprets live PREPARED/DISPATCHED rows. Malformed
 * terminal receipts carry no positive recovery authority and must not block
 * unrelated recovery; any row that claims a live state is strictly validated. */
export function storedRecoveryToolEffects(store: Store): ToolEffectRecord[] {
  return (store.db.prepare("SELECT id, thread_id AS threadId, body FROM entities WHERE kind='toolEffect' ORDER BY rowid").all() as { id: string; threadId: string | null; body: string }[]).flatMap(row => {
    let value: unknown;
    try { value = JSON.parse(row.body); } catch { return []; }
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const state = (value as { state?: unknown }).state;
    if (state !== "PREPARED" && state !== "DISPATCHED") return [];
    const effect = checkedToolEffect(value, row.threadId);
    if (effect.invocationId !== row.id) invalidEffectState();
    return [effect];
  });
}
function checkedApproval(value: unknown, rowThreadId: string | null): ApprovalV1 {
  const approval = checkedEffectState(approvalSchema, value);
  if (rowThreadId !== approval.owner.threadId) invalidEffectState();
  return approval;
}
export function storedApproval(store: Store, approvalId: string): ApprovalV1 | null {
  const row = effectValue(store, "approval", approvalId);
  if (row === null) return null;
  const approval = checkedApproval(row.value, row.threadId);
  if (approval.approvalId !== approvalId) invalidEffectState();
  return approval;
}
/** Approval lookup is positive evidence for one operation only. Rows whose
 * visible operation identity is unrelated never enter validation, so unrelated
 * corruption cannot block a healthy grant; matching rows remain strict. */
export function storedApprovalsForOperation(store: Store, operationId: string): ApprovalV1[] {
  return (store.db.prepare("SELECT id, thread_id AS threadId, body FROM entities WHERE kind='approval' ORDER BY rowid").all() as { id: string; threadId: string | null; body: string }[]).flatMap(row => {
    let value: unknown;
    try { value = JSON.parse(row.body); } catch { return []; }
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    if ((value as { operationId?: unknown }).operationId !== operationId) return [];
    const approval = checkedApproval(value, row.threadId);
    if (approval.approvalId !== row.id) invalidEffectState();
    return [approval];
  });
}

import { z } from "zod";
import { HarnessError } from "../contracts/index.ts";
import type { Store } from "../storage/store.ts";
import {
  CHECKPOINT_V1_LIMITS,
  checkpointPathSchema,
  checkpointScopeSchema,
  checkpointV1Schema,
  restorePlanV1Schema,
  type CheckpointScope,
  type CheckpointV1,
  type RestorePlanV1,
} from "../contracts/workspace-checkpoints.ts";

export const CHECKPOINT_KIND = "workspaceCheckpoint" as const;
export const RESTORE_PLAN_KIND = "workspaceRestorePlan" as const;
export const REPOSITORY_RECIPE_KIND = "workspaceRepositoryRecipe" as const;

export interface StoredCheckpoint extends CheckpointV1 {
  label: string;
  provenance: { kind: "guarded_write" | "restore_backup" | "manual_edit" | "user_savepoint" | "discard_backup"; operationId: string };
  expiresAt: string | null;
}

/** Per-path restore receipt: what happened to each selected path. */
export interface RestorePathResult {
  path: string;
  status: "applied" | "conflict" | "not_applied" | "rolled_back" | "left_written" | "skipped" | "uncertain";
}

export interface StoredRestorePlan extends RestorePlanV1 {
  id: string;
  conflicts: string[];
  /** Workspace root the plan was previewed against; absent on legacy plans. */
  root?: string;
  /** Per-path outcome receipt, populated when the plan reaches a terminal state. */
  results?: RestorePathResult[];
  createdAt: string;
}

export function invalidCheckpointState(): never {
  throw new HarnessError('WORKSPACE_CHECKPOINT_STORE_INVALID', 'Durable workspace checkpoint state is invalid.');
}
function checkpointJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidCheckpointState(); }
}
export function checkpointRow(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as { threadId: string | null; body: string } | undefined;
  return row === undefined ? null : { threadId: row.threadId, value: checkpointJson(row.body) };
}
function checkpointScanRows(store: Store, kind: string): { id: string; threadId: string | null; value: unknown }[] {
  return (store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY id').all(kind) as { id: string; threadId: string | null; body: string }[])
    .map(row => ({ id: row.id, threadId: row.threadId, value: checkpointJson(row.body) }));
}
export function checkedCheckpointEvidence<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidCheckpointState();
  return parsed.data;
}
const durableId = z.string().regex(/^[a-zA-Z0-9:_.-]{1,200}$/);
const storedCheckpointEvidenceSchema = checkpointV1Schema.extend({
  label: z.string(),
  provenance: z.strictObject({ kind: z.enum(['guarded_write', 'restore_backup', 'manual_edit', 'user_savepoint', 'discard_backup']), operationId: z.string() }),
  expiresAt: z.iso.datetime().nullable(),
});
const restoreResultEvidenceSchema = z.strictObject({
  path: checkpointPathSchema,
  status: z.enum(['applied', 'conflict', 'not_applied', 'rolled_back', 'left_written', 'skipped', 'uncertain']),
});
const storedRestorePlanEvidenceSchema = restorePlanV1Schema.extend({
  id: durableId,
  conflicts: z.array(checkpointPathSchema).max(CHECKPOINT_V1_LIMITS.files),
  root: z.string().min(1).max(4096).optional(),
  results: z.array(restoreResultEvidenceSchema).max(CHECKPOINT_V1_LIMITS.files).optional(),
  createdAt: z.iso.datetime(),
});
export const repositoryRecipeEvidenceSchema = z.strictObject({ id: durableId, repositories: z.array(durableId).min(1).max(32) });
function validCustody(rowThreadId: string | null, ownerThreadId: string | null): boolean {
  return rowThreadId === null || rowThreadId === ownerThreadId;
}
export function checkpointEvidence(store: Store, checkpointId: string): StoredCheckpoint | null {
  const row = checkpointRow(store, CHECKPOINT_KIND, checkpointId);
  if (!row) return null;
  const entry = checkedCheckpointEvidence(storedCheckpointEvidenceSchema, row.value) as StoredCheckpoint;
  if (entry.id !== checkpointId || !validCustody(row.threadId, entry.scope.threadId)) invalidCheckpointState();
  return entry;
}
function sameCheckpointScope(candidate: CheckpointScope, owner: CheckpointScope): boolean {
  return candidate.projectId === owner.projectId && candidate.threadId === owner.threadId && candidate.workingCopyId === owner.workingCopyId && candidate.binding === owner.binding;
}
export function checkpointEvidenceScan(store: Store, owner?: CheckpointScope): StoredCheckpoint[] {
  return checkpointScanRows(store, CHECKPOINT_KIND).flatMap(row => {
    if (owner) {
      // SQL custody is authoritative when present. Null-custody legacy rows
      // are classified only by their safely parsed owner fields; malformed or
      // ownerless candidates still enter full validation and fail closed.
      if (row.threadId !== null && row.threadId !== owner.threadId) return [];
      const ownership = z.looseObject({ scope: checkpointScopeSchema }).safeParse(row.value);
      if (ownership.success && !sameCheckpointScope(ownership.data.scope, owner)) return [];
    }
    const entry = checkedCheckpointEvidence(storedCheckpointEvidenceSchema, row.value) as StoredCheckpoint;
    if (entry.id !== row.id || !validCustody(row.threadId, entry.scope.threadId)) invalidCheckpointState();
    return [entry];
  });
}
export function restorePlanEvidence(store: Store, planId: string): StoredRestorePlan | null {
  const row = checkpointRow(store, RESTORE_PLAN_KIND, planId);
  if (!row) return null;
  const plan = checkedCheckpointEvidence(storedRestorePlanEvidenceSchema, row.value) as StoredRestorePlan;
  if (plan.id !== planId || !validCustody(row.threadId, plan.scope.threadId)) invalidCheckpointState();
  return plan;
}

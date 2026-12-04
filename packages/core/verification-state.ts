import {z} from 'zod';
import {HarnessError, type Operation, type Thread} from '../contracts/index.ts';
import {approvalSchema, toolEffectSchema, type ApprovalV1, type ToolEffectRecord} from '../contracts/tool-effects.ts';
import {
  checkObservationV1Schema, verificationDeclarationV1Schema, verificationRecipeV1Schema, visualObservationV1Schema,
  type CheckObservationV1, type VerificationDeclarationV1, type VerificationRecipeV1, type VisualObservationV1,
} from '../contracts/verification.ts';
import {verificationIntentSchema, type VerificationIntent} from '../contracts/verification-workflow.ts';
import type {Store} from '../storage/store.ts';

/** Durable verification rows decide owner fencing, recipe custody, approval
 * consumption, declaration drift and evidence authority. Validate interpreted
 * fields plus exact storage key/custody before those decisions. */
export function invalidVerificationState(): never {
  throw new HarnessError('VERIFICATION_STORE_INVALID', 'Durable verification state is invalid.');
}
export function checkedVerificationState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidVerificationState();
  return parsed.data;
}
function verificationStateJson(body: string): unknown {
  try {return JSON.parse(body);} catch {invalidVerificationState();}
}
export function verificationStateRow(store: Store, kind: string, id: string): {threadId: string | null; value: unknown} | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as {threadId: string | null; body: string} | undefined;
  return row === undefined ? null : {threadId: row.threadId, value: verificationStateJson(row.body)};
}
export function verificationStateRows(store: Store, kind: string, threadId?: string): {id: string; threadId: string | null; value: unknown}[] {
  const rows = (threadId === undefined
    ? store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(kind)
    : store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all(kind, threadId)) as {id: string; threadId: string | null; body: string}[];
  return rows.map(row => ({id: row.id, threadId: row.threadId, value: verificationStateJson(row.body)}));
}

const verificationThreadSchema = z.looseObject({
  id: z.string().min(1), epoch: z.number().int().nonnegative(), runId: z.string().nullable(), projectId: z.string().nullable().optional(), workspaceId: z.string().nullable().optional(),
  accountId: z.string().nullable().optional(), modelId: z.string().nullable().optional(), thinkingLevel: z.string().nullable().optional(), sessionPath: z.string().nullable().optional(),
  kind: z.enum(['main', 'side', 'delegate']).optional(), sideParentId: z.string().nullable().optional(), mode: z.enum(['plan', 'build']).optional(),
});
export function storedVerificationThread(store: Store, threadId: string): Thread | null {
  const row = verificationStateRow(store, 'thread', threadId);
  if (!row) return null;
  const thread = checkedVerificationState(verificationThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || row.threadId !== threadId) invalidVerificationState();
  return thread;
}

const workspacePathSchema = z.looseObject({path: z.string().min(1)});
const workspaceBindingSchema = workspacePathSchema.extend({id: z.string().min(1), threadId: z.string().min(1), projectId: z.string().min(1)});
export function storedVerificationWorkspacePath(store: Store, kind: 'workspaceBinding' | 'workspaceProjectRoot', id: string, expectedThreadId?: string): {path: string} | null {
  const row = verificationStateRow(store, kind, id);
  if (!row) return null;
  const schema = kind === 'workspaceBinding' ? workspaceBindingSchema : workspacePathSchema;
  const value = checkedVerificationState(schema, row.value) as {path: string};
  if (kind === 'workspaceBinding') {
    const binding = value as {id: string; threadId: string; projectId: string; path: string};
    if (binding.id !== id || row.threadId !== binding.threadId || (expectedThreadId !== undefined && binding.threadId !== expectedThreadId)) invalidVerificationState();
  } else if (row.threadId !== null) invalidVerificationState();
  return value;
}

function checkedVerificationRecipe(value: unknown, rowId: string, rowThreadId: string | null, expectedThreadId?: string): VerificationRecipeV1 {
  const recipe = checkedVerificationState(verificationRecipeV1Schema, value);
  if (recipe.recipeId !== rowId || rowThreadId === null || (expectedThreadId !== undefined && rowThreadId !== expectedThreadId)) invalidVerificationState();
  return recipe;
}
export function storedVerificationRecipe(store: Store, recipeId: string): VerificationRecipeV1 | null {
  const row = verificationStateRow(store, 'verificationRecipe', recipeId);
  return row ? checkedVerificationRecipe(row.value, recipeId, row.threadId) : null;
}
export function storedVerificationRecipes(store: Store, threadId: string): VerificationRecipeV1[] {
  return verificationStateRows(store, 'verificationRecipe', threadId).map(row => checkedVerificationRecipe(row.value, row.id, row.threadId, threadId));
}

const verificationDeclarationStateSchema = verificationDeclarationV1Schema.extend({declaredAt: z.string().optional()});
export function storedVerificationDeclaration(store: Store, threadId: string): VerificationDeclarationV1 | null {
  const row = verificationStateRow(store, 'verificationDeclaration', threadId);
  if (!row) return null;
  if (row.threadId !== threadId) invalidVerificationState();
  return checkedVerificationState(verificationDeclarationStateSchema, row.value);
}

const verificationOperationSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), revision: z.number().int().nonnegative(), kind: z.string().min(1), description: z.string(),
  args: z.record(z.string(), z.unknown()), resourceIds: z.array(z.string()), preconditions: z.record(z.string(), z.string()),
  status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']), approved: z.boolean(), createdAt: z.string(),
  result: z.unknown().optional(), error: z.string().optional(), errorCode: z.string().optional(),
});
export function storedVerificationOperation(store: Store, operationId: string): Operation | null {
  const row = verificationStateRow(store, 'operation', operationId);
  if (!row) return null;
  const operation = checkedVerificationState(verificationOperationSchema, row.value) as unknown as Operation;
  if (operation.id !== operationId || operation.threadId !== row.threadId) invalidVerificationState();
  return operation;
}

const verificationEffectStateSchema = toolEffectSchema.extend({threadId: z.string(), transitions: z.array(z.unknown()), outcome: z.strictObject({value: z.unknown().optional(), error: z.string().optional()}).optional()});
export function storedVerificationEffect(store: Store, effectId: string): ToolEffectRecord | null {
  const row = verificationStateRow(store, 'toolEffect', effectId);
  if (!row) return null;
  const effect = checkedVerificationState(verificationEffectStateSchema, row.value) as ToolEffectRecord;
  if (effect.invocationId !== effectId || effect.threadId !== row.threadId || effect.owner.threadId !== row.threadId) invalidVerificationState();
  return effect;
}

export function storedVerificationApproval(store: Store, approvalId: string): ApprovalV1 | null {
  const row = verificationStateRow(store, 'approval', approvalId);
  if (!row) return null;
  const approval = checkedVerificationState(approvalSchema, row.value);
  if (approval.approvalId !== approvalId || approval.owner.threadId !== row.threadId) invalidVerificationState();
  return approval;
}

const managedVerificationStateSchema = z.strictObject({
  operationId: z.string().min(1), intent: verificationIntentSchema,
  status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']), outcome: z.enum(['PASS', 'FAIL', 'BLOCKED', 'CANCELLED']).optional(), cleanupFailures: z.array(z.string()).optional(),
});
export type StoredManagedVerification = {operationId: string; intent: VerificationIntent; status: 'prepared' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown'; outcome?: 'PASS' | 'FAIL' | 'BLOCKED' | 'CANCELLED'; cleanupFailures?: string[]};
export function storedManagedVerification(store: Store, threadId: string): StoredManagedVerification | null {
  const row = verificationStateRow(store, 'verificationManaged', threadId);
  if (!row) return null;
  if (row.threadId !== threadId) invalidVerificationState();
  return checkedVerificationState(managedVerificationStateSchema, row.value) as StoredManagedVerification;
}

export function storedVerificationObservations<T extends CheckObservationV1 | VisualObservationV1>(store: Store, kind: 'checkObservation' | 'visualObservation', threadId: string): T[] {
  const schema = kind === 'checkObservation' ? checkObservationV1Schema : visualObservationV1Schema;
  return verificationStateRows(store, kind, threadId).map(row => {
    const observation = checkedVerificationState(schema, row.value) as T;
    if (observation.checkId !== row.id || observation.owner.threadId !== threadId || row.threadId !== threadId) invalidVerificationState();
    return observation;
  });
}

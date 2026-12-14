import {z} from 'zod';
import {HarnessError, type Operation, type Thread} from '../contracts/index.ts';
import {approvalSchema, toolEffectSchema, toolOwnerSchema, type ApprovalV1, type ToolEffectRecord} from '../contracts/tool-effects.ts';
import {checkObservationV1Schema, visualObservationV1Schema, type CheckObservationV1, type VisualObservationV1} from '../contracts/verification.ts';
import {verificationIntentSchema} from '../contracts/verification-workflow.ts';
import {verificationRepairPlanSchema, type VerificationRepairPlan} from '../contracts/verification-repair.ts';
import type {Store} from '../storage/store.ts';
import { checkedDurableState, durableStateRow, durableStateRows } from '../storage/durable-rows.ts';
import type {ManagedVerificationRecord} from './verification-workflow.ts';

/* Durable verification-repair rows control bounded retry custody, budget
 * accounting and recovery. Validate interpreted shape plus exact storage
 * key/custody before those decisions. */
function invalidVerificationRepairState(): never {
  throw new HarnessError('VERIFICATION_REPAIR_STORE_INVALID', 'Durable verification repair state is invalid.');
}
const checkedVerificationRepairState = <T>(schema: z.ZodType<T>, value: unknown): T => checkedDurableState(schema, value, invalidVerificationRepairState);
const verificationRepairRow = (store: Store, kind: string, id: string) => durableStateRow(store, kind, id, invalidVerificationRepairState);
const verificationRepairRows = (store: Store, kind: string, threadId?: string) => durableStateRows(store, kind, invalidVerificationRepairState, threadId === undefined ? {} : { threadId });

const verificationRepairThreadSchema = z.looseObject({
  id: z.string().min(1), epoch: z.number().int().nonnegative(), runId: z.string().nullable(), modelId: z.string().nullable(), accountId: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(), workspaceId: z.string().nullable().optional(), kind: z.enum(['main', 'side', 'delegate']).optional(), sideParentId: z.string().nullable().optional(),
});
const verificationOperationSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), revision: z.number().int().positive(), kind: z.string().min(1),
  args: z.record(z.string(), z.unknown()), status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']), approved: z.boolean(),
});
const verificationManagedRowSchema = z.strictObject({
  operationId: z.string().min(1), intent: verificationIntentSchema,
  status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']), outcome: z.unknown().optional(), cleanupFailures: z.array(z.string()).optional(),
});
const verificationQaLifecycleSchema = z.looseObject({
  version: z.literal(1), workId: z.string().min(1), operationId: z.string().min(1), executionId: z.string().min(1), owner: toolOwnerSchema,
  budget: z.unknown(), observedTokens: z.number().int().nonnegative().nullable().optional(),
});
const repairCurrentSchema = z.strictObject({planId: z.string().min(1).max(160)});
export function storedVerificationThread(store: Store, threadId: string): Thread | null {
  const row = verificationRepairRow(store, 'thread', threadId);
  if (!row) return null;
  const thread = checkedVerificationRepairState(verificationRepairThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || row.threadId !== threadId) invalidVerificationRepairState();
  return thread;
}
export function storedVerificationOperation(store: Store, operationId: string): Operation | null {
  const row = verificationRepairRow(store, 'operation', operationId);
  if (!row) return null;
  const operation = checkedVerificationRepairState(verificationOperationSchema, row.value) as unknown as Operation;
  if (operation.id !== operationId || row.threadId !== operation.threadId) invalidVerificationRepairState();
  return operation;
}
export function storedVerificationOperations(store: Store, threadId: string): Operation[] {
  return verificationRepairRows(store, 'operation', threadId).map(row => {
    const operation = checkedVerificationRepairState(verificationOperationSchema, row.value) as unknown as Operation;
    if (operation.id !== row.id || row.threadId !== operation.threadId) invalidVerificationRepairState();
    return operation;
  });
}
export function storedManagedVerification(store: Store, threadId: string): ManagedVerificationRecord | null {
  const row = verificationRepairRow(store, 'verificationManaged', threadId);
  if (!row) return null;
  const managed = checkedVerificationRepairState(verificationManagedRowSchema, row.value) as ManagedVerificationRecord;
  if (row.threadId !== threadId) invalidVerificationRepairState();
  return managed;
}
function checkedRepairPlan(value: unknown, rowId: string, rowThreadId: string | null): VerificationRepairPlan {
  const plan = checkedVerificationRepairState(verificationRepairPlanSchema, value);
  if (plan.planId !== rowId || rowThreadId !== plan.owner.threadId) invalidVerificationRepairState();
  return plan;
}
export function storedRepairPlan(store: Store, planId: string): VerificationRepairPlan | null {
  const row = verificationRepairRow(store, 'verificationRepair', planId);
  return row ? checkedRepairPlan(row.value, planId, row.threadId) : null;
}
export function storedRepairPlans(store: Store, threadId?: string): VerificationRepairPlan[] {
  return verificationRepairRows(store, 'verificationRepair', threadId).map(row => checkedRepairPlan(row.value, row.id, row.threadId));
}
export function storedQaLifecycle(store: Store, workId: string): z.infer<typeof verificationQaLifecycleSchema> | null {
  const row = verificationRepairRow(store, 'verificationQaLifecycle', workId);
  if (!row) return null;
  const receipt = checkedVerificationRepairState(verificationQaLifecycleSchema, row.value);
  if (receipt.workId !== workId || row.threadId !== receipt.owner.threadId) invalidVerificationRepairState();
  return receipt;
}
export function storedToolEffect(store: Store, effectId: string): ToolEffectRecord | null {
  const row = verificationRepairRow(store, 'toolEffect', effectId);
  if (!row) return null;
  const effectSchema = toolEffectSchema.extend({threadId: z.string(), transitions: z.array(z.unknown()), outcome: z.strictObject({value: z.unknown().optional(), error: z.string().optional()}).optional()});
  const effect = checkedVerificationRepairState(effectSchema, row.value) as ToolEffectRecord;
  if (effect.invocationId !== effectId || row.threadId !== effect.owner.threadId) invalidVerificationRepairState();
  return effect;
}
export function storedApproval(store: Store, approvalId: string): ApprovalV1 | null {
  const row = verificationRepairRow(store, 'approval', approvalId);
  if (!row) return null;
  const approval = checkedVerificationRepairState(approvalSchema, row.value) as ApprovalV1;
  if (approval.approvalId !== approvalId || row.threadId !== approval.owner.threadId) invalidVerificationRepairState();
  return approval;
}
export function storedObservations<T extends CheckObservationV1 | VisualObservationV1>(store: Store, kind: 'checkObservation' | 'visualObservation', threadId: string): T[] {
  const schema = kind === 'checkObservation' ? checkObservationV1Schema : visualObservationV1Schema;
  return verificationRepairRows(store, kind, threadId).map(row => {
    const observation = checkedVerificationRepairState(schema, row.value) as T;
    if (row.threadId !== threadId || observation.owner.threadId !== threadId) invalidVerificationRepairState();
    return observation;
  });
}
export function storedRepairCurrent(store: Store, threadId: string): void {
  const row = verificationRepairRow(store, 'verificationRepairCurrent', threadId);
  if (!row) return;
  const current = checkedVerificationRepairState(repairCurrentSchema, row.value);
  if (row.threadId !== threadId) invalidVerificationRepairState();
  void current;
}

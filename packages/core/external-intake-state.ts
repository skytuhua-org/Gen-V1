import { z } from "zod";
import { HarnessError } from "../contracts/index.ts";
import { intakeV1Schema, type IntakeV1 } from "../contracts/background-work.ts";
import type { Store } from "../storage/store.ts";
import { checkedDurableState, durableStateRow, durableStateRows } from "../storage/durable-rows.ts";

export interface IntakeRecord extends IntakeV1 {
  issueUpdatedAt: string;
  updatedAt: string;
  rejectionReason: string | null;
  decision: { commandId: string; at: string; threadId: string | null } | null;
}
export interface IntakeConfig { repositoryId: number; enabled: boolean; projectId: string | null; sourceInstallation: string | null; updatedAt: string }

/** Durable approval intent: bound to one proposal before any side effect so a
 * crash or a second host replays the exact same thread/message commands
 * instead of minting a second task. */
export interface IntakeApprovalClaim { intakeId: string; modelId: string; projectId: string | null; threadCommandId: string; messageCommandId: string; createdAt: string }

const intakeDecisionSchema = z.strictObject({ commandId: z.string().min(1), at: z.string().min(1), threadId: z.string().min(1).nullable() });
const intakeRecordSchema = intakeV1Schema.extend({
  issueUpdatedAt: z.string().min(1),
  updatedAt: z.string().min(1),
  rejectionReason: z.string().max(200).nullable(),
  decision: intakeDecisionSchema.nullable(),
});
const intakeConfigSchema = z.strictObject({ repositoryId: z.number().int().positive(), enabled: z.boolean(), projectId: z.string().min(1).nullable(), sourceInstallation: z.string().min(1).nullable(), updatedAt: z.string().min(1) });
const intakeApprovalClaimSchema = z.strictObject({ intakeId: z.string().min(1), modelId: z.string().min(1), projectId: z.string().min(1).nullable(), threadCommandId: z.string().min(1), messageCommandId: z.string().min(1), createdAt: z.string().min(1) });
const intakeDeliverySchema = z.strictObject({ repositoryId: z.number().int().positive(), eventId: z.string().min(1), updatedAt: z.string().min(1), capturedAt: z.string().min(1) });
export type IntakeDelivery = z.infer<typeof intakeDeliverySchema>;

function invalidIntakeState(): never { throw new HarnessError('INTAKE_STORE_INVALID', 'Durable external intake state is invalid.'); }
function checkedIntakeState<T>(schema: z.ZodType<T>, value: unknown): T {
  return checkedDurableState(schema, value, invalidIntakeState);
}
function intakeValue(store: Store, kind: string, id: string): unknown | null {
  const row = durableStateRow(store, kind, id, invalidIntakeState);
  if (row === null) return null;
  if (row.threadId !== null) invalidIntakeState();
  return row.value;
}
export function storedIntakeConfig(store: Store): IntakeConfig | null {
  const value = intakeValue(store, 'intakeConfig', 'global');
  return value === null ? null : checkedIntakeState(intakeConfigSchema, value);
}
export function storedIntakeRecord(store: Store, intakeId: string): IntakeRecord | null {
  const value = intakeValue(store, 'intakeRecord', intakeId);
  if (value === null) return null;
  const record = checkedIntakeState(intakeRecordSchema, value);
  if (record.intakeId !== intakeId) invalidIntakeState();
  return record;
}
export function storedIntakeRecords(store: Store): IntakeRecord[] {
  return durableStateRows(store, 'intakeRecord', invalidIntakeState).map(({id, threadId, value}) => {
    if (threadId !== null) invalidIntakeState();
    const record = checkedIntakeState(intakeRecordSchema, value);
    if (record.intakeId !== id) invalidIntakeState();
    return record;
  });
}
export function storedIntakeApprovalClaim(store: Store, claimKey: string): IntakeApprovalClaim | null {
  const value = intakeValue(store, 'intakeApprovalClaim', claimKey);
  if (value === null) return null;
  const claim = checkedIntakeState(intakeApprovalClaimSchema, value);
  if (claimKey !== `approve:${claim.intakeId}`) invalidIntakeState();
  return claim;
}
export function storedIntakeDelivery(store: Store, deliveryKey: string): IntakeDelivery | null {
  const value = intakeValue(store, 'intakeDelivery', deliveryKey);
  if (value === null) return null;
  const delivery = checkedIntakeState(intakeDeliverySchema, value);
  if (deliveryKey !== JSON.stringify([delivery.repositoryId, delivery.eventId, delivery.updatedAt])) invalidIntakeState();
  return delivery;
}

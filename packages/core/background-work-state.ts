import { z } from "zod";
import { HarnessError, type Thread } from "../contracts/index.ts";
import { Sha256Hex } from "../contracts/hashing.ts";
import type { ApprovedLaunch } from "./execution-policy.ts";
import type { Store } from "../storage/store.ts";
import { checkedDurableState, durableStateRow, durableStateRows } from "../storage/durable-rows.ts";
import {
  BACKGROUND_SCHEDULER_LIMITS, backgroundWorkV1Schema, humanStepV1Schema, intakeV1Schema, wakeupV1Schema,
  type BackgroundWorkV1, type HumanStepV1,
} from "../contracts/background-work.ts";
import type { WakeupRecord } from "./durable-wakeups.ts";

export interface ServiceJobMetadataV1 {
  adapterId: string; jobName: string; specDigest: string; registeredAt: string;
}

export interface BackgroundWorkRecord extends BackgroundWorkV1 {
  title: string;
  command: { executable: string; argv: string[]; cwd: string; environment?: Record<string, string> } | null;
  profileId: string | null;
  intakeId: string | null;
  projectId: string | null;
  idleProfileId: string | null;
  parentThreadId: string | null;
  advisory: boolean;
  invalidated: boolean;
  /** Accepted human-response inputs whose first foreground run is an explicit
   * continuation of this parked work. The bound epoch/run pair is exact; it
   * never authorizes later independent foreground authority. */
  ownerContinuations?: { inputId: string; epoch: number | null; runId: string | null; acceptedEpoch?: number }[];
  startedAtMs: number | null;
  settledAtMs: number | null;
  lastRunAtMs: number | null;
  error: string | null;
  launchAdmission?: {
    backendId: string; backendConfigurationDigest: string | null; platformProofRef: string | null;
    profileId: string; profileVersion: number; executableSha256: string; argv: string[]; cwd: string;
    readRoots?: string[]; writeRoots?: string[]; networkPolicy?: ApprovedLaunch["networkPolicy"]; secretRefs?: string[];
    admittedAt: string; serviceJob?: ServiceJobMetadataV1;
  };
  createdAt: string;
  updatedAt: string;
  history: { from: string | null; to: string; at: string; note?: string }[];
}

export interface ExitReceipt { pid: number; creationToken: string | null; exitCode: number | null; signal: string | null; observedAt: string }

/* Durable background rows are authority for process custody, exactly-once
 * replay, owner fencing and historical output. Validate the fields the
 * coordinator interprets plus exact storage key/custody before use. */
function invalidBackgroundState(): never {
  throw new HarnessError("BACKGROUND_STORE_INVALID", "Durable background work state is invalid.");
}
function checkedBackgroundState<T>(schema: z.ZodType<T>, value: unknown): T {
  return checkedDurableState(schema, value, invalidBackgroundState);
}
function backgroundRow(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  return durableStateRow(store, kind, id, invalidBackgroundState);
}
function backgroundRows(store: Store, kind: string): { id: string; threadId: string | null; value: unknown }[] {
  return durableStateRows(store, kind, invalidBackgroundState);
}

const safeMs = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const durableId = z.string().min(1).max(200);
const durableStamp = z.string().min(1);
const backgroundThreadSchema = z.looseObject({
  id: z.string().min(1), epoch: z.number().int().nonnegative().optional(), runId: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(), workspaceId: z.string().nullable().optional(), accountId: z.string().nullable().optional(),
});
const backgroundWorkRecordSchema = backgroundWorkV1Schema.extend({
  title: z.string().max(200),
  command: z.strictObject({
    executable: z.string().min(1), argv: z.array(z.string()).max(64), cwd: z.string().min(1),
    environment: z.record(z.string(), z.string()).optional(),
  }).nullable(),
  profileId: durableId.nullable(), intakeId: durableId.nullable(), projectId: durableId.nullable(), idleProfileId: durableId.nullable(), parentThreadId: durableId.nullable(),
  advisory: z.boolean(), invalidated: z.boolean(),
  ownerContinuations: z.array(z.strictObject({ inputId: z.string().min(1).max(500), epoch: z.number().int().nonnegative().nullable(), runId: z.string().nullable(), acceptedEpoch: z.number().int().nonnegative().optional() })).max(32).optional(),
  startedAtMs: safeMs.nullable(), settledAtMs: safeMs.nullable(), lastRunAtMs: safeMs.nullable(), error: z.string().nullable(),
  launchAdmission: z.strictObject({
    backendId: z.string().min(1), backendConfigurationDigest: z.string().nullable(), platformProofRef: z.string().nullable(),
    profileId: z.string().min(1), profileVersion: z.number().int().positive(), executableSha256: Sha256Hex,
    argv: z.array(z.string()), cwd: z.string().min(1),
    readRoots: z.array(z.string()).max(64).optional(), writeRoots: z.array(z.string()).max(64).optional(),
    networkPolicy: z.discriminatedUnion("mode", [
      z.strictObject({ mode: z.literal("none") }),
      z.strictObject({ mode: z.literal("allowlist"), origins: z.array(z.string().max(2048)).min(1).max(256) }),
    ]).optional(),
    secretRefs: z.array(z.string()).max(64).optional(), admittedAt: durableStamp,
    serviceJob: z.strictObject({ adapterId: z.string().min(1), jobName: z.string().min(1), specDigest: Sha256Hex, registeredAt: durableStamp }).optional(),
  }).optional(),
  createdAt: durableStamp, updatedAt: durableStamp,
  history: z.array(z.strictObject({ from: z.string().nullable(), to: z.string().min(1), at: durableStamp, note: z.string().optional() })).max(50),
});
const backgroundOutputSchema = z.strictObject({
  workId: durableId, output: z.string().refine(value => Buffer.byteLength(value, "utf8") <= BACKGROUND_SCHEDULER_LIMITS.outputWindowBytes),
  start: safeMs, updatedAt: durableStamp,
});
const exitReceiptSchema = z.strictObject({
  pid: z.number().int().positive(), creationToken: z.string().nullable(), exitCode: z.number().int().nullable(), signal: z.string().nullable(), observedAt: durableStamp,
});
const idleOptInSchema = z.strictObject({
  projectId: durableId, profileId: durableId, enabled: z.boolean(),
  intervalMs: z.number().int().min(BACKGROUND_SCHEDULER_LIMITS.idleMinIntervalMs), updatedAt: durableStamp,
});
const humanAnswerReceiptSchema = z.strictObject({
  responseDigest: Sha256Hex, inputId: z.string().min(1).max(500), requestRevision: z.number().int().positive(), acceptedAt: durableStamp, commandId: z.string().min(1),
});
const continuationOutboxSchema = z.looseObject({
  threadId: z.string().min(1), runId: z.string().nullable().optional(),
});
const backgroundRequestSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), revision: z.number().int().positive(), status: z.string().min(1),
});
const backgroundIntakeSchema = intakeV1Schema.extend({
  issueUpdatedAt: durableStamp, updatedAt: durableStamp, rejectionReason: z.string().max(200).nullable(),
  decision: z.strictObject({ commandId: z.string().min(1), at: durableStamp, threadId: z.string().nullable() }).nullable(),
});
const backgroundWakeupSchema = wakeupV1Schema.extend({
  nextDueAtMs: safeMs.nullable(), lastProcessedDueAtMs: safeMs.nullable(), paused: z.boolean(), skippedTotal: z.number().int().min(0),
  lastRunAtMs: safeMs.nullable(), blockedReason: z.string().nullable(), createdAt: durableStamp, updatedAt: durableStamp,
});

function checkedWork(value: unknown, rowId: string, rowThreadId: string | null): BackgroundWorkRecord {
  const work = checkedBackgroundState(backgroundWorkRecordSchema, value) as BackgroundWorkRecord;
  if (work.workId !== rowId || rowThreadId !== work.owner.threadId) invalidBackgroundState();
  return work;
}
export function storedWork(store: Store, workId: string): BackgroundWorkRecord | null {
  const row = backgroundRow(store, "backgroundWork", workId);
  return row ? checkedWork(row.value, workId, row.threadId) : null;
}
export function storedWorks(store: Store): BackgroundWorkRecord[] {
  return backgroundRows(store, "backgroundWork").map(row => checkedWork(row.value, row.id, row.threadId));
}
function checkedOutput(value: unknown, rowId: string, rowThreadId: string | null): z.infer<typeof backgroundOutputSchema> {
  const output = checkedBackgroundState(backgroundOutputSchema, value);
  if (output.workId !== rowId || rowThreadId !== null) invalidBackgroundState();
  return output;
}
export function storedOutput(store: Store, workId: string): z.infer<typeof backgroundOutputSchema> | null {
  const row = backgroundRow(store, "backgroundOutput", workId);
  return row ? checkedOutput(row.value, workId, row.threadId) : null;
}
export function storedExitReceipt(store: Store, workId: string): ExitReceipt | null {
  const row = backgroundRow(store, "backgroundExitReceipt", workId);
  if (!row) return null;
  const receipt = checkedBackgroundState(exitReceiptSchema, row.value);
  if (row.threadId !== null) invalidBackgroundState();
  return receipt;
}
function checkedIdleOptIn(value: unknown, rowId: string, rowThreadId: string | null): z.infer<typeof idleOptInSchema> {
  const optIn = checkedBackgroundState(idleOptInSchema, value);
  if (rowThreadId !== null || JSON.stringify([optIn.projectId, optIn.profileId]) !== rowId) invalidBackgroundState();
  return optIn;
}
export function storedIdleOptIn(store: Store, key: string): z.infer<typeof idleOptInSchema> | null {
  const row = backgroundRow(store, "backgroundIdleOptIn", key);
  return row ? checkedIdleOptIn(row.value, key, row.threadId) : null;
}
export function storedIdleOptIns(store: Store): z.infer<typeof idleOptInSchema>[] {
  return backgroundRows(store, "backgroundIdleOptIn").map(row => checkedIdleOptIn(row.value, row.id, row.threadId));
}
function checkedHumanStep(value: unknown, rowId: string, rowThreadId: string | null): HumanStepV1 {
  const step = checkedBackgroundState(humanStepV1Schema, value);
  if (step.requestId !== rowId || rowThreadId !== step.owner.threadId || step.resumeBinding.threadId !== step.owner.threadId) invalidBackgroundState();
  return step;
}
export function storedHumanStep(store: Store, requestId: string): HumanStepV1 | null {
  const row = backgroundRow(store, "humanStep", requestId);
  return row ? checkedHumanStep(row.value, requestId, row.threadId) : null;
}
export function storedHumanSteps(store: Store): HumanStepV1[] {
  return backgroundRows(store, "humanStep").map(row => checkedHumanStep(row.value, row.id, row.threadId));
}
function humanReceiptKeyParts(rowId: string): [string, number] {
  try {
    const parsed = JSON.parse(rowId) as unknown;
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === "string" && Number.isSafeInteger(parsed[1]) && parsed[1] > 0) return [parsed[0], parsed[1] as number];
  } catch { /* handled below */ }
  invalidBackgroundState();
}
export function storedHumanAnswerReceipt(store: Store, rowId: string, ownerThreadId: string): z.infer<typeof humanAnswerReceiptSchema> | null {
  const row = backgroundRow(store, "humanAnswerReceipt", rowId);
  if (!row) return null;
  const receipt = checkedBackgroundState(humanAnswerReceiptSchema, row.value);
  const [requestId, revision] = humanReceiptKeyParts(rowId);
  if (row.threadId !== ownerThreadId || receipt.requestRevision !== revision || receipt.inputId !== `human:${requestId}:${revision}`) invalidBackgroundState();
  return receipt;
}
export function storedRequest(store: Store, requestId: string): { id: string; threadId: string; revision: number; status: string; response?: unknown } | null {
  const row = backgroundRow(store, "request", requestId);
  if (!row) return null;
  const request = checkedBackgroundState(backgroundRequestSchema, row.value) as { id: string; threadId: string; revision: number; status: string; response?: unknown };
  if (request.id !== requestId || row.threadId !== request.threadId) invalidBackgroundState();
  return request;
}
export function storedIntake(store: Store, intakeId: string): z.infer<typeof backgroundIntakeSchema> | null {
  const row = backgroundRow(store, "intakeRecord", intakeId);
  if (!row) return null;
  const intake = checkedBackgroundState(backgroundIntakeSchema, row.value);
  if (intake.intakeId !== intakeId || row.threadId !== null) invalidBackgroundState();
  return intake;
}
export function storedWakeup(store: Store, wakeupId: string): WakeupRecord | null {
  const row = backgroundRow(store, "backgroundWakeup", wakeupId);
  if (!row) return null;
  const wakeup = checkedBackgroundState(backgroundWakeupSchema, row.value) as WakeupRecord;
  if (wakeup.wakeupId !== wakeupId || row.threadId !== null) invalidBackgroundState();
  return wakeup;
}
export function storedThread(store: Store, threadId: string): Thread | null {
  const row = backgroundRow(store, "thread", threadId);
  if (!row) return null;
  const thread = checkedBackgroundState(backgroundThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || row.threadId !== threadId) invalidBackgroundState();
  return thread;
}

export function storedContinuationOutbox(store: Store, inputId: string, ownerThreadId: string): z.infer<typeof continuationOutboxSchema> | null {
  const row = backgroundRow(store, "outbox", inputId);
  if (!row || row.threadId !== ownerThreadId) return null;
  const input = continuationOutboxSchema.safeParse(row.value);
  if (!input.success || input.data.threadId !== ownerThreadId || typeof input.data.runId !== "string") return null;
  return input.data;
}

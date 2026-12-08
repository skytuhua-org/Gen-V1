import { z } from "zod";
import { Sha256Hex } from './hashing.ts';
import { toolOwnerSchema } from "./tool-effects.ts";
import type { ToolResultHandleV1 } from "./request-context.ts";

/** M10 durable background work contracts. The host Store is the only writer;
 * timestamps, event payloads and external content never supply execution
 * authority. Timezone is display metadata only in this version. */

export const BACKGROUND_SCHEDULER_LIMITS = {
  tickMs: 1_000,
  dueBatchLimit: 50,
  leaseMs: 30_000,
  heartbeatMs: 10_000,
  idleMinIntervalMs: 60_000,
  intakePollMs: 60_000,
  intakePageSize: 100,
  intakePollPages: 3,
  retryDelaysMs: [1_000, 2_000] as readonly number[],
  retryAttempts: 3,
  reviewForkDeadlineMs: 60_000,
  reviewForkMaxModelCalls: 4,
  outputWindowBytes: 512 * 1024,
  /** Minted context handles stay model-readable for the same 60-minute
   * authority window as other context results. */
  outputHandleTtlMs: 60 * 60_000,
  shutdownDrainMs: 5_000,
} as const;

/** Allowlisted host events only. A correlation key matches an exact durable
 * identity; the event payload itself is never an authority grant. */
export const BACKGROUND_HOST_EVENTS = ["runtime.settled", "humanStep.answered"] as const;

const safeInteger = z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const safeNonnegativeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const safePositiveInteger = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const backgroundWorkKindSchema = z.enum(["COMMAND", "REVIEW", "MAINTENANCE", "EXTERNAL_TASK"]);
export type BackgroundWorkKind = z.infer<typeof backgroundWorkKindSchema>;
const backgroundLifetimeSchema = z.enum(["RUN", "APPROVED_SERVICE"]);
const backgroundWorkStateSchema = z.enum(["QUEUED", "RUNNING", "WAITING_HUMAN", "WAITING_EVENT", "BLOCKED", "SETTLED", "UNKNOWN"]);
const backgroundOutcomeSchema = z.enum(["SUCCEEDED", "FAILED", "CANCELLED"]);
export type BackgroundOutcome = z.infer<typeof backgroundOutcomeSchema>;

/** Exact owned-process identity: PID alone is never sufficient. The creation
 * token binds the observed process instance (Linux /proc starttime); a null
 * token means identity is unproven and reads/stops must return UNKNOWN. */
const processIdentityV1Schema = z.strictObject({
  pid: safePositiveInteger,
  creationToken: z.string().min(1).max(200).nullable(),
  platform: z.string().min(1).max(40),
  capturedAt: z.string().min(1),
});
export type ProcessIdentityV1 = z.infer<typeof processIdentityV1Schema>;

export const backgroundWorkV1Schema = z.strictObject({
  workId: z.string().min(1).max(200),
  owner: toolOwnerSchema,
  kind: backgroundWorkKindSchema,
  effectId: z.string().min(1).max(200).nullable(),
  processIdentity: processIdentityV1Schema.nullable(),
  lifetime: backgroundLifetimeSchema.default("RUN"),
  state: backgroundWorkStateSchema,
  outcome: backgroundOutcomeSchema.nullable(),
  blockedReason: z.string().min(1).max(200).nullable(),
  leaseGeneration: safeNonnegativeInteger,
  leaseExpiresAtMs: safeInteger.nullable(),
  deadlineMs: safeInteger,
  outputRef: z.string().min(1).max(300).nullable(),
}).refine(value => value.state !== "SETTLED" || value.outcome !== null, "SETTLED requires an observed terminal outcome")
  .refine(value => value.state !== "UNKNOWN" || value.outcome === null, "UNKNOWN must not claim an outcome");
export type BackgroundWorkV1 = z.infer<typeof backgroundWorkV1Schema>;

export const wakeupTriggerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("AT_UTC"), dueAtMs: safeInteger }),
  z.strictObject({ kind: z.literal("INTERVAL_UTC"), anchorMs: safeInteger, intervalMs: safePositiveInteger }),
  z.strictObject({ kind: z.literal("HOST_EVENT"), eventKind: z.enum(BACKGROUND_HOST_EVENTS), correlationKey: z.string().min(1).max(300) }),
]);
export type WakeupTriggerV1 = z.infer<typeof wakeupTriggerSchema>;

const wakeupStateSchema = z.enum(["PENDING", "CLAIMED", "DELIVERED", "CANCELLED", "BLOCKED"]);

export const wakeupV1Schema = z.strictObject({
  wakeupId: z.string().min(1).max(200),
  taskId: z.string().min(1).max(200),
  scheduleRevision: safePositiveInteger,
  trigger: wakeupTriggerSchema,
  /** Display metadata only; never used to compute due instants in v6. */
  scheduleTimezone: z.string().min(1).max(100).nullable(),
  occurrenceKey: z.string().min(1).max(600).nullable(),
  state: wakeupStateSchema,
  claimGeneration: safeNonnegativeInteger,
  leaseExpiresAtMs: safeInteger.nullable(),
  deadlineMs: safeInteger,
});
export type WakeupV1 = z.infer<typeof wakeupV1Schema>;

export const occurrenceKeyForTime = (wakeupId: string, scheduleRevision: number, scheduledDueAtMs: number): string =>
  JSON.stringify([wakeupId, scheduleRevision, scheduledDueAtMs]);
export const occurrenceKeyForEvent = (wakeupId: string, scheduleRevision: number, hostEventId: string): string =>
  JSON.stringify([wakeupId, scheduleRevision, hostEventId]);

const occurrenceStateSchema = z.enum(["PENDING", "CLAIMED", "DELIVERED", "SKIPPED", "CANCELLED", "UNKNOWN"]);
const occurrenceDispatchSchema = z.enum(["NOT_DISPATCHED", "DISPATCHED_UNCONFIRMED", "RECEIPT_CONFIRMED"]);

/** Durable per-occurrence receipt. One successful admission per key; a skipped
 * occurrence is persisted, never burst-replayed. */
export const backgroundOccurrenceV1Schema = z.strictObject({
  occurrenceKey: z.string().min(1).max(600),
  wakeupId: z.string().min(1).max(200),
  scheduleRevision: safePositiveInteger,
  scheduledDueAtMs: safeInteger.nullable(),
  hostEventId: z.string().min(1).max(300).nullable(),
  state: occurrenceStateSchema,
  dispatch: occurrenceDispatchSchema,
  claimGeneration: safeNonnegativeInteger,
  admissionId: z.string().min(1).max(200).nullable(),
  leaseExpiresAtMs: safeInteger.nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type BackgroundOccurrenceV1 = z.infer<typeof backgroundOccurrenceV1Schema>;

const humanStepDeliverySchema = z.enum(["PENDING", "ANSWERED", "DECLINED", "SUPERSEDED", "UNKNOWN"]);
const humanRequiredActionSchema = z.enum(["answer", "approval", "credential"]);

export const humanStepV1Schema = z.strictObject({
  requestId: z.string().min(1).max(200),
  owner: toolOwnerSchema,
  questionRevision: safePositiveInteger,
  responseSchema: z.record(z.string(), z.unknown()),
  requiredAction: humanRequiredActionSchema,
  deliveryState: humanStepDeliverySchema,
  resumeBinding: z.strictObject({ workId: z.string().min(1).max(200), threadId: z.string().min(1).max(200) }),
});
export type HumanStepV1 = z.infer<typeof humanStepV1Schema>;

const intakeDispositionSchema = z.enum(["REJECTED", "PROPOSED", "APPROVED"]);

export const intakeV1Schema = z.strictObject({
  intakeId: z.string().min(1).max(200),
  sourceInstallation: z.string().min(1).max(200),
  repositoryId: safePositiveInteger,
  eventId: z.string().min(1).max(200),
  deliveryId: z.string().min(1).max(300),
  payloadDigest: Sha256Hex,
  receivedAt: z.string().min(1),
  proposedTask: z.strictObject({
    title: z.string().min(1).max(300),
    sourceUrl: z.string().min(1).max(2048),
    issueNumber: safePositiveInteger,
  }),
  disposition: intakeDispositionSchema,
});
export type IntakeV1 = z.infer<typeof intakeV1Schema>;

/** Auxiliary model budget a fork run must be admitted under. */
interface ReviewForkBudgetV1 {
  maxCalls: number;
  maxTokens: number;
}

export interface ReviewForkSourceCutV1 {
  /** Exact parent native session path used only as immutable migration input. */
  sessionPath: string;
  /** Frozen source messages materialized for the fork; no live parent mutation. */
  messages: readonly unknown[];
}

/** Request a review/idle fork on the pinned wrapper. The digest pins the exact
 * immutable source cut; ambient plugins are never enabled and no runtime is copied. */
export interface ReviewForkRequestV1 {
  sourceCutDigest: string;
  sourceCut: ReviewForkSourceCutV1;
  toolList: readonly string[];
  auxiliaryBudget: ReviewForkBudgetV1;
  parentThreadId: string;
}

/** Disposal resolves only after owned runtime/model-capacity teardown is
 * confirmed by the adapter. `teardownConfirmed` is false before that proof. */
export interface ReviewForkHandleV1 {
  forkId: string;
  deadlineMs: number;
  readonly teardownConfirmed: boolean;
  cancel(): Promise<void>;
  dispose(): Promise<void>;
}

/** Callable fork API a pinned wrapper may expose. Absent means the host reports
 * UNSUPPORTED_FORK after the auxiliary-budget check. */
export type ReviewForkApi = (request: ReviewForkRequestV1) => ReviewForkHandleV1;

/** Host-owned hold reasons. These are blockedReason strings, never values of
 * the strict ImplementationEvidenceV3 status enumerations. */
export const BACKGROUND_HOLD_REASONS = {
  executionProfile: "HOLD_EXECUTION_PROFILE",
  supervisor: "HOLD_SUPERVISOR",
  forkApi: "HOLD_FORK_API",
  sourceDrift: "HOLD_SOURCE_DRIFT",
  worktreeOwner: "HOLD_WORKTREE_OWNER",
  toolchain: "HOLD_TOOLCHAIN",
} as const;

const M10_FLAG_KEYS = ["jobs.backgroundV1", "jobs.serviceLifetimeV1", "jobs.idleReviewV1", "integrations.intakeV1"] as const;
export type M10FlagKey = (typeof M10_FLAG_KEYS)[number];

/** M10→M04 output publication seam (#2014 T02). The coordinator hands the
 * bounded retained window to the service; the service mints a canonical
 * ToolResultHandleV1 in private custody under current authority. `bytes`
 * are the raw retained stream bytes; `startByte` is the offset of the first
 * retained byte in the original stream and `omittedBytes` the count dropped
 * ahead of it. Owner fields are the work's immutable admission binding —
 * never the current thread's, so a drifted owner keeps its own record. */
export type BackgroundOutputPublicationV1 = {
  workId: string;
  owner: { threadId: string; runId: string | null; epoch: number; projectId: string | null; workspaceId: string | null; accountBinding: string | null };
  effectId: string | null;
  bytes: Uint8Array;
  startByte: number;
  omittedBytes: number;
};


const responseId = z.string().min(1).max(200);
const responseIsoDate = z.iso.datetime({offset: true}).max(64);
const responseCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const responseText = z.string().max(2048);
const responseOwnerSchema = z.strictObject({
  threadId: z.string().min(1).max(200),
  runId: z.string().min(1).max(200).nullable(),
  epoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  projectId: z.string().min(1).max(200).nullable(),
  workspaceId: z.string().min(1).max(200).nullable(),
  accountBinding: z.string().min(1).max(300).nullable(),
});
export const backgroundWorkItemResponseSchema = z.strictObject({
  workId: responseId,
  owner: responseOwnerSchema,
  kind: backgroundWorkKindSchema,
  lifetime: backgroundLifetimeSchema,
  state: backgroundWorkStateSchema,
  outcome: backgroundOutcomeSchema.nullable(),
  blockedReason: z.string().min(1).max(200).nullable(),
  title: z.string().min(1).max(300),
  command: z.strictObject({
    executable: z.string().min(1).max(1024),
    argv: z.array(z.string().max(4096)).max(64),
    cwd: z.string().min(1).max(1024),
  }).nullable(),
  processIdentity: z.strictObject({pid: safePositiveInteger, creationToken: z.string().min(1).max(200).nullable()}).nullable(),
  deadlineMs: responseCount,
  startedAtMs: responseCount.nullable(),
  settledAtMs: responseCount.nullable(),
  outputRef: z.string().min(1).max(300).nullable(),
  error: responseText.nullable(),
  createdAt: responseIsoDate,
  updatedAt: responseIsoDate,
});
export const backgroundScheduleResponseSchema = z.strictObject({
  wakeupId: responseId,
  taskId: responseId,
  state: wakeupStateSchema,
  paused: z.boolean(),
  trigger: wakeupTriggerSchema,
  scheduleTimezone: z.string().min(1).max(100).nullable(),
  nextDueAtMs: responseCount.nullable(),
  lastRunAtMs: responseCount.nullable(),
  skippedTotal: responseCount,
});
export const backgroundHumanStepResponseSchema = z.strictObject({
  requestId: responseId,
  owner: responseOwnerSchema,
  questionRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  responseSchema: z.record(z.string().max(200), z.unknown()).refine(value => Object.keys(value).length <= 32),
  requiredAction: humanRequiredActionSchema,
  deliveryState: humanStepDeliverySchema,
  resumeBinding: z.strictObject({workId: responseId, threadId: responseId}),
});
export const backgroundIntakeRecordResponseSchema = z.strictObject({
  intakeId: responseId,
  sourceInstallation: z.string().min(1).max(200),
  repositoryId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  eventId: z.string().min(1).max(200),
  receivedAt: responseIsoDate,
  disposition: intakeDispositionSchema,
  rejectionReason: z.string().max(200).nullable(),
  proposedTask: z.strictObject({title: z.string().min(1).max(300), sourceUrl: z.string().min(1).max(2048), issueNumber: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)}),
  decision: z.strictObject({commandId: responseId, at: responseIsoDate, threadId: responseId.nullable()}).nullable(),
});
export const backgroundViewResponseSchema = z.strictObject({
  sequence: responseCount,
  works: z.array(backgroundWorkItemResponseSchema).max(200),
  schedules: z.array(backgroundScheduleResponseSchema).max(200),
  humanSteps: z.array(backgroundHumanStepResponseSchema).max(200),
  idleOptIns: z.array(z.strictObject({projectId: responseId, profileId: responseId, enabled: z.boolean(), intervalMs: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)})).max(200),
  intake: z.strictObject({
    status: z.strictObject({
      enabled: z.boolean(),
      available: z.boolean(),
      config: z.strictObject({repositoryId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), enabled: z.boolean(), sourceInstallation: z.string().min(1).max(200).nullable()}).nullable(),
      lastPollAt: responseIsoDate.nullable(),
      lastError: responseText.nullable(),
    }),
    records: z.array(backgroundIntakeRecordResponseSchema).max(200),
  }),
  closeSummary: z.strictObject({serviceSupervisorProven: z.boolean(), runWorkStopsWithApp: z.boolean(), uncertainWork: responseCount, activeWork: responseCount}),
});
export const backgroundOutputPageResponseSchema = z.strictObject({
  workId: responseId,
  output: z.string().max(BACKGROUND_SCHEDULER_LIMITS.outputWindowBytes),
  start: responseCount,
  cursor: responseCount,
  exited: z.boolean(),
  exitCode: z.number().int().min(-2147483648).max(2147483647).nullable(),
  truncated: z.boolean(),
}).refine(value => value.cursor >= value.start);

export type BackgroundOutputPublisherV1 = (input: BackgroundOutputPublicationV1) => Promise<ToolResultHandleV1 | null>;

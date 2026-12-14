import { z } from 'zod';
import { inferenceBudgetSchema, nativeContextProjectionSchema } from './request-context.ts';

const boundedId = z.string().min(1).max(200);
const isoDate = z.iso.datetime({ offset: true }).max(64);
const nonNegativeInt = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const nullableNonNegativeInt = nonNegativeInt.nullable();

export const taskStatusSchema = z.enum([
  'ready',
  'working',
  'awaiting_input',
  'stopped',
  'interrupted',
  'completed',
  'failed',
]);

export const threadPresentationSchema = z.strictObject({
  pinned: z.boolean().optional(),
  unread: z.boolean().optional(),
  settled: z.boolean().optional(),
  order: z.number().finite().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).optional(),
  completionAlertsMuted: z.boolean().optional(),
});

export const durableThreadSchema = z.strictObject({
  id: boundedId,
  title: z.string().max(1024),
  projectName: z.string().max(1024).nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
  status: taskStatusSchema,
  epoch: nonNegativeInt,
  runId: boundedId.nullable(),
  modelId: z.string().max(300).nullable(),
  sessionPath: z.string().max(4096).nullable(),
  accountId: boundedId.nullable().optional(),
  mode: z.enum(['plan', 'build']).optional(),
  kind: z.enum(['main', 'side', 'delegate']).optional(),
  parentThreadId: boundedId.optional(),
  jobId: boundedId.optional(),
  projectId: boundedId.optional(),
  workspaceId: boundedId.optional(),
  sideParentId: boundedId.optional(),
  thinkingLevel: z.string().max(40).nullable().optional(),
  error: z.string().max(4096).nullable().optional(),
  presentation: threadPresentationSchema.optional(),
});

export const threadOwnerAuthoritySchema = durableThreadSchema.pick({
  id: true,
  epoch: true,
  runId: true,
  modelId: true,
  sessionPath: true,
  projectId: true,
  workspaceId: true,
  accountId: true,
});
export type ThreadOwnerAuthority = z.infer<typeof threadOwnerAuthoritySchema>;

const contextCategorySchema = z.enum(['SYSTEM', 'INSTRUCTION', 'MEMORY', 'USER', 'TOOL', 'REFERENCE']);
const contextMeasurementSchema = z.enum(['PROVIDER', 'TOKENIZER', 'BYTE_ONLY']);

const contextRelevanceObservationSchema = z.strictObject({
  cutId: boundedId,
  observedAtSequence: nonNegativeInt,
  candidateIds: z.array(boundedId).max(256),
  estimatedSavingsBytes: nonNegativeInt,
  inspectionBudgetBytes: nonNegativeInt,
  inspectedResults: nonNegativeInt,
  protectedResults: nonNegativeInt,
  omittedResults: nonNegativeInt,
  source: z.literal('HOST_READ_RESULTS'),
  measurement: z.literal('BYTE_ONLY'),
  shadow: z.strictObject({
    status: z.enum(['OBSERVER_UNAVAILABLE', 'COMPLETED', 'TIMED_OUT', 'FAILED', 'CANCELLED']),
    candidateIds: z.array(boundedId).max(256),
    estimatedSavingsBytes: nonNegativeInt,
    measurement: z.literal('BYTE_ONLY'),
    requestObservationRef: boundedId.optional(),
  }).optional(),
});

const contextRequestObservationSchema = z.strictObject({
  threadId: boundedId,
  runId: boundedId,
  epoch: nonNegativeInt,
  sequence: nonNegativeInt,
  promptBytes: nonNegativeInt,
  knownInputs: nonNegativeInt,
  visibility: z.literal('OPAQUE_NATIVE_CONTEXT'),
  source: z.literal('hermes'),
  toolSnapshot: z.strictObject({
    count: nonNegativeInt,
    schemaBytes: nonNegativeInt,
    digest: z.string().min(1).max(128),
  }).optional(),
  relevance: contextRelevanceObservationSchema.optional(),
  nativeSources: nativeContextProjectionSchema.optional(),
  nativeSourcesUnavailable: z.enum(['SOURCE_LIMIT', 'UNSUPPORTED_SOURCE', 'UNSUPPORTED_ADAPTER']).optional(),
});

const contextInferenceBudgetObservationSchema = z.strictObject({
  threadId: boundedId,
  runId: boundedId,
  epoch: nonNegativeInt,
  budget: inferenceBudgetSchema,
});

const projectInstructionsManifestSchema = z.strictObject({
  entries: z.array(z.strictObject({
    filename: z.string().min(1).max(512),
    resourceId: boundedId,
    scope: z.string().min(1).max(128),
    precedence: nonNegativeInt,
    digest: z.string().min(1).max(128),
    utf8Bytes: nonNegativeInt,
  })).max(256),
  duplicates: z.array(z.strictObject({
    path: z.string().min(1).max(4096),
    retainedPath: z.string().min(1).max(4096),
  })).max(256),
  overlaps: z.array(z.strictObject({
    scope: z.string().min(1).max(128),
    filenames: z.array(z.string().min(1).max(512)).max(256),
  })).max(256),
  exclusions: z.array(z.strictObject({
    filename: z.string().min(1).max(512),
    resourceId: boundedId,
    reason: z.enum([
      'UNAVAILABLE_SOURCE',
      'UNAVAILABLE_CUSTODY',
      'DENIED_SOURCE',
      'UNSUPPORTED_DIRECTIVE',
      'SOURCE_TOO_LARGE',
      'SOURCE_NOT_TEXT',
      'BYTE_BUDGET',
    ]),
  })).max(256),
  omittedRoots: nonNegativeInt,
  precedence: z.string().min(1).max(256),
});

const hostRequestProjectionSchema = z.strictObject({
  threadId: boundedId,
  runId: boundedId,
  epoch: nonNegativeInt,
  sourceCutDigest: z.string().min(1).max(128),
  measurement: z.literal('BYTE_ONLY'),
  sources: z.array(z.strictObject({
    category: contextCategorySchema,
    revision: nonNegativeInt,
    utf8Bytes: nonNegativeInt,
    inclusionReason: z.string().max(512).nullable(),
    tokens: nullableNonNegativeInt,
    measurement: contextMeasurementSchema,
    exclusionReason: z.string().max(512).nullable(),
  })).max(512),
  omittedSources: nonNegativeInt,
  projectInstructions: projectInstructionsManifestSchema.optional(),
  personalInstructions: z.strictObject({
    utf8Bytes: nonNegativeInt,
    digest: z.string().min(1).max(128),
  }).optional(),
});

const compactionBindingSchema = z.strictObject({
  generation: nonNegativeInt,
  modelId: z.string().min(1).max(300),
  accountId: boundedId.nullable(),
  workspaceId: boundedId,
  instructionDigest: z.string().min(1).max(128),
  toolRegistryDigest: z.string().min(1).max(128),
  sourceCut: z.string().min(1).max(128),
});

const compactionMetadataSchema = z.strictObject({
  version: z.literal(1),
  candidateId: boundedId,
  binding: compactionBindingSchema,
  summaryRef: boundedId.nullable(),
  sourceInterval: z.strictObject({
    firstSeq: nonNegativeInt,
    lastSeq: nonNegativeInt,
  }).nullable(),
  usageObservationRef: boundedId.nullable(),
});

const compactionProjectionSchema = z.strictObject({
  version: z.literal(1),
  candidates: z.array(z.strictObject({
    metadata: compactionMetadataSchema,
    status: z.enum(['PREPARING', 'READY', 'DISCARDED', 'APPLIED', 'FAILED']),
    verdict: z.enum(['ELIGIBLE', 'DISCARDED', 'UNSUPPORTED_COMPACTION', 'FAILED', 'APPLIED']).nullable(),
    retainedConstraints: z.array(z.string().max(512)).max(128),
    toolPairs: nonNegativeInt,
    estimatedByteReduction: nullableNonNegativeInt,
    measuredBeforeBytes: nullableNonNegativeInt,
    measuredAfterBytes: nullableNonNegativeInt,
  })).max(128),
  accounting: z.strictObject({
    attempts: nonNegativeInt,
    failed: nonNegativeInt,
    discarded: nonNegativeInt,
    costBytes: nonNegativeInt,
  }),
});

export const runtimeUsagePatchSchema = z.strictObject({
  contextTokens: nullableNonNegativeInt.optional(),
  contextWindow: nullableNonNegativeInt.optional(),
  inputTokens: nullableNonNegativeInt.optional(),
  outputTokens: nullableNonNegativeInt.optional(),
  cacheReadTokens: nullableNonNegativeInt.optional(),
  cacheWriteTokens: nullableNonNegativeInt.optional(),
  cost: z.number().finite().nullable().optional(),
  activity: z.enum(['idle', 'running', 'compacting', 'retrying', 'queued', 'starting', 'generating', 'tool', 'cleanup']).optional(),
  sessionPercent: z.number().finite().nullable().optional(),
  weeklyPercent: z.number().finite().nullable().optional(),
  contextBreakdown: z.array(z.strictObject({ label: z.string().max(200), tokens: nonNegativeInt })).max(64).optional(),
  lastRequest: contextRequestObservationSchema.optional(),
  inferenceBudget: contextInferenceBudgetObservationSchema.optional(),
  hostProjection: hostRequestProjectionSchema.optional(),
  compaction: compactionProjectionSchema.optional(),
});

const elementSpecSchema = z.strictObject({
  type: z.string().min(1).max(128),
  props: z.record(z.string(), z.unknown()),
  children: z.array(z.string().min(1).max(200)).max(500).optional(),
});

const surfaceSpecSchema = z.strictObject({
  root: z.string().min(1).max(200),
  elements: z.record(z.string(), elementSpecSchema),
});

const widgetDefinitionSchema = z.strictObject({
  hash: z.string().min(1).max(128),
  html: z.string(),
  inputSchema: z.record(z.string(), z.unknown()),
  eventSchema: z.record(z.string(), z.unknown()),
  stateSchema: z.record(z.string(), z.unknown()),
  stateSchemaVersion: nonNegativeInt,
});

const dataRefSchema = z.strictObject({
  id: boundedId,
  revision: nonNegativeInt,
  pointer: z.string().max(1024).optional(),
});

const dataBindingSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('snapshot'), ref: dataRefSchema }),
  z.strictObject({ mode: z.literal('live'), id: boundedId, pointer: z.string().max(1024).optional() }),
]);

const actionDefinitionSchema = z.strictObject({
  kind: z.enum(['agent', 'operation', 'request']),
  label: z.string().max(512).optional(),
  prompt: z.string().max(16_384).optional(),
  operationId: boundedId.optional(),
  requestId: boundedId.optional(),
  requestRevision: nonNegativeInt.optional(),
  schema: z.record(z.string(), z.unknown()).optional(),
});

const artifactPresentationSchema = z.strictObject({
  width: z.enum(['compact', 'standard', 'wide']),
  frame: z.enum(['card', 'canvas']),
});

export const durableArtifactRecordSchema = z.strictObject({
  id: boundedId,
  threadId: boundedId,
  messageId: boundedId,
  title: z.string().max(1024),
  purpose: z.string().max(4096),
  kind: z.enum(['structured', 'widget']),
  revision: nonNegativeInt,
  spec: surfaceSpecSchema.nullable(),
  widget: widgetDefinitionSchema.nullable(),
  bindings: z.record(z.string(), dataBindingSchema),
  actions: z.record(z.string(), actionDefinitionSchema),
  stateId: boundedId,
  lifecycle: z.enum(['active', 'archived']),
  placement: z.enum(['inline', 'expanded']),
  pinned: z.boolean(),
  presentation: artifactPresentationSchema.optional(),
  catalogVersion: z.string().min(1).max(64),
  createdAt: isoDate,
  updatedAt: isoDate,
});

export const artifactAuthoritySchema = durableArtifactRecordSchema.pick({
  id: true,
  threadId: true,
  kind: true,
  revision: true,
  spec: true,
  widget: true,
  stateId: true,
  lifecycle: true,
});
export type ArtifactAuthority = z.infer<typeof artifactAuthoritySchema>;

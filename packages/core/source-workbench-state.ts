import {sha256Hex as hash} from './hash.ts';
import {z} from 'zod';
import {HarnessError, type ArtifactRecord, type DataRecord, type Message, type ResourceGrant, type Thread} from '../contracts/index.ts';
import {WORKBENCH_LIMITS, logicalOwnerV1Schema, selectedSourceV1Schema, sourceRefsV1Schema, type LogicalOwnerV1, type SelectedSourceV1, type SourceRefV1} from '../contracts/source-selection.ts';
import {deliverableAssessmentV1Schema, verificationDeclarationV1Schema, type DeliverableAssessmentV1, type VerificationDeclarationV1} from '../contracts/verification.ts';
import type {RequestContextV1, RequestPreparationV1} from '../contracts/request-context.ts';
import type {Store} from '../storage/store.ts';
import {Sha256Hex} from '../contracts/hashing.ts';
import {toolEffectSchema, type ToolEffectRecord} from '../contracts/tool-effects.ts';
import {verificationIntentSchema} from '../contracts/verification-workflow.ts';

/* Durable workbench rows are authority for owner fencing, captured evidence,
 * queued-input recovery and artifact/data custody. Validate the fields this
 * host interprets plus exact storage key/custody before use. */
function invalidWorkbenchState(): never {
  throw new HarnessError('SOURCE_WORKBENCH_STORE_INVALID', 'Durable source workbench state is invalid.');
}
export function rethrowInvalidWorkbenchState(error: unknown): void {
  if (error instanceof HarnessError && error.code === 'SOURCE_WORKBENCH_STORE_INVALID') throw error;
}
export function checkedWorkbenchState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidWorkbenchState();
  return parsed.data;
}
export function workbenchJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidWorkbenchState(); }
}
function workbenchRow(store: Store, kind: string, id: string): {threadId: string | null; value: unknown} | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as {threadId: string | null; body: string} | undefined;
  return row === undefined ? null : {threadId: row.threadId, value: workbenchJson(row.body)};
}
function workbenchRows(store: Store, kind: string, threadId?: string): {id: string; threadId: string | null; value: unknown}[] {
  const rows = (threadId === undefined
    ? store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all(kind)
    : store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all(kind, threadId)) as {id: string; threadId: string | null; body: string}[];
  return rows.map(row => ({id: row.id, threadId: row.threadId, value: workbenchJson(row.body)}));
}
export function assertWorkbenchJsonRows(store: Store, kind: string, threadId: string): void {
  const malformed = store.db.prepare("SELECT 1 AS found FROM entities WHERE kind=? AND thread_id=? AND CASE WHEN json_valid(body)<>1 THEN 1 WHEN json_type(body)<>'object' THEN 1 ELSE 0 END = 1 LIMIT 1").get(kind, threadId);
  if (malformed) invalidWorkbenchState();
}
const workbenchId = z.string().min(1).max(500);
const workbenchIdentitySchema = z.strictObject({dev: z.string().min(1), ino: z.string().min(1)});
const workbenchThreadSchema = z.looseObject({
  id: z.string().min(1), epoch: z.number().int().nonnegative(), runId: z.string().nullable(), modelId: z.string().nullable(), sessionPath: z.string().nullable(),
  accountId: z.string().nullable().optional(), projectId: z.string().nullable().optional(), workspaceId: z.string().nullable().optional(),
  sideParentId: z.string().nullable().optional(), kind: z.enum(['main', 'side', 'delegate']).optional(),
});
const workspaceProjectSchema = z.looseObject({id: z.string().min(1), authority: z.looseObject({kind: z.string().min(1)})});
const workspaceProjectRootSchema = z.looseObject({path: z.string().min(1), identity: workbenchIdentitySchema.optional()});
const workspaceBindingSchema = z.looseObject({id: z.string().min(1), threadId: z.string().min(1), projectId: z.string().nullable(), path: z.string().min(1), identity: workbenchIdentitySchema.optional()});
const resourceGrantSchema = z.looseObject({
  id: workbenchId, threadId: z.string().min(1), kind: z.enum(['project', 'file', 'database', 'export', 'attachment']),
  path: z.string().min(1), label: z.string(), createdAt: z.string().min(1), identity: workbenchIdentitySchema.optional(),
});
const dataBindingSchema = z.union([
  z.strictObject({mode: z.literal('snapshot'), ref: z.strictObject({id: workbenchId, revision: z.number().int().positive(), pointer: z.string().optional()})}),
  z.strictObject({mode: z.literal('live'), id: workbenchId, pointer: z.string().optional()}),
]);
const artifactRecordSchema = z.looseObject({
  id: workbenchId, threadId: z.string().min(1), title: z.string(), kind: z.enum(['structured', 'widget']), revision: z.number().int().positive(),
  lifecycle: z.enum(['active', 'archived']), bindings: z.record(z.string(), dataBindingSchema),
});
const dataRecordSchema = z.looseObject({id: workbenchId, threadId: z.string().min(1), revision: z.number().int().positive(), value: z.unknown()});
const messageSchema = z.looseObject({id: workbenchId, threadId: z.string().min(1), role: z.enum(['user', 'assistant', 'activity']), content: z.string()});
const sourceCaptureSchema = z.looseObject({
  id: workbenchId, threadId: z.string().min(1), source: selectedSourceV1Schema, label: z.string().max(300), text: z.string().refine(value => Buffer.byteLength(value, 'utf8') <= WORKBENCH_LIMITS.maxSelectedBytes),
  ownerStamp: Sha256Hex, scopeDigest: Sha256Hex, selectedDigest: Sha256Hex, accountUnbound: z.literal(true).optional(),
});
const sourceAccountAdmissionSchema = z.strictObject({
  threadId: z.string().min(1), inputId: workbenchId, logicalOwner: logicalOwnerV1Schema, accountId: z.string().nullable(), unboundOwnerStamp: Sha256Hex, ownerStamp: Sha256Hex,
});
const queuedInputSchema = z.looseObject({
  id: workbenchId, threadId: z.string().min(1), content: z.string(), status: z.enum(['persisted', 'processing', 'handled']), runId: z.string().nullable(),
  enteredRuntime: z.boolean().optional(), requestContextId: z.string().optional(), sourceRefs: sourceRefsV1Schema.optional(),
  sourceFailure: z.strictObject({code: z.string().min(1), reason: z.string()}).optional(),
  sourceRecovery: z.strictObject({action: z.enum(['KEEP_CAPTURED', 'CANCEL']), commandId: z.string().min(1), at: z.string().min(1), resumeRequired: z.boolean()}).optional(),
});

const requestContextRecordSchema = z.looseObject({
  status: z.literal('HOST_PREPARED'), inputId: workbenchId, runId: z.string().min(1), epoch: z.number().int().nonnegative(),
  preparation: z.looseObject({threadId: z.string().min(1), projectId: z.string().nullable(), workspaceId: z.string().min(1), accountId: z.string().nullable()}),
  receipt: z.looseObject({
    requestId: workbenchId,
    owner: z.looseObject({threadId: z.string().min(1), workspaceId: z.string().min(1)}),
    modelBinding: z.looseObject({accountId: z.string().nullable()}),
  }),
});

const latestRequestContextReceiptSchema = z.looseObject({
  receipt: z.looseObject({
    requestId: workbenchId,
    owner: z.looseObject({threadId: z.string().min(1), workspaceId: z.string().min(1)}),
    contextGeneration: z.number().int().nonnegative(),
    sourceCut: z.looseObject({revisionDigest: Sha256Hex}),
    modelBinding: z.looseObject({modelId: z.string().min(1), accountId: z.string().nullable()}),
    instructionDigest: Sha256Hex,
    toolRegistryDigest: Sha256Hex,
    segments: z.array(z.looseObject({
      category: z.enum(['SYSTEM', 'INSTRUCTION', 'MEMORY', 'USER', 'TOOL', 'REFERENCE']),
      sourceId: z.string().min(1), sourceRevision: z.number().int().nonnegative(),
    })).max(1024),
  }),
});
/** Latest-receipt compaction authority is narrower than the full workbench
 * context scan: older unrelated rows must not hide or rewrite the latest row. */
export function latestStoredRequestContextReceipt(store: Store, threadId: string): RequestContextV1 | null {
  const row = store.db.prepare("SELECT id, thread_id AS threadId, body FROM entities WHERE kind='requestContextReceipt' AND thread_id=? ORDER BY rowid DESC LIMIT 1").get(threadId) as {id: string; threadId: string | null; body: string} | undefined;
  if (!row) return null;
  const record = checkedWorkbenchState(latestRequestContextReceiptSchema, workbenchJson(row.body));
  const receipt = record.receipt as unknown as RequestContextV1;
  if (receipt.requestId !== row.id || receipt.owner.threadId !== threadId || row.threadId !== threadId) invalidWorkbenchState();
  return receipt;
}
export function checkedQueuedInput(value: unknown, rowId: string, rowThreadId: string | null): WorkbenchQueuedInput {
  const input = checkedWorkbenchState(queuedInputSchema, value) as unknown as WorkbenchQueuedInput;
  if (input.id !== rowId || rowThreadId !== input.threadId) invalidWorkbenchState();
  return input;
}
export function storedRequestContextRows(store: Store, threadId: string): RequestContextRecord[] {
  const rows = store.db.prepare("SELECT id, thread_id AS threadId, body FROM entities WHERE kind='requestContextReceipt' AND thread_id=? ORDER BY rowid DESC LIMIT 128").all(threadId) as {id: string; threadId: string | null; body: string}[];
  return rows.map(row => {
    const record = checkedWorkbenchState(requestContextRecordSchema, workbenchJson(row.body)) as unknown as RequestContextRecord;
    if (record.receipt.requestId !== row.id || row.threadId !== threadId) invalidWorkbenchState();
    return record;
  });
}

export function storedWorkbenchThread(store: Store, threadId: string): Thread | null {
  const row = workbenchRow(store, 'thread', threadId);
  if (!row) return null;
  const thread = checkedWorkbenchState(workbenchThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || row.threadId !== threadId) invalidWorkbenchState();
  return thread;
}
export function storedWorkspaceProject(store: Store, projectId: string): z.infer<typeof workspaceProjectSchema> | null {
  const row = workbenchRow(store, 'workspaceProject', projectId);
  if (!row) return null;
  const project = checkedWorkbenchState(workspaceProjectSchema, row.value);
  if (project.id !== projectId || row.threadId !== null) invalidWorkbenchState();
  return project;
}
export function storedWorkspaceProjectRoot(store: Store, projectId: string): z.infer<typeof workspaceProjectRootSchema> | null {
  const row = workbenchRow(store, 'workspaceProjectRoot', projectId);
  if (!row) return null;
  if (row.threadId !== null) invalidWorkbenchState();
  return checkedWorkbenchState(workspaceProjectRootSchema, row.value);
}
export function storedWorkspaceBinding(store: Store, workspaceId: string): z.infer<typeof workspaceBindingSchema> | null {
  const row = workbenchRow(store, 'workspaceBinding', workspaceId);
  if (!row) return null;
  const binding = checkedWorkbenchState(workspaceBindingSchema, row.value);
  if (binding.id !== workspaceId || row.threadId !== binding.threadId) invalidWorkbenchState();
  return binding;
}
export function storedResourceGrant(store: Store, sourceId: string): ResourceGrant | null {
  const row = workbenchRow(store, 'resource', sourceId);
  if (!row) return null;
  const grant = checkedWorkbenchState(resourceGrantSchema, row.value) as unknown as ResourceGrant;
  if (grant.id !== sourceId || row.threadId !== grant.threadId) invalidWorkbenchState();
  return grant;
}
export function storedResourceGrants(store: Store, threadId: string): ResourceGrant[] {
  return workbenchRows(store, 'resource', threadId).map(row => {
    const grant = checkedWorkbenchState(resourceGrantSchema, row.value) as unknown as ResourceGrant;
    if (grant.id !== row.id || row.threadId !== grant.threadId) invalidWorkbenchState();
    return grant;
  });
}
export function storedArtifact(store: Store, artifactId: string): ArtifactRecord | null {
  const row = workbenchRow(store, 'artifact', artifactId);
  if (!row) return null;
  const artifact = checkedWorkbenchState(artifactRecordSchema, row.value) as unknown as ArtifactRecord;
  if (artifact.id !== artifactId || row.threadId !== artifact.threadId) invalidWorkbenchState();
  return artifact;
}
export function storedArtifacts(store: Store, threadId: string): ArtifactRecord[] {
  return workbenchRows(store, 'artifact', threadId).map(row => {
    const artifact = checkedWorkbenchState(artifactRecordSchema, row.value) as unknown as ArtifactRecord;
    if (artifact.id !== row.id || row.threadId !== artifact.threadId) invalidWorkbenchState();
    return artifact;
  });
}
function checkedDataRecord(value: unknown): DataRecord {
  return checkedWorkbenchState(dataRecordSchema, value) as unknown as DataRecord;
}
export function storedData(store: Store, dataId: string): DataRecord | null {
  const row = workbenchRow(store, 'data', dataId);
  if (!row) return null;
  const data = checkedDataRecord(row.value);
  if (data.id !== dataId || row.threadId !== data.threadId) invalidWorkbenchState();
  return data;
}
export function storedDataVersion(store: Store, key: string): DataRecord | null {
  const row = workbenchRow(store, 'dataVersion', key);
  if (!row) return null;
  const data = checkedDataRecord(row.value);
  if (`${data.id}@${data.revision}` !== key || row.threadId !== data.threadId) invalidWorkbenchState();
  return data;
}
export function storedMessage(store: Store, messageId: string): Message | null {
  const row = workbenchRow(store, 'message', messageId);
  if (!row) return null;
  const message = checkedWorkbenchState(messageSchema, row.value) as unknown as Message;
  if (message.id !== messageId || row.threadId !== message.threadId) invalidWorkbenchState();
  return message;
}
export function storedSourceCapture(store: Store, captureId: string): SourceCapture | null {
  const row = workbenchRow(store, 'sourceCapture', captureId);
  if (!row) return null;
  const capture = checkedWorkbenchState(sourceCaptureSchema, row.value) as SourceCapture;
  if (capture.id !== captureId || row.threadId !== capture.threadId || capture.source.logicalOwner.threadId !== capture.threadId || hash(capture.text) !== capture.selectedDigest) invalidWorkbenchState();
  return capture;
}
export function storedSourceAccountAdmission(store: Store, threadId: string): SourceAccountAdmission | null {
  const row = workbenchRow(store, 'sourceAccountAdmission', threadId);
  if (!row) return null;
  const admission = checkedWorkbenchState(sourceAccountAdmissionSchema, row.value);
  if (admission.threadId !== threadId || row.threadId !== threadId) invalidWorkbenchState();
  return admission;
}

const workbenchToolEffectSchema = toolEffectSchema.extend({
  threadId: z.string().min(1), transitions: z.array(z.unknown()).max(200),
  outcome: z.strictObject({value: z.unknown().optional(), error: z.string().optional()}).optional(),
});
function latestWorkbenchRows(store: Store, kind: string, threadId: string, limit: number): {id: string; threadId: string | null; value: unknown}[] {
  const rows = store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid DESC LIMIT ?').all(kind, threadId, limit) as {id: string; threadId: string | null; body: string}[];
  return rows.reverse().map(row => ({id: row.id, threadId: row.threadId, value: workbenchJson(row.body)}));
}
function checkedStoredArtifact(value: unknown, rowId: string, rowThreadId: string | null): ArtifactRecord {
  const artifact = checkedWorkbenchState(artifactRecordSchema, value) as unknown as ArtifactRecord;
  if (artifact.id !== rowId || rowThreadId !== artifact.threadId) invalidWorkbenchState();
  return artifact;
}
export function latestStoredArtifacts(store: Store, threadId: string, limit: number): ArtifactRecord[] {
  return latestWorkbenchRows(store, 'artifact', threadId, limit).map(row => checkedStoredArtifact(row.value, row.id, row.threadId));
}
function checkedStoredCapture(value: unknown, rowId: string, rowThreadId: string | null): SourceCapture {
  const capture = checkedWorkbenchState(sourceCaptureSchema, value) as SourceCapture;
  if (capture.id !== rowId || rowThreadId !== capture.threadId || capture.source.logicalOwner.threadId !== capture.threadId || hash(capture.text) !== capture.selectedDigest) invalidWorkbenchState();
  return capture;
}
export function latestStoredSourceCaptures(store: Store, threadId: string, limit: number): SourceCapture[] {
  return latestWorkbenchRows(store, 'sourceCapture', threadId, limit).map(row => checkedStoredCapture(row.value, row.id, row.threadId));
}

export function latestStoredMessages(store: Store, threadId: string, limit: number): Message[] {
  return latestWorkbenchRows(store, 'message', threadId, limit).map(row => {
    const message = checkedWorkbenchState(messageSchema, row.value) as unknown as Message;
    if (message.id !== row.id || row.threadId !== message.threadId) invalidWorkbenchState();
    return message;
  });
}

export function storedVerificationDeclaration(store: Store, threadId: string): VerificationDeclarationV1 | null {
  const row = workbenchRow(store, 'verificationDeclaration', threadId);
  if (!row) return null;
  if (row.threadId !== threadId) invalidWorkbenchState();
  return checkedWorkbenchState(verificationDeclarationV1Schema, row.value);
}
export function storedToolEffects(store: Store, threadId: string): ToolEffectRecord[] {
  return workbenchRows(store, 'toolEffect', threadId).map(row => {
    const effect = checkedWorkbenchState(workbenchToolEffectSchema, row.value) as unknown as ToolEffectRecord;
    if (effect.invocationId !== row.id || effect.threadId !== threadId || row.threadId !== threadId) invalidWorkbenchState();
    return effect;
  });
}

const managedVerificationSchema = z.strictObject({
  operationId: workbenchId, intent: verificationIntentSchema,
  status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']),
  outcome: z.unknown().optional(), cleanupFailures: z.array(z.string()).optional(),
});
export function storedVerificationManaged(store: Store, threadId: string): z.infer<typeof managedVerificationSchema> | null {
  const row = workbenchRow(store, 'verificationManaged', threadId);
  if (!row) return null;
  if (row.threadId !== threadId) invalidWorkbenchState();
  return checkedWorkbenchState(managedVerificationSchema, row.value);
}

export function latestAssessment(store: Store, threadId: string): DeliverableAssessmentV1 | null {
  const rows = latestWorkbenchRows(store, 'assessment', threadId, 1);
  if (!rows.length) return null;
  const row = rows[0]!, assessment = checkedWorkbenchState(deliverableAssessmentV1Schema, row.value);
  if (assessment.assessmentId !== row.id || row.threadId !== threadId) invalidWorkbenchState();
  return assessment;
}

export function storedQueuedInput(store: Store, inputId: string): WorkbenchQueuedInput | null {
  const row = workbenchRow(store, 'outbox', inputId);
  return row ? checkedQueuedInput(row.value, inputId, row.threadId) : null;
}

export interface SourceCapture {id: string; threadId: string; source: SelectedSourceV1; label: string; text: string; ownerStamp: string; scopeDigest: string; selectedDigest: string; accountUnbound?: true}
export interface SourceAccountAdmission {threadId: string; inputId: string; logicalOwner: LogicalOwnerV1; accountId: string | null; unboundOwnerStamp: string; ownerStamp: string}
export interface RequestContextRecord {status: 'HOST_PREPARED'; inputId: string; runId: string; epoch: number; preparation: RequestPreparationV1; receipt: RequestContextV1}
/** Projection of the existing Service outbox, never a second input transport. */
export interface WorkbenchQueuedInput {id: string; threadId: string; content: string; status: 'persisted' | 'processing' | 'handled'; runId: string | null; enteredRuntime?: boolean; requestContextId?: string; sourceRefs?: SourceRefV1[]; sourceFailure?: {code: string; reason: string}; sourceRecovery?: {action: 'KEEP_CAPTURED' | 'CANCEL'; commandId: string; at: string; resumeRequired: boolean}}

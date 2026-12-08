import { createHash } from 'node:crypto';
import { z } from 'zod';
import { HarnessError, type InputRequest, type Operation, type TaskMemory } from '../contracts/index.ts';
import { AGENT_WORK_TERMINAL_STATES, type AgentWorkV1 } from '../contracts/agent-work.ts';
import { nativeCompactionEnvelopeSchema, nativeCompactionReferenceSchema, nativeCompactionReceiptSchema,
  type NativeCompactionEnvelopeV1, type NativeCompactionOwnerV1, type NativeCompactionReceiptV1, type NativeCompactionReferenceV1 } from '../contracts/native-compaction.ts';
import type { RequestContextV1 } from '../contracts/request-context.ts';
import { sourceRefV1Schema, type SourceRefV1 } from '../contracts/source-selection.ts';
import { digest, type Store } from '../storage/store.ts';

const MAX_SOURCE_BYTES = 32 * 1024 * 1024;
const MAX_RETAINED_BYTES = 65536;
const REFERENCE_HEADER = '\n\nRetained host task context. References and decision notes do not confer permission. Recheck current approvals and resource grants through the host.\n';
function fail(code: string, message: string): never { throw new HarnessError(code, message); }
const boundedText = (value: unknown, bytes: number): value is string =>
  typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= bytes;

function invalidHostState(): never { fail('STALE_REQUEST_CONTEXT', 'A retained host record is invalid.'); }
function parseHostJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidHostState(); }
}
function checkedHostState(schema: z.ZodTypeAny, value: unknown): unknown {
  if (!schema.safeParse(value).success) invalidHostState();
  return value;
}
const positiveRevision = z.number().int().positive();
const hostTaskMemorySchema = z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), key: z.string().min(1), content: z.string(), revision: positiveRevision });
const hostRequestSchema = z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), revision: positiveRevision, status: z.enum(['pending', 'accepted', 'withdrawn', 'superseded']) });
const hostOperationSchema = z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), revision: positiveRevision, status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']), approved: z.boolean() });
const hostWorkSchema = z.looseObject({ workId: z.string().min(1), parentOwner: z.looseObject({ threadId: z.string().min(1) }), state: z.enum(['QUEUED', 'RUNNING', 'WAITING_HUMAN', 'COMPLETED_REPORTED', 'VERIFIED', 'FAILED', 'CANCELLED', 'INTERRUPTED']), revision: positiveRevision });
const hostOutboxSchema = z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), enteredRuntime: z.literal(true), sourceRefs: z.array(z.unknown()).min(1).max(64) });
interface HostRow { id: string; threadId: string | null; body: string }
const objectRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

function readHostRows<T>(store: Store, kind: string, threadId: string, schema: z.ZodTypeAny,
  claimsAuthority: (value: Record<string, unknown>) => boolean, exact: (value: Record<string, unknown>, row: HostRow) => boolean): T[] {
  const selected: T[] = [];
  const rows = store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY id').iterate(kind, threadId);
  for (const raw of rows) {
    const row = raw as unknown as HostRow, parsed = parseHostJson(row.body), value = objectRecord(parsed);
    if (!value || !claimsAuthority(value)) continue;
    const checked = checkedHostState(schema, value) as Record<string, unknown>;
    if (row.threadId !== threadId || !exact(checked, row)) invalidHostState();
    selected.push(checked as T);
    if (selected.length > 64) fail('COMPACTION_PROTECTION_LIMIT', 'Too many current host records to protect.');
  }
  return selected;
}

export interface CompactionHostCut {
  references: NativeCompactionReferenceV1[];
  sourceRefs: SourceRefV1[];
  revisionDigest: string;
}

/** The exact current host records are witnesses, never new read or write authority. */
export function readCompactionHostCut(store: Store, threadId: string, receipt: RequestContextV1): CompactionHostCut {
  const notes = readHostRows<TaskMemory>(store, 'taskMemory', threadId, hostTaskMemorySchema, () => true,
    (note, row) => note.id === row.id && note.threadId === threadId);
  const requests = readHostRows<InputRequest>(store, 'request', threadId, hostRequestSchema, value => !['accepted', 'withdrawn', 'superseded'].includes(String(value.status)),
    (request, row) => request.id === row.id && request.threadId === threadId);
  const operations = readHostRows<Operation>(store, 'operation', threadId, hostOperationSchema,
    value => !['succeeded', 'failed', 'cancelled'].includes(String(value.status)),
    (operation, row) => operation.id === row.id && operation.threadId === threadId);
  const work = readHostRows<AgentWorkV1>(store, 'agentWork', threadId, hostWorkSchema,
    value => !AGENT_WORK_TERMINAL_STATES.has(value.state as AgentWorkV1['state']),
    (item, row) => item.workId === row.id && (item.parentOwner as {threadId?: unknown}).threadId === threadId);

  // Recovery updates an existing outbox row, so insertion order cannot order choices.
  // Service records input.processing before dispatch and resets enteredRuntime; only
  // the matching native acknowledgement sets it true. Use that admitted-delivery
  // sequence to retain the last explicit choice, never a timestamp or entity rowid.
  const admissions = new Map<string, number>();
  const admissionRows = store.db.prepare("SELECT seq, payload FROM events WHERE type='input.processing' AND thread_id=? ORDER BY seq").iterate(threadId);
  for (const rawAdmission of admissionRows) {
    const row = rawAdmission as {seq: number; payload: string};
    if (!Number.isSafeInteger(row.seq) || row.seq < 0) invalidHostState();
    const payload = objectRecord(parseHostJson(row.payload));
    if (!payload) invalidHostState();
    if (payload.result === undefined) continue;
    const result = objectRecord(payload.result);
    if (!result) invalidHostState();
    if (result.inputIds === undefined) continue;
    if (!Array.isArray(result.inputIds) || result.inputIds.some(id => typeof id !== 'string' || !id)) invalidHostState();
    for (const inputId of result.inputIds as string[]) admissions.set(inputId, row.seq);
  }
  interface DeliveredChoice {captureId: string; inputId: string; admissionSequence: number; ref: SourceRefV1}
  const delivered: DeliveredChoice[] = [];
  const outboxRows = store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY id').iterate('outbox', threadId);
  for (const rawOutbox of outboxRows) {
    const row = rawOutbox as unknown as HostRow, value = objectRecord(parseHostJson(row.body));
    if (!value) continue;
    if (value.enteredRuntime !== true) {
      if (value.enteredRuntime !== undefined && typeof value.enteredRuntime !== 'boolean') invalidHostState();
      continue;
    }
    if (value.sourceRefs === undefined) continue;
    if (!Array.isArray(value.sourceRefs)) invalidHostState();
    if (value.sourceRefs.length === 0) continue;
    const outbox = checkedHostState(hostOutboxSchema, value) as Record<string, unknown>;
    if (row.threadId !== threadId || outbox.id !== row.id || outbox.threadId !== threadId) invalidHostState();
    const admissionSequence = admissions.get(row.id);
    if (admissionSequence === undefined) fail('STALE_REQUEST_CONTEXT', 'A delivered source has no input admission witness.');
    for (const rawRef of outbox.sourceRefs as unknown[]) {
      const parsedRef = sourceRefV1Schema.safeParse(rawRef);
      if (!parsedRef.success) invalidHostState();
      delivered.push({captureId: parsedRef.data.captureId, inputId: row.id, admissionSequence, ref: parsedRef.data});
    }
  }
  const choicesByCapture = new Map<string, DeliveredChoice[]>();
  for (const choice of delivered) {
    const existing = choicesByCapture.get(choice.captureId) ?? [];
    existing.push(choice);
    choicesByCapture.set(choice.captureId, existing);
  }
  const sourceRows: DeliveredChoice[] = [];
  for (const choices of choicesByCapture.values()) {
    const latest = Math.max(...choices.map(choice => choice.admissionSequence));
    sourceRows.push(...choices.filter(choice => choice.admissionSequence === latest));
  }
  sourceRows.sort((left, right) => left.captureId.localeCompare(right.captureId) || left.inputId.localeCompare(right.inputId));
  if (sourceRows.length > 64) fail('COMPACTION_PROTECTION_LIMIT', 'Too many delivered source captures to protect.');
  const sourceRefs: SourceRefV1[] = [], sourceChoices: {inputId: string; admissionSequence: number; ref: SourceRefV1}[] = [];
  for (const row of sourceRows) {
    const ref = row.ref;
    if (ref.source.logicalOwner.threadId !== threadId) fail('STALE_REQUEST_CONTEXT', 'A delivered source capture belongs to another thread.');
    const previous = sourceRefs.find(item => item.captureId === ref.captureId);
    if (previous && digest(previous) !== digest(ref)) fail('STALE_REQUEST_CONTEXT', 'The last admitted source choice is ambiguous.');
    if (!previous) sourceRefs.push(ref);
    sourceChoices.push({inputId: row.inputId, admissionSequence: row.admissionSequence, ref});
  }
  const evidence = receipt.segments.filter(segment => segment.category === 'REFERENCE');
  const references: NativeCompactionReferenceV1[] = [];
  const add = (ref: NativeCompactionReferenceV1) => {
    nativeCompactionReferenceSchema.parse(ref);
    if (references.some(old => old.kind === ref.kind && old.id === ref.id))
      fail('STALE_REQUEST_CONTEXT', 'A protected reference identity is ambiguous.');
    references.push(ref);
    if (references.length > 64) fail('COMPACTION_PROTECTION_LIMIT', 'The protected reference set exceeds its bound.');
  };
  for (const note of notes) add({kind: 'DECISION', id: 'taskMemory:' + note.id, revision: note.revision,
    digest: digest(note), content: note.key + ': ' + note.content});
  for (const request of requests) add({kind: 'PENDING_APPROVAL', id: 'request:' + request.id, revision: request.revision, digest: digest(request)});
  for (const operation of operations) add({kind: operation.status === 'prepared' && !operation.approved ? 'PENDING_APPROVAL' : 'ACTIVE_WORK',
    id: 'operation:' + operation.id, revision: operation.revision, digest: digest(operation)});
  for (const item of work) add({kind: 'ACTIVE_WORK', id: 'agentWork:' + item.workId, revision: item.revision, digest: digest(item)});
  for (const ref of sourceRefs) add({kind: 'SOURCE_EVIDENCE', id: 'capture:' + ref.captureId, revision: ref.source.sourceRevision, digest: digest(ref)});
  for (const source of evidence) add({kind: 'SOURCE_EVIDENCE', id: 'context:' + source.sourceId + '@' + source.sourceRevision,
    revision: source.sourceRevision, digest: digest(source)});
  references.sort((a, b) => (a.kind + ':' + a.id) < (b.kind + ':' + b.id) ? -1 : (a.kind + ':' + a.id) > (b.kind + ':' + b.id) ? 1 : 0);
  return {references, sourceRefs, revisionDigest: digest({notes, requests, operations, work, sourceChoices, evidence})};
}

export interface NativeToolResultProjection {
  index: number;
  toolCallId: string;
  recordRef: string;
  originalBytes: number;
  contentDigest: string;
  /** A projection never fabricates full-result custody. This remains null until a host-admitted handle is supplied as evidence. */
  contextHandle: string | null;
}

export interface PreparedNativeCompaction {
  sourceSha256: string;
  retainedIndices: number[];
  projectedToolResultIndices: number[];
  projectedToolResults: NativeToolResultProjection[];
  references: NativeCompactionReferenceV1[];
  retainedBytes: number;
  retainedRefs: string[];
  toolPairs: {call: string; result: string}[];
  sourceInterval: null;
}

const projectionText = (projection: Omit<NativeToolResultProjection, 'index'>) => JSON.stringify({
  status: 'NATIVE_TOOL_RESULT_PROJECTION',
  role: 'tool',
  tool_call_id: projection.toolCallId,
  recordRef: projection.recordRef,
  originalBytes: projection.originalBytes,
  contentDigest: projection.contentDigest,
  contextHandle: projection.contextHandle,
  summary: 'Completed tool output is retained in the verified native archive. No current host-approved full-result handle is admitted by this projection.',
});
const projectedMessage = (projection: Omit<NativeToolResultProjection, 'index'>) =>
  ({role: 'tool', tool_call_id: projection.toolCallId, content: projectionText(projection)});
const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Project exact native records. Native array positions are never host event sequences. */
export function prepareNativeCompaction(snapshot: {sha256: string; messages: unknown[]}, inputReferences: readonly NativeCompactionReferenceV1[]): PreparedNativeCompaction {
  if (!snapshot || !/^[a-f0-9]{64}$/.test(snapshot.sha256) || !Array.isArray(snapshot.messages) || snapshot.messages.length > 4096)
    fail('COMPACTION_PROTECTION_LIMIT', 'The native source cut is unavailable or exceeds its record bound.');
  let encoded: string;
  try { encoded = JSON.stringify(snapshot.messages); } catch { return fail('COMPACTION_PROTECTION_LIMIT', 'Native history is not bounded JSON.'); }
  if (Buffer.byteLength(encoded) > MAX_SOURCE_BYTES) fail('COMPACTION_PROTECTION_LIMIT', 'The native source exceeds its byte bound.');
  const messages = JSON.parse(encoded) as Record<string, unknown>[];
  const references = structuredClone(inputReferences) as NativeCompactionReferenceV1[];
  if (references.length > 64) fail('COMPACTION_PROTECTION_LIMIT', 'Too many protected references.');
  references.forEach(ref => nativeCompactionReferenceSchema.parse(ref));
  const selected = new Set<number>(), pending = new Set<string>(), calls = new Set<string>();
  const toolPairs: {call: string; result: string}[] = [];
  const completedToolResults: {index: number; toolCallId: string}[] = [];
  let lastUser = -1;
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (!message || typeof message !== 'object' || Array.isArray(message) || !['user', 'system', 'developer', 'assistant', 'tool'].includes(String(message.role)))
      fail('COMPACTION_TOOL_PAIRS', 'Native history has an unsupported record.');
    const role = message.role;
    if (role !== 'tool' && pending.size) fail('COMPACTION_TOOL_PAIRS', 'Native tool calls and results are incomplete.');
    if (role === 'user' || role === 'system' || role === 'developer') selected.add(index);
    if (role === 'user') lastUser = index;
    if (message.tool_calls !== undefined && message.tool_calls !== null) {
      if (role !== 'assistant' || !Array.isArray(message.tool_calls)) fail('COMPACTION_TOOL_PAIRS', 'Native tool calls are malformed.');
      if (message.tool_calls.length) selected.add(index);
      for (const item of message.tool_calls) {
        const id = item && typeof item === 'object' ? (item as Record<string, unknown>).id : undefined;
        if (!boundedText(id, 256) || calls.has(id)) fail('COMPACTION_TOOL_PAIRS', 'Native tool call identity is missing or duplicated.');
        calls.add(id); pending.add(id);
      }
    }
    if (role === 'tool') {
      const id = message.tool_call_id;
      if (!boundedText(id, 256) || !pending.delete(id)) fail('COMPACTION_TOOL_PAIRS', 'A native tool result has no matching call.');
      completedToolResults.push({index, toolCallId: id});
      toolPairs.push({call: id, result: 'native-record:' + snapshot.sha256 + ':' + index});
    }
  }
  if (pending.size) fail('COMPACTION_TOOL_PAIRS', 'A native tool result is missing.');
  // Completed string results become bounded evidence projections. Active-tail and structured results remain verbatim
  // because JSON number serialization is not losslessly portable across the host and native parser representations.
  const activeTailStart = lastUser >= 0 ? lastUser : messages.length;
  if (lastUser >= 0) for (let index = lastUser; index < messages.length; index++) selected.add(index);
  const publicRecord = (message: Record<string, unknown>) => Object.fromEntries(Object.entries(message).filter(([key]) => !key.startsWith('_')));
  const projectedToolResults: NativeToolResultProjection[] = [];
  for (const result of completedToolResults) {
    const message = messages[result.index];
    if (result.index >= activeTailStart || typeof message.content !== 'string') {
      selected.add(result.index);
      continue;
    }
    projectedToolResults.push({index: result.index, toolCallId: result.toolCallId,
      recordRef: 'native-record:' + snapshot.sha256 + ':' + result.index,
      originalBytes: Buffer.byteLength(message.content), contentDigest: createHash('sha256').update(message.content, 'utf8').digest('hex'), contextHandle: null});
  }
  const retainedIndices = [...selected].sort((a, b) => a - b);
  const projectedToolResultIndices = projectedToolResults.map(result => result.index);
  const retainedIndexSet = new Set(retainedIndices);
  if (projectedToolResultIndices.some(index => retainedIndexSet.has(index))) fail('COMPACTION_TOOL_PAIRS', 'A native tool result cannot be both retained and projected.');
  const projectionRecordBytes = new Map(projectedToolResults.map(projection => [projection.index, jsonBytes(projectedMessage(projection))]));
  const retainedBytes = retainedIndices.reduce((bytes, index) => bytes + jsonBytes(publicRecord(messages[index])), 0)
    + projectedToolResults.reduce((bytes, projection) => bytes + projectionRecordBytes.get(projection.index)!, 0)
    + Buffer.byteLength(REFERENCE_HEADER + JSON.stringify(references));
  const projectionSavings = projectedToolResults.reduce((savings, projection) => savings + jsonBytes(publicRecord(messages[projection.index])) - projectionRecordBytes.get(projection.index)!, 0);
  if (retainedBytes > MAX_RETAINED_BYTES) fail('COMPACTION_PROTECTION_LIMIT', 'Protected native records exceed 64 KiB.');
  if (retainedIndices.length + projectedToolResultIndices.length === messages.length && projectionSavings <= 0)
    fail('COMPACTION_NO_REDUCTION', 'Every native record is protected; compaction cannot reduce this source.');
  const evidenceIndices = [...retainedIndices, ...projectedToolResultIndices].sort((a, b) => a - b);
  return {sourceSha256: snapshot.sha256, retainedIndices, projectedToolResultIndices, projectedToolResults, references, retainedBytes,
    retainedRefs: [...evidenceIndices.map(index => 'native-record:' + snapshot.sha256 + ':' + index), ...references.map(ref => ref.kind + ':' + ref.id)],
    toolPairs, sourceInterval: null};
}

export function nativeCompactionEnvelope(prepared: PreparedNativeCompaction, candidateId: string, owner: NativeCompactionOwnerV1): NativeCompactionEnvelopeV1 {
  const plan = {version: 1 as const, candidateId, owner: structuredClone(owner), sourceSha256: prepared.sourceSha256,
    retainedIndices: [...prepared.retainedIndices], projectedToolResultIndices: [...prepared.projectedToolResultIndices],
    references: structuredClone(prepared.references), maxRetainedBytes: MAX_RETAINED_BYTES as 65536};
  const envelope = {plan, planDigest: createHash('sha256').update(JSON.stringify(plan)).digest('hex')};
  nativeCompactionEnvelopeSchema.parse(envelope);
  return envelope;
}

/** A callback or end event alone cannot prove native preservation and application. */
export function requireNativeCompactionReceipt(value: unknown, envelope: NativeCompactionEnvelopeV1, toolPairs: number): NativeCompactionReceiptV1 {
  const parsed = nativeCompactionReceiptSchema.safeParse(value);
  if (!parsed.success) fail('HERMES_COMPACTION_UNCONFIRMED', 'The native protection receipt is unavailable.');
  const receipt = parsed.data;
  if (receipt.status !== 'APPLIED' || receipt.candidateId !== envelope.plan.candidateId || receipt.planDigest !== envelope.planDigest ||
      receipt.sourceSha256 !== envelope.plan.sourceSha256 || receipt.archiveRef !== 'native-archive:' + envelope.plan.sourceSha256 ||
      receipt.archiveSha256 !== envelope.plan.sourceSha256 || receipt.summarySha256 === null || receipt.reason !== null ||
      receipt.afterBytes === null || receipt.afterBytes >= receipt.beforeBytes || receipt.afterBytes < receipt.retainedBytes || receipt.beforeBytes > MAX_SOURCE_BYTES || receipt.retainedBytes <= 0 || receipt.retainedBytes > envelope.plan.maxRetainedBytes ||
      receipt.protectedRecords !== envelope.plan.retainedIndices.length || receipt.referenceCount !== envelope.plan.references.length || receipt.toolPairs !== toolPairs)
    fail('HERMES_COMPACTION_UNCONFIRMED', 'The native result does not prove this protected source was archived and reduced.');
  return receipt;
}

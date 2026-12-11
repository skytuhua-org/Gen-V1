import { HarnessError, type ArtifactRecord, type DataRecord, type InputRequest, type Message, type Operation, type ResourceGrant, type TaskMemory, type Thread, type ToolEffectRecord } from '../contracts/index.ts';
import { PlanRecordSchema, planDataId } from '../contracts/planning.ts';
import { sourceRefsV1Schema } from '../contracts/source-selection.ts';
import { z } from 'zod';
import type { Store } from '../storage/store.ts';
import type { ThreadExportModel, TimelineEntry } from './thread-markdown.ts';

const TIMELINE_KINDS = ['message', 'dataVersion', 'operation', 'request', 'artifact', 'resource', 'toolEffect'] as const;

const id = z.string().min(1).max(500);
const stamp = z.string().min(1).max(100);
const taskStatus = z.enum(['ready', 'working', 'awaiting_input', 'stopped', 'interrupted', 'completed', 'failed']);
const exportThreadSchema = z.looseObject({
  id, title: z.string().max(1000), projectName: z.string().max(500).nullable(), createdAt: stamp, updatedAt: stamp,
  status: taskStatus, epoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), runId: z.string().max(500).nullable(),
  modelId: z.string().max(500).nullable(), sessionPath: z.string().max(4096).nullable(), mode: z.enum(['plan', 'build']).optional(),
  thinkingLevel: z.string().max(200).nullable().optional(),
});
const exportMessageSchema = z.looseObject({
  id, threadId: id.optional(), role: z.enum(['user', 'assistant', 'activity']), content: z.string(), createdAt: stamp,
  runId: z.string().max(500).nullable(), sourceRefs: sourceRefsV1Schema.optional(),
});
const exportDataVersionSchema = z.looseObject({
  id, threadId: id.optional(), revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), value: z.unknown(), provenance: z.string(), createdAt: stamp,
});
const exportOperationSchema = z.looseObject({
  id, threadId: id.optional(), revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), kind: z.string().min(1).max(200),
  description: z.string().max(10000), args: z.record(z.string(), z.unknown()), status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']),
  approved: z.boolean(), result: z.unknown().optional(), error: z.string().optional(), createdAt: stamp,
});
const exportRequestSchema = z.looseObject({
  id, threadId: id.optional(), title: z.string().min(1).max(1000), prompt: z.string().max(10000),
  status: z.enum(['pending', 'accepted', 'withdrawn', 'superseded']), response: z.unknown().optional(),
});
const exportArtifactSchema = z.looseObject({
  id, threadId: id.optional(), title: z.string().max(1000), purpose: z.string(), kind: z.enum(['structured', 'widget']),
});
const exportResourceSchema = z.looseObject({
  id, threadId: id.optional(), kind: z.enum(['project', 'file', 'database', 'export', 'attachment']), label: z.string(), path: z.string().min(1).max(32768),
});
const effectState = z.enum(['PREPARED', 'DISPATCHED', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'DENIED', 'UNKNOWN_EXTERNAL_OUTCOME']);
const exportToolEffectSchema = z.looseObject({
  threadId: id.optional(), toolId: z.string().min(1).max(500), state: effectState, publicRedactedSummary: z.string(),
  transitions: z.array(z.looseObject({from: effectState.nullable(), to: effectState, at: stamp})).max(200),
  outcome: z.looseObject({value: z.unknown().optional(), error: z.string().optional()}).optional(),
});
const exportMemorySchema = z.looseObject({
  id, threadId: id.optional(), key: z.string().max(500), content: z.string(), revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  author: z.enum(['user', 'agent']), updatedAt: stamp,
});
const exportChildThreadSchema = z.looseObject({id, title: z.string().max(1000), status: taskStatus});

function invalidExportEvidence(): never {
  throw new Error('Durable thread export evidence is invalid.');
}
function checkedExportEvidence<Schema extends z.ZodTypeAny>(schema: Schema, value: unknown, threadId: string): z.infer<Schema> {
  const parsed = schema.safeParse(value);
  if (!parsed.success || (parsed.data && typeof parsed.data === 'object' && 'threadId' in parsed.data && parsed.data.threadId !== threadId)) invalidExportEvidence();
  return parsed.data;
}
function assertExportCustody(store: Store, kind: string, entityId: string, threadId: string): void {
  const row = store.db.prepare('SELECT thread_id AS threadId FROM entities WHERE kind=? AND id=?').get(kind, entityId) as { threadId: string | null } | undefined;
  if (row?.threadId !== threadId) invalidExportEvidence();
}

/** One consistent read of the stored thread (SQLite reads are synchronous). */
export function buildThreadExport(store: Store, threadId: string, options: { version: string; now: string }): ThreadExportModel {
  const storedThread = store.get<Thread>('thread', threadId);
  if (!storedThread || store.get('archivedThread', threadId)) throw new HarnessError('NOT_FOUND', 'Thread unavailable');
  const thread = checkedExportEvidence(exportThreadSchema, storedThread, threadId) as unknown as Thread;
  if (thread.id !== threadId) invalidExportEvidence();
  assertExportCustody(store, 'thread', threadId, threadId);
  const planId = planDataId(threadId);
  const childIds = new Set<string>();
  const timeline: TimelineEntry[] = [];
  for (const row of store.timelineFor(threadId, TIMELINE_KINDS)) {
    switch (row.kind) {
      case 'message': timeline.push({ kind: 'message', message: checkedExportEvidence(exportMessageSchema, row.value, threadId) as unknown as Message }); break;
      case 'dataVersion': {
        const record = checkedExportEvidence(exportDataVersionSchema, row.value, threadId) as unknown as DataRecord;
        if (record.id !== planId) break;
        const parsed = PlanRecordSchema.safeParse(record.value);
        const plan = parsed.success ? parsed.data : null;
        if (plan) for (const job of plan.agents) if (job.childThreadId) childIds.add(job.childThreadId);
        timeline.push({ kind: 'plan', revision: record.revision, plan });
        break;
      }
      case 'operation': timeline.push({ kind: 'operation', operation: checkedExportEvidence(exportOperationSchema, row.value, threadId) as unknown as Operation }); break;
      case 'request': timeline.push({ kind: 'request', request: checkedExportEvidence(exportRequestSchema, row.value, threadId) as unknown as InputRequest }); break;
      case 'artifact': timeline.push({ kind: 'artifact', artifact: checkedExportEvidence(exportArtifactSchema, row.value, threadId) as unknown as ArtifactRecord }); break;
      case 'resource': timeline.push({ kind: 'resource', resource: checkedExportEvidence(exportResourceSchema, row.value, threadId) as unknown as ResourceGrant }); break;
      case 'toolEffect': timeline.push({ kind: 'toolEffect', effect: checkedExportEvidence(exportToolEffectSchema, row.value, threadId) as unknown as ToolEffectRecord }); break;
    }
  }
  const childThreads: ThreadExportModel['childThreads'] = {};
  for (const childId of childIds) {
    const storedChild = store.get<Thread>('thread', childId);
    if (!storedChild) continue;
    const child = checkedExportEvidence(exportChildThreadSchema, storedChild, threadId) as unknown as Thread;
    if (child.id !== childId) invalidExportEvidence();
    assertExportCustody(store, 'thread', childId, childId);
    childThreads[childId] = { title: child.title, status: child.status };
  }
  return {
    thread, version: options.version, exportedAt: options.now,
    runInProgress: thread.runId !== null,
    timeline,
    memory: store.all<TaskMemory>('taskMemory', threadId).map(item => checkedExportEvidence(exportMemorySchema, item, threadId) as unknown as TaskMemory),
    childThreads,
  };
}

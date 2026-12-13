import { z } from 'zod';
import { HarnessError, type DataRecord, type ResourceGrant, type Thread } from '../../packages/contracts/index.ts';
import { AgentInputV1Schema, type AgentInputV1 } from '../../packages/contracts/agent-work.ts';
import type { Store } from '../../packages/storage/store.ts';
import { durableStateRowsByIds } from '../../packages/storage/durable-rows.ts';

/** Server routes use durable rows as authorization and capability evidence.
 * Validate the fields a route interprets plus exact row identity/custody before
 * making that decision. These projections are intentionally narrow: canonical
 * rows may carry additional metadata owned by other modules. */
function invalidServerState(): never {
  throw new HarnessError('SERVER_STORE_INVALID', 'Durable server read state is invalid.');
}
function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidServerState();
  return parsed.data;
}
function row(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  const stored = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as { threadId: string | null; body: string } | undefined;
  if (!stored) return null;
  try { return { threadId: stored.threadId, value: JSON.parse(stored.body) }; }
  catch { invalidServerState(); }
}

export function archivedThreadPresent(store: Store, threadId: string): boolean {
  const stored = row(store, 'archivedThread', threadId);
  return Boolean(stored?.value);
}

const threadAuthoritySchema = z.looseObject({ id: z.string().min(1) });
export function readThreadAuthority(store: Store, threadId: string): { id: string } | null {
  const stored = row(store, 'thread', threadId);
  if (!stored) return null;
  const thread = checked(threadAuthoritySchema, stored.value);
  if (thread.id !== threadId || stored.threadId !== threadId) invalidServerState();
  return thread;
}

const messageSearchSchema = z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), content: z.string() });
const parseMessageSearchRow = (stored: { id: string; custody: string | null; body: string }, threadId: string) => {
  let value: unknown;
  try { value = JSON.parse(stored.body); } catch { invalidServerState(); }
  const message = checked(messageSearchSchema, value);
  if (message.id !== stored.id || message.threadId !== threadId || stored.custody !== threadId) invalidServerState();
  return message;
};
// Deep-history substring scan with event-loop yields. The rows are
// materialized in one consistent atomic read first; the per-row parse,
// validation and exact `toLocaleLowerCase` substring match then run in
// bounded batches, yielding between batches so a large-history scan cannot
// starve concurrent routes. Matching semantics are byte-identical to the
// synchronous scan — same rows in the same rowid order, first hit wins.
export interface SearchWorkloadBudget {
  remainingRows: number;
  remainingBytes: number;
}
export async function messageContentIncludes(store: Store, threadId: string, lowerQuery: string, budget?: SearchWorkloadBudget): Promise<boolean> {
  // Cursor-paginated scan: materializing every row up front is itself an
  // atomic block that starves concurrent routes, so rows are read in small
  // rowid-ordered chunks with an event-loop yield between chunks. Every row
  // is still parsed and zod-validated even after a match: a corrupt row later
  // in the history must surface through invalidServerState(), exactly as the
  // validating readMessageSearchRows() scan did. Only scheduling changed,
  // never validation coverage.
  const chunkQuery = store.db.prepare('SELECT rowid, id, thread_id AS custody, body FROM entities WHERE kind=? AND thread_id=? AND rowid>? ORDER BY rowid LIMIT 150');
  let matched = false;
  let afterRowid = 0;
  for (;;) {
    const rows = chunkQuery.all('message', threadId, afterRowid) as ({ rowid: number } & { id: string; custody: string | null; body: string })[];
    if (!rows.length) return matched;
    for (const stored of rows) {
      if (budget) {
        budget.remainingRows -= 1;
        budget.remainingBytes -= Buffer.byteLength(stored.body);
        if (budget.remainingRows < 0 || budget.remainingBytes < 0) {
          throw new HarnessError('RESOURCE_LIMIT', 'Thread search exceeded its workload budget.');
        }
      }
      if (parseMessageSearchRow(stored, threadId).content.toLocaleLowerCase().includes(lowerQuery)) matched = true;
      afterRowid = stored.rowid;
    }
    if (rows.length < 150) return matched;
    await new Promise<void>(resolve => setImmediate(resolve));
  }
}

const resourceGrantSchema = z.strictObject({
  id: z.string().min(1), threadId: z.string().min(1), kind: z.enum(['project', 'file', 'database', 'export', 'attachment']),
  path: z.string(), label: z.string(), writable: z.boolean(), createdAt: z.string(),
  identity: z.strictObject({ dev: z.string(), ino: z.string() }).optional(),
  provenance: z.strictObject({
    kind: z.literal('generated-image'), model: z.string(), promptSha256: z.string(), generationId: z.string(),
    index: z.number().int().min(0), size: z.string(), quality: z.string(), background: z.string(), referenceIds: z.array(z.string()),
  }).optional(),
});
export function readResourceGrantAuthority(store: Store, resourceId: string): ResourceGrant | null {
  const stored = row(store, 'resource', resourceId);
  if (!stored) return null;
  const resource = checked(resourceGrantSchema, stored.value) as ResourceGrant;
  if (resource.id !== resourceId || resource.threadId !== stored.threadId) invalidServerState();
  return resource;
}

const elementSpecSchema = z.strictObject({
  type: z.string().min(1).max(200),
  props: z.record(z.string(), z.unknown()),
  children: z.array(z.string().min(1).max(200)).optional(),
});
const surfaceSpecSchema = z.strictObject({
  root: z.string().min(1).max(200),
  elements: z.record(z.string(), elementSpecSchema),
});
const widgetDefinitionSchema = z.strictObject({
  hash: z.string().min(1).max(256),
  html: z.string(),
  inputSchema: z.record(z.string(), z.unknown()),
  eventSchema: z.record(z.string(), z.unknown()),
  stateSchema: z.record(z.string(), z.unknown()),
  stateSchemaVersion: z.number().int().nonnegative(),
});
const artifactAuthoritySchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), revision: z.number().int().positive(),
  lifecycle: z.enum(['active', 'archived']).optional(),
  widget: widgetDefinitionSchema.nullable().optional(),
  spec: surfaceSpecSchema.nullable().optional(),
});
export type ServerArtifactAuthority = z.infer<typeof artifactAuthoritySchema>;
export function readArtifactAuthority(store: Store, artifactId: string): ServerArtifactAuthority | null {
  const stored = row(store, 'artifact', artifactId);
  if (!stored) return null;
  const artifact = checked(artifactAuthoritySchema, stored.value);
  if (artifact.id !== artifactId || artifact.threadId !== stored.threadId) invalidServerState();
  return artifact;
}

const serverThreadSchema = z.looseObject({
  id: z.string().min(1), title: z.string().optional(), kind: z.enum(['main', 'side', 'delegate']).optional(),
  projectId: z.string().nullable().optional(), projectName: z.string().nullable().optional(), workspaceId: z.string().nullable().optional(),
});
export function readServerThread(store: Store, threadId: string): Thread | null {
  const stored = row(store, 'thread', threadId);
  if (!stored) return null;
  const thread = checked(serverThreadSchema, stored.value) as unknown as Thread;
  if (thread.id !== threadId || stored.threadId !== threadId) invalidServerState();
  return thread;
}
export function readServerThreadsByIds(store: Store, threadIds: readonly string[]): Map<string, Thread> {
  const result = new Map<string, Thread>();
  for (const [threadId, stored] of durableStateRowsByIds(store, 'thread', threadIds, invalidServerState)) {
    const thread = checked(serverThreadSchema, stored.value) as unknown as Thread;
    if (thread.id !== threadId || stored.threadId !== threadId) invalidServerState();
    result.set(threadId, thread);
  }
  return result;
}

const dataRecordSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), revision: z.number().int().positive(),
  value: z.unknown().optional(), provenance: z.string().min(1), createdAt: z.string(),
});
export function readServerDataRecord(store: Store, dataId: string): DataRecord | null {
  const stored = row(store, 'data', dataId);
  if (!stored) return null;
  const record = checked(dataRecordSchema, stored.value) as unknown as DataRecord;
  if (record.id !== dataId || record.threadId !== stored.threadId) invalidServerState();
  return record;
}
export function readServerDataRecordsByIds(store: Store, dataIds: readonly string[]): Map<string, DataRecord> {
  const result = new Map<string, DataRecord>();
  for (const [dataId, stored] of durableStateRowsByIds(store, 'data', dataIds, invalidServerState)) {
    const record = checked(dataRecordSchema, stored.value) as unknown as DataRecord;
    if (record.id !== dataId || record.threadId !== stored.threadId) invalidServerState();
    result.set(dataId, record);
  }
  return result;
}

const workspaceBindingSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), projectId: z.string().min(1), path: z.string(), branch: z.string().optional(),
});
export function readServerWorkspaceBinding(store: Store, bindingId: string): {id: string; threadId: string; projectId: string; path: string; branch?: string} | null {
  const stored = row(store, 'workspaceBinding', bindingId);
  if (!stored) return null;
  const binding = checked(workspaceBindingSchema, stored.value);
  if (binding.id !== bindingId || binding.threadId !== stored.threadId) invalidServerState();
  return binding;
}
export function readServerWorkspaceBindingsByIds(store: Store, bindingIds: readonly string[]): Map<string, {id: string; threadId: string; projectId: string; path: string; branch?: string}> {
  const result = new Map<string, {id: string; threadId: string; projectId: string; path: string; branch?: string}>();
  for (const [bindingId, stored] of durableStateRowsByIds(store, 'workspaceBinding', bindingIds, invalidServerState)) {
    const binding = checked(workspaceBindingSchema, stored.value);
    if (binding.id !== bindingId || binding.threadId !== stored.threadId) invalidServerState();
    result.set(bindingId, binding);
  }
  return result;
}

const workspaceProjectSchema = z.looseObject({ id: z.string().min(1), name: z.string().optional() });
export function readServerWorkspaceProject(store: Store, projectId: string): {id: string; name?: string} | null {
  const stored = row(store, 'workspaceProject', projectId);
  if (!stored) return null;
  const project = checked(workspaceProjectSchema, stored.value);
  if (project.id !== projectId || stored.threadId !== null) invalidServerState();
  return project;
}
export function readServerWorkspaceProjectsByIds(store: Store, projectIds: readonly string[]): Map<string, {id: string; name?: string}> {
  const result = new Map<string, {id: string; name?: string}>();
  for (const [projectId, stored] of durableStateRowsByIds(store, 'workspaceProject', projectIds, invalidServerState)) {
    const project = checked(workspaceProjectSchema, stored.value);
    if (project.id !== projectId || stored.threadId !== null) invalidServerState();
    result.set(projectId, project);
  }
  return result;
}

export function readServerAgentInputs(store: Store, taskId?: string): AgentInputV1[] {
  const rows = (taskId === undefined
    ? store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY rowid').all('agentInputV1')
    : store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all('agentInputV1', taskId)
  ) as {id: string; threadId: string | null; body: string}[];
  return rows.map(stored => {
    let value: unknown;
    try { value = JSON.parse(stored.body); } catch { invalidServerState(); }
    const input = checked(AgentInputV1Schema, value);
    if (input.inputId !== stored.id || input.textRef.id !== stored.id || input.taskId !== stored.threadId || (taskId !== undefined && input.taskId !== taskId)) invalidServerState();
    return input;
  });
}

export function readServerResourceRows(store: Store, threadId: string): ResourceGrant[] {
  return (store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all('resource', threadId) as {id: string; threadId: string | null; body: string}[]).map(stored => {
    let value: unknown;
    try { value = JSON.parse(stored.body); } catch { invalidServerState(); }
    const grant = checked(resourceGrantSchema, value) as ResourceGrant;
    if (grant.id !== stored.id || grant.threadId !== threadId || stored.threadId !== threadId) invalidServerState();
    return grant;
  });
}

const artifactVersionAuthoritySchema = z.looseObject({
  id: z.string().min(1),
  threadId: z.string().min(1),
  widget: widgetDefinitionSchema.nullable().optional(),
});
export type ServerArtifactVersionAuthority = z.infer<typeof artifactVersionAuthoritySchema>;
export function readArtifactVersionAuthority(store: Store, artifactId: string, revision: number): ServerArtifactVersionAuthority | null {
  const key = `${artifactId}@${revision}`;
  const stored = row(store, 'artifactVersion', key);
  if (!stored) return null;
  const artifact = checked(artifactVersionAuthoritySchema, stored.value);
  if (artifact.id !== artifactId || artifact.threadId !== stored.threadId) invalidServerState();
  return artifact;
}

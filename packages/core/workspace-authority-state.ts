import { z } from 'zod';
import { HarnessError, type ArtifactRecord, type Thread } from '../contracts/index.ts';
import type { Store } from '../storage/store.ts';

/** Durable workspace/personal-authority rows are evidence for policy, layout
 * and ownership decisions. Validate interpreted fields and exact custody. */
function invalidWorkspaceAuthorityState(): never {
  throw new HarnessError('WORKSPACE_AUTHORITY_STORE_INVALID', 'Durable workspace authority state is invalid.');
}
function workspaceJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidWorkspaceAuthorityState(); }
}
function row(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  const found = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as { threadId: string | null; body: string } | undefined;
  return found === undefined ? null : { threadId: found.threadId, value: workspaceJson(found.body) };
}
export function storedWorkspaceRows(store: Store, kind: string): { id: string; threadId: string | null; value: unknown }[] {
  return (store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? ORDER BY id').all(kind) as { id: string; threadId: string | null; body: string }[])
    .map(found => ({ id: found.id, threadId: found.threadId, value: workspaceJson(found.body) }));
}
export function checkedWorkspaceState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidWorkspaceAuthorityState();
  return parsed.data;
}
export function storedWorkspaceValue(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  return row(store, kind, id);
}
export function invalidWorkspaceState(): never {
  return invalidWorkspaceAuthorityState();
}

const workspaceThreadSchema = z.looseObject({
  id: z.string().min(1), projectId: z.string().nullable().optional(), workspaceId: z.string().nullable().optional(),
  accountId: z.string().nullable().optional(), epoch: z.number().int().nonnegative().optional(), runId: z.string().nullable().optional(),
});
export function storedWorkspaceThread(store: Store, threadId: string): Thread | null {
  const found = row(store, 'thread', threadId);
  if (!found) return null;
  const thread = checkedWorkspaceState(workspaceThreadSchema, found.value) as unknown as Thread;
  if (thread.id !== threadId || found.threadId !== threadId) invalidWorkspaceAuthorityState();
  return thread;
}

const workspaceArtifactSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1),
});
export function storedWorkspaceArtifact(store: Store, artifactId: string): ArtifactRecord | null {
  const found = row(store, 'artifact', artifactId);
  if (!found) return null;
  const artifact = checkedWorkspaceState(workspaceArtifactSchema, found.value) as unknown as ArtifactRecord;
  if (artifact.id !== artifactId || artifact.threadId !== found.threadId) invalidWorkspaceAuthorityState();
  return artifact;
}

import { z } from 'zod';
import { HarnessError, type ArtifactRecord, type ResourceGrant } from '../../packages/contracts/index.ts';
import type { Store } from '../../packages/storage/store.ts';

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
export function readMessageSearchRows(store: Store, threadId: string): { id: string; threadId: string; content: string }[] {
  return (store.db.prepare('SELECT id, thread_id AS custody, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all('message', threadId) as { id: string; custody: string | null; body: string }[]).map(stored => {
    let value: unknown;
    try { value = JSON.parse(stored.body); } catch { invalidServerState(); }
    const message = checked(messageSearchSchema, value);
    if (message.id !== stored.id || message.threadId !== threadId || stored.custody !== threadId) invalidServerState();
    return message;
  });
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

const artifactAuthoritySchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), revision: z.number().int().positive(),
  lifecycle: z.enum(['active', 'archived']).optional(),
  widget: z.unknown().optional(), spec: z.unknown().optional(),
});
export function readArtifactAuthority(store: Store, artifactId: string): ArtifactRecord | null {
  const stored = row(store, 'artifact', artifactId);
  if (!stored) return null;
  const artifact = checked(artifactAuthoritySchema, stored.value) as unknown as ArtifactRecord;
  if (artifact.id !== artifactId || artifact.threadId !== stored.threadId) invalidServerState();
  return artifact;
}

const artifactVersionAuthoritySchema = z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), widget: z.unknown().optional() });
export function readArtifactVersionAuthority(store: Store, artifactId: string, revision: number): ArtifactRecord | null {
  const key = `${artifactId}@${revision}`;
  const stored = row(store, 'artifactVersion', key);
  if (!stored) return null;
  const artifact = checked(artifactVersionAuthoritySchema, stored.value) as unknown as ArtifactRecord;
  if (artifact.id !== artifactId || artifact.threadId !== stored.threadId) invalidServerState();
  return artifact;
}

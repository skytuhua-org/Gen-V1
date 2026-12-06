import { z } from 'zod';
import { HarnessError, type ResourceGrant, type Thread } from '../contracts/index.ts';
import type { Store } from '../storage/store.ts';

/** Validate the durable owner/grant rows interpreted by tool authority and
 * read-model custody decisions. Unknown legacy metadata may pass through. */
function invalidAuthorityEntityState(): never {
  throw new HarnessError('TOOL_AUTHORITY_STORE_INVALID', 'Durable tool authority state is invalid.');
}
function authorityJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidAuthorityEntityState(); }
}
function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidAuthorityEntityState();
  return parsed.data;
}
function row(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  const found = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as { threadId: string | null; body: string } | undefined;
  return found === undefined ? null : { threadId: found.threadId, value: authorityJson(found.body) };
}

const authorityThreadSchema = z.looseObject({
  id: z.string().min(1), epoch: z.number().int().nonnegative().optional(), runId: z.string().nullable().optional(),
  status: z.string().optional(), modelId: z.string().nullable().optional(), sessionPath: z.string().nullable().optional(),
  accountId: z.string().nullable().optional(), projectId: z.string().nullable().optional(), workspaceId: z.string().nullable().optional(),
  kind: z.enum(['main', 'side', 'delegate']).optional(), sideParentId: z.string().nullable().optional(), thinkingLevel: z.string().nullable().optional(), mode: z.enum(['plan', 'build']).optional(),
});
export function storedAuthorityThread(store: Store, threadId: string): Thread | null {
  const found = row(store, 'thread', threadId);
  if (!found) return null;
  const thread = checked(authorityThreadSchema, found.value) as unknown as Thread;
  if (thread.id !== threadId || found.threadId !== threadId) invalidAuthorityEntityState();
  return thread;
}

const authorityResourceSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), kind: z.enum(['project', 'file', 'database', 'export', 'attachment']),
  path: z.string(), label: z.string(), writable: z.boolean(), createdAt: z.string(),
  identity: z.looseObject({ dev: z.string(), ino: z.string() }).optional(),
});
export function storedAuthorityResource(store: Store, resourceId: string): ResourceGrant | null {
  const found = row(store, 'resource', resourceId);
  if (!found) return null;
  const resource = checked(authorityResourceSchema, found.value) as unknown as ResourceGrant;
  if (resource.id !== resourceId || resource.threadId !== found.threadId) invalidAuthorityEntityState();
  return resource;
}

export function storedAuthorityValue(store: Store, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  return row(store, kind, id);
}
export function checkedAuthorityState<T>(schema: z.ZodType<T>, value: unknown): T {
  return checked(schema, value);
}
export function parseAuthorityJson(body: string): unknown {
  return authorityJson(body);
}
export function invalidToolAuthorityState(): never {
  return invalidAuthorityEntityState();
}

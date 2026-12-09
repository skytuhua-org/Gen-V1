import { z } from 'zod';
import { HarnessError, type ResourceGrant } from '../contracts/index.ts';
import { Sha256Hex } from '../contracts/hashing.ts';
import { toolOwnerSchema, type ToolOwner } from '../contracts/tool-effects.ts';
import {
  TOOL_RESULT_LIMITS, privateToolResultRefSchema, toolResultGrantSchema, toolResultStatusSchema,
  type ToolResultGrantV1,
} from '../contracts/tool-results.ts';
import { digest, type Store } from '../storage/store.ts';

export const KIND = 'privateToolResult', ACCESS_KIND = 'privateToolResultAccess';
const hash = Sha256Hex;
export const toolResultIdSchema = z.string().min(1).max(200);
const grantsSchema = z.array(toolResultGrantSchema).max(TOOL_RESULT_LIMITS.maxGrants);
export const recordSchema = z.strictObject({
  version: z.literal(1), resultRef: privateToolResultRefSchema, revision: z.literal(1), owner: toolOwnerSchema,
  ownerDigest: hash, programId: toolResultIdSchema, invocationId: toolResultIdSchema.optional(), sha256: hash,
  bytes: z.number().int().nonnegative().max(TOOL_RESULT_LIMITS.maxResultBytes),
  status: toolResultStatusSchema, contentType: z.enum(['application/json', 'text/plain']),
  grants: grantsSchema, createdAt: z.number().int().nonnegative(), base64: z.string(),
});
export type PrivateRecord = z.infer<typeof recordSchema>;
const recordMetadataSchema = recordSchema.omit({ base64: true });
export type PrivateRecordMetadata = z.infer<typeof recordMetadataSchema>;
export interface AccessRecord { version: 1; owner: ToolOwner; resultRef: string; programId: string }
const accessRecordSchema = z.strictObject({ version: z.literal(1), owner: toolOwnerSchema, resultRef: privateToolResultRefSchema, programId: toolResultIdSchema });
const resourceGrantSchema = z.strictObject({
  id: z.string().min(1), threadId: z.string().min(1), kind: z.enum(['project', 'file', 'database', 'export', 'attachment']),
  path: z.string(), label: z.string(), writable: z.boolean(), createdAt: z.string(),
  identity: z.strictObject({ dev: z.string(), ino: z.string() }).optional(),
});
/* Retained private results are authority-bearing immutable evidence. Validate
 * stored metadata, exact owner custody, grant witnesses and access rows here
 * before bytes, budgets or input authorization are interpreted. */
export const denied = () => new HarnessError('RESULT_ACCESS_DENIED', 'This private result is unavailable to the current owner.');
export const integrity = () => new HarnessError('RESULT_INTEGRITY', 'The retained private result failed its integrity check.');

export function parseStoredToolResultJson(body: string, failure: () => HarnessError = integrity): unknown {
  try { return JSON.parse(body); }
  catch { throw failure(); }
}
export function storedToolResultValue(store: Store, kind: string, key: string, failure: () => HarnessError): { threadId: string | null; value: unknown } | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, key) as { threadId: string | null; body: string } | undefined;
  return row === undefined ? null : { threadId: row.threadId, value: parseStoredToolResultJson(row.body, failure) };
}
function checkedResultRecord(value: unknown, resultRef: string, rowThreadId: string | null): PrivateRecord {
  const parsed = recordSchema.safeParse(value);
  if (!parsed.success || parsed.data.resultRef !== resultRef || parsed.data.ownerDigest !== digest(parsed.data.owner) || rowThreadId !== parsed.data.owner.threadId) throw integrity();
  return parsed.data;
}
export function storedResultRecord(store: Store, resultRef: string): PrivateRecord | null {
  const row = storedToolResultValue(store, KIND, resultRef, integrity);
  return row === null ? null : checkedResultRecord(row.value, resultRef, row.threadId);
}
export function storedResultRows(store: Store, threadId: string): PrivateRecordMetadata[] {
  // Byte accounting must validate the retained metadata without copying every
  // immutable payload out of SQLite inside the settlement write transaction.
  const paths = ['$.version', '$.resultRef', '$.revision', '$.owner', '$.ownerDigest', '$.programId', '$.invocationId', '$.sha256', '$.bytes', '$.status', '$.contentType', '$.grants', '$.createdAt'];
  let rows: { id: string; custody: string | null; metadataJson: string | null; base64Type: string | null; invocationType: string | null }[];
  try {
    // Byte accounting must stay on the (kind, thread_id) index. SQL custody
    // is the authority boundary; rows outside it carry no positive authority
    // for this owner and fail closed on direct access.
    rows = store.db.prepare(`SELECT id, thread_id AS custody, CASE WHEN json_valid(body)=1 THEN json_extract(body,${paths.map(() => '?').join(',')}) END AS metadataJson, CASE WHEN json_valid(body)=1 THEN json_type(body,'$.base64') END AS base64Type, CASE WHEN json_valid(body)=1 THEN json_type(body,'$.invocationId') END AS invocationType FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid`).all(...paths, KIND, threadId) as typeof rows;
  } catch { throw integrity(); }
  return rows.map(row => {
    if (row.metadataJson === null || row.base64Type !== 'text') throw integrity();
    const values = parseStoredToolResultJson(row.metadataJson);
    if (!Array.isArray(values) || values.length !== paths.length) throw integrity();
    const parsed = recordMetadataSchema.safeParse({
      version: values[0], resultRef: values[1], revision: values[2], owner: values[3], ownerDigest: values[4], programId: values[5],
      ...(row.invocationType === null ? {} : { invocationId: values[6] }), sha256: values[7], bytes: values[8], status: values[9], contentType: values[10], grants: values[11], createdAt: values[12],
    });
    if (!parsed.success || parsed.data.resultRef !== row.id || parsed.data.ownerDigest !== digest(parsed.data.owner) || parsed.data.owner.threadId !== threadId || row.custody !== threadId) throw integrity();
    return parsed.data;
  });
}
export function storedAccessRecord(store: Store, key: string): AccessRecord | null {
  const row = storedToolResultValue(store, ACCESS_KIND, key, denied);
  if (row === null) return null;
  const parsed = accessRecordSchema.safeParse(row.value);
  if (!parsed.success || row.threadId !== parsed.data.owner.threadId || digest({ owner: parsed.data.owner, resultRef: parsed.data.resultRef, programId: parsed.data.programId }) !== key) throw denied();
  return parsed.data;
}
export function storedToolResultGrant(store: Store, owner: ToolOwner, witness: ToolResultGrantV1): ResourceGrant {
  const row = storedToolResultValue(store, 'resource', witness.resourceId, denied);
  const parsed = resourceGrantSchema.safeParse(row?.value);
  if (!parsed.success || parsed.data.id !== witness.resourceId || row?.threadId !== parsed.data.threadId) throw denied();
  const grant: ResourceGrant = parsed.data;
  if (grant.threadId !== owner.threadId || digest(grant) !== witness.grantDigest) throw denied();
  return grant;
}
export function storedToolResultWitnesses(store: Store, owner: ToolOwner, grants: readonly ToolResultGrantV1[]): ToolResultGrantV1[] {
  const parsed = grantsSchema.safeParse(grants);
  if (!parsed.success) throw denied();
  const found = new Set<string>();
  for (const witness of parsed.data) {
    const key = witness.resourceId + '\0' + (witness.path ?? '');
    if (found.has(key)) throw denied();
    found.add(key); storedToolResultGrant(store, owner, witness);
  }
  return parsed.data;
}
export function storedOwnedResourceGrant(store: Store, owner: ToolOwner, resourceId: string): ResourceGrant {
  const row = storedToolResultValue(store, 'resource', resourceId, denied);
  const parsed = resourceGrantSchema.safeParse(row?.value);
  if (!parsed.success || parsed.data.id !== resourceId || parsed.data.threadId !== owner.threadId || row?.threadId !== owner.threadId) throw denied();
  return parsed.data;
}

import {createHash} from 'node:crypto';
import {z} from 'zod';
import {HarnessError, type ResourceGrant} from '../contracts/index.ts';
import type {ResearchContext} from '../contracts/research.ts';
import type {Store} from '../storage/store.ts';

export const researchHash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const researchDenied = (): never => {throw new HarnessError('CAPABILITY_DENIED', 'This research source is not authorized in the current workspace.');};
function ordinaryDocumentPath(path: string) {
  const parts = path.replaceAll('\\', '/').toLowerCase().split('/');
  if (parts.some(p => p === '..' || /^(?:\.env(?:\..*)?|\.git|\.ssh|\.aws|\.azure|\.kube|\.npmrc|\.netrc|auth\.json|credentials(?:\..*)?|id_(?:rsa|ed25519)(?:\..*)?)$/.test(p)) || /\.(?:pem|key|pfx|p12|kdbx)$/i.test(path) || path.includes('\0')) researchDenied();
}
function invalidResearchState(): never {
  throw new HarnessError('RESEARCH_STORE_INVALID', 'Durable research evidence state is invalid.');
}
function researchJson(body: string): unknown {
  try { return JSON.parse(body); } catch { invalidResearchState(); }
}
const researchResourceSchema = z.looseObject({
  id: z.string().min(1), threadId: z.string().min(1), kind: z.enum(['project', 'file', 'database', 'export', 'attachment']),
  path: z.string(), label: z.string(), writable: z.boolean(), createdAt: z.string(),
  identity: z.looseObject({dev: z.string(), ino: z.string()}).optional(),
});
function storedResearchResource(store: Store, resourceId: string): ResourceGrant | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get('resource', resourceId) as {threadId: string | null; body: string} | undefined;
  if (!row) return null;
  const parsed = researchResourceSchema.safeParse(researchJson(row.body));
  if (!parsed.success) invalidResearchState();
  const grant = parsed.data as unknown as ResourceGrant;
  if (grant.id !== resourceId || grant.threadId !== row.threadId) invalidResearchState();
  return grant;
}
export function currentResearchGrant(store: Store, context: ResearchContext, resourceId: string): ResourceGrant {
  const grant = storedResearchResource(store, resourceId);
  if (!grant || grant.threadId !== context.threadId || !grant.identity || !['project', 'file', 'attachment'].includes(grant.kind)) return researchDenied();
  ordinaryDocumentPath(grant.path);
  return grant;
}

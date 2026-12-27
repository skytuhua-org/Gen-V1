import {keyedModels,splitModelKey} from './model-key';
import { z } from 'zod';
import { drainBoundedBody } from './bounded-stream';
import type { CommandReceipt, HostCommand, Message, ModelInfo, Snapshot, WorkspaceEvent } from '../../../packages/contracts';
import type {AccountAuthTarget} from '../../../packages/contracts/authentication';
import {networkProxyPublicStateSchema,type NetworkProxyDelete,type NetworkProxySave} from '../../../packages/contracts/network-proxy';
import {skillDetailResponseSchema,skillProposalResponseSchema,type SkillDetail,type SkillProposal} from '../../../packages/contracts/skills.ts';
import {toolEffectContextResponseSchema,toolEffectObservationResponseSchema} from '../../../packages/contracts/tool-effects.ts';
import {modelRequestObservationV1Schema} from '../../../packages/contracts/model-request.ts';

export class ApiError extends Error {
  constructor(public code: string, message: string, public details?: unknown, public retryAfterMs?: number) { super(message); }
}

// A same-origin endpoint bug or hostile response must not grow renderer memory
// without bound; legitimate snapshot/message pages stay far below this cap.
const MAX_JSON_BYTES = 64 * 1024 * 1024;
async function readJson(response: Response): Promise<unknown> {
  const body = response.body;
  if (!body) return await response.json();
  const bytes = await drainBoundedBody(body, MAX_JSON_BYTES, () => new ApiError('RESPONSE_TOO_LARGE', `Response exceeded ${MAX_JSON_BYTES} bytes.`));
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function read<T>(response: Response): Promise<T> {
  if (response.ok) return await readJson(response) as T;
  const body = await readJson(response).catch((cause: unknown) => {
    if (cause instanceof SyntaxError) return null;
    throw cause;
  });
  const failure = body as { error?: { code?: string; message?: string; details?: unknown } } | null;
  const retryAfterHeader = response.headers.get('Retry-After');
  const retryAfterSeconds = retryAfterHeader === null ? NaN : Number(retryAfterHeader);
  const retryAfterMs = Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0 ? retryAfterSeconds * 1000 : undefined;
  throw new ApiError(failure?.error?.code ?? 'HTTP_ERROR', failure?.error?.message ?? `Request failed (${response.status})`, failure?.error?.details, retryAfterMs);
}

const invalidResponse = () => new ApiError('INVALID_RESPONSE', 'The host returned an unexpected response.');
function parseResponse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw invalidResponse();
  return parsed.data;
}
export const readSchema = <T>(schema: z.ZodType<T>) => async (response: Response): Promise<T> => parseResponse(schema, await read<unknown>(response));

const nonEmpty = z.string().min(1);
const bootstrapSchema = z.object({ csrfToken: nonEmpty, widgetOrigin: nonEmpty.optional() });
const commandReceiptSchema = z.object({
  commandId: nonEmpty, result: z.unknown(),
  // The host emits eventSeq; some older harnesses and fixtures alias it as seq.
  eventSeq: z.number().int().optional(), seq: z.number().int().optional(),
}).refine(value => 'result' in value && (value.eventSeq !== undefined || value.seq !== undefined));
const widgetMountSchema = z.object({
  url: z.string().refine(value => { try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; } }),
  token: nonEmpty, mountId: nonEmpty, revision: z.number().int().nonnegative(),
});
const credentialMetadataSchema = z.object({ present: z.boolean(), version: z.number().int().nonnegative(), expiresAt: z.number().nullable() });
const nullableFinite = z.number().finite().nullable();
const composerPredictionUsageSchema = z.object({
  inputTokens: nullableFinite.optional(), outputTokens: nullableFinite.optional(), cacheReadTokens: nullableFinite.optional(), cacheWriteTokens: nullableFinite.optional(), cost: nullableFinite.optional(),
});
const composerPredictionSchema = z.object({ suggestion: z.string().nullable(), replyId: nonEmpty, modelId: nonEmpty, usage: composerPredictionUsageSchema.optional() });
export const getJson = <T>(url: string, signal?: AbortSignal) =>
  authenticated(() => fetch(url, { credentials: 'same-origin', cache: 'no-store', ...(signal ? { signal } : {}) })).then(read<T>);

export const getSchema = <T>(schema: z.ZodType<T>, url: string, signal?: AbortSignal): Promise<T> => getJson<unknown>(url, signal).then(value => parseResponse(schema, value));

export const postJson = <T>(url: string, body: unknown = {}, signal?: AbortSignal) =>
  authenticated(() => fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'x-harness-csrf': csrfToken }, body: JSON.stringify(body), ...(signal ? { signal } : {}) })).then(read<T>);

export const mutateJson = <T>(method: 'PUT' | 'DELETE' | 'PATCH', url: string, body: unknown = {}, signal?: AbortSignal) =>
  authenticated(() => fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'x-harness-csrf': csrfToken }, body: JSON.stringify(body), ...(signal ? { signal } : {}) })).then(read<T>);

export type ComposerPredictionResult = z.infer<typeof composerPredictionSchema>;
const modelInfoSchema = z.object({ id: nonEmpty, provider: nonEmpty, name: nonEmpty, thinkingLevels: z.array(z.string()).optional(), accountId: nonEmpty.nullable().optional() });
const modelsResponseSchema = z.object({ models: z.array(modelInfoSchema), error: z.string().optional() });
const resourceTreeSchema = z.object({
  path: z.string(),
  entries: z.array(z.object({ name: z.string(), path: z.string(), kind: z.enum(['file', 'directory']), bytes: z.number() })),
  truncated: z.boolean(),
});
const messageSchema = z.looseObject({ id: nonEmpty, threadId: nonEmpty, role: z.enum(['user', 'assistant', 'activity']), content: z.string(), createdAt: z.string(), runId: z.string().nullable(), activityKind: z.string().optional() });
const threadMessagesSchema = z.object({ messages: z.array(messageSchema), truncated: z.number() });
const threadSearchSchema = z.object({ threadIds: z.array(nonEmpty) });
const shellSettingsSchema = z.object({ theme: z.enum(['light', 'dark', 'system']), preferences: z.record(z.string(), z.unknown()).optional(), flags: z.record(z.string(), z.boolean()).optional() });
const snapshotEntitySchema = z.looseObject({ id: nonEmpty });
const snapshotThreadEntitySchema = z.looseObject({ id: nonEmpty, threadId: nonEmpty });
const snapshotUsageSchema = z.looseObject({
  // Durable pre-ledger usage rows may carry only the counters they originally
  // recorded. Validate every field that is present without requiring fields
  // whose absence is already supported persisted state.
  contextTokens: nullableFinite.optional(), contextWindow: nullableFinite.optional(), inputTokens: nullableFinite.optional(), outputTokens: nullableFinite.optional(),
  cacheReadTokens: nullableFinite.optional(), cacheWriteTokens: nullableFinite.optional(), cost: nullableFinite.optional(),
  activity: z.enum(['idle', 'running', 'compacting', 'retrying', 'queued', 'starting', 'generating', 'tool', 'cleanup']).optional(),
  sessionPercent: nullableFinite.optional(), weeklyPercent: nullableFinite.optional(),
});
const snapshotSchema = z.looseObject({
  seq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), threads: z.array(snapshotEntitySchema), messages: z.array(messageSchema), artifacts: z.array(snapshotThreadEntitySchema),
  userStates: z.array(snapshotThreadEntitySchema), data: z.array(snapshotThreadEntitySchema), requests: z.array(snapshotThreadEntitySchema),
  operations: z.array(snapshotThreadEntitySchema), resources: z.array(snapshotThreadEntitySchema), usage: z.record(z.string(), snapshotUsageSchema),
  modelRequests: z.record(z.string(), z.array(modelRequestObservationV1Schema)).optional(),
  settings: z.looseObject({}), activeThreadId: z.string().nullable(),
});
const workspaceEventSchema = z.looseObject({
  seq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), id: nonEmpty, type: nonEmpty,
  threadId: nonEmpty.nullable(), payload: z.unknown(), occurredAt: z.string(),
}).refine(value => 'payload' in value);

export let csrfToken = '';
export let widgetOrigin = 'http://localhost:4318';
let bootstrapPromise: Promise<void> | undefined;
// Keep the initial desktop launch secret in this document's memory so anchor
// navigation cannot replace the value used for session bootstrap and renewal.
function readLaunchToken(): string | undefined {
  try {
    const token = new URLSearchParams(location.hash.slice(1)).get('launch');
    return token && /^[a-f0-9]{32,128}$/i.test(token) ? token : undefined;
  } catch { return undefined; }
}
const desktopLaunchToken = readLaunchToken();
export function bootstrap() {
  const headers = desktopLaunchToken ? { 'x-harness-launch': desktopLaunchToken } : undefined;
  return bootstrapPromise ??= fetch('/api/bootstrap', { credentials: 'same-origin', ...(headers ? { headers } : {}) }).then(readSchema(bootstrapSchema)).then(value => { csrfToken = value.csrfToken; if (value.widgetOrigin) widgetOrigin = value.widgetOrigin; }).catch(error => { bootstrapPromise = undefined; throw error; });
}

async function renewSession(previous: Promise<void> | undefined) {
  if (bootstrapPromise === previous) { bootstrapPromise = undefined; csrfToken = ''; }
  await bootstrap();
}

export async function authenticated(send: () => Promise<Response>) {
  await bootstrap();
  const session = bootstrapPromise;
  let response = await send();
  const errorBody = (!response.ok ? await readJson(response.clone()).catch(() => null) : null) as { error?: { code?: string } } | null;
  if (response.status === 401 || errorBody?.error?.code === 'AUTH_REQUIRED' || errorBody?.error?.code === 'CSRF_REQUIRED') {
    await renewSession(session);
    response = await send();
  }
  return response;
}

export async function command(type: string, payload: Record<string, unknown> = {}, threadId?: string, commandId: string = crypto.randomUUID(), isCurrent?: () => boolean, signal?: AbortSignal): Promise<CommandReceipt> {
  await bootstrap();
  const choice = (type === 'message.send' || type === 'run.resume') && typeof payload.modelId === 'string' ? splitModelKey(payload.modelId) : {};
  const command: HostCommand = { id: commandId, type, payload: { ...payload, ...choice }, ...(threadId ? { threadId } : {}) };
  const body = JSON.stringify(command);
  const send = () => {
    if (isCurrent && !isCurrent()) throw Error('The command owner changed. Retry from the current view.');
    return fetch('/api/commands', { method: 'POST', credentials: 'same-origin', signal, headers: { 'Content-Type': 'application/json', 'x-harness-csrf': csrfToken }, body });
  };
  const response = await authenticated(async () => { try { return await send(); } catch { return send(); } });
  return readSchema(commandReceiptSchema)(response) as Promise<CommandReceipt>;
}

/** Binds one command id to an unchanged in-flight command so a retry after an
    ambiguous transport failure resolves to the host-recorded receipt instead
    of executing a second write. A changed command always issues a fresh id —
    the host rejects a reused id under a different body. settle() releases the
    identity once the outcome is known. */
export function commandIdentity() {
  let pending: { body: string; id: string } | undefined;
  return {
    issue(command: { type: string; threadId?: string; payload: Record<string, unknown> }) {
      const body = JSON.stringify(command);
      if (pending?.body !== body) pending = { body, id: crypto.randomUUID() };
      return pending.id;
    },
    settle() { pending = undefined; },
  };
}

export const getSnapshot = () => getSchema(snapshotSchema, '/api/snapshot').then(value => value as unknown as Snapshot);
export const getShellSettings = () => getSchema(shellSettingsSchema, '/api/shell-settings') as Promise<Pick<Snapshot['settings'],'theme'|'preferences'> & { flags?: Record<string, boolean> }>;
export function getComposerPrediction(input: { threadId: string; replyId: string; modelId: string }, signal: AbortSignal): Promise<ComposerPredictionResult> {
  return authenticated(() => fetch('/api/composer-prediction', { method: 'POST', credentials: 'same-origin', signal, headers: { 'Content-Type': 'application/json', 'x-harness-csrf': csrfToken }, body: JSON.stringify({ ...input, modelId: splitModelKey(input.modelId).modelId }) })).then(readSchema(composerPredictionSchema));
}
const composerEnhanceUsageSchema = z.object({
  inputTokens: nullableFinite.optional(), outputTokens: nullableFinite.optional(), cacheReadTokens: nullableFinite.optional(), cacheWriteTokens: nullableFinite.optional(), cost: nullableFinite.optional(),
});
const composerEnhanceSchema = z.object({ draft: z.string(), usedProjectContext: z.boolean(), usage: composerEnhanceUsageSchema.optional() });
export type ComposerEnhanceResult = z.infer<typeof composerEnhanceSchema>;
export interface ComposerEnhanceInput { draft: string; target: { kind: 'thread'; threadId: string; modelId?: string } | { kind: 'new'; modelId: string } }
export function postComposerEnhance(input: ComposerEnhanceInput, signal: AbortSignal): Promise<ComposerEnhanceResult> {
  return authenticated(() => fetch('/api/composer-enhance', { method: 'POST', credentials: 'same-origin', signal, headers: { 'Content-Type': 'application/json', 'x-harness-csrf': csrfToken }, body: JSON.stringify({ ...input, target: { ...input.target, ...(input.target.modelId ? { modelId: splitModelKey(input.target.modelId).modelId } : {}) } }) })).then(readSchema(composerEnhanceSchema));
}
export const getSkill=(name:string,options:{path?:string;revision?:number;versionOffset?:number;includeInactive?:boolean}={})=>{const query=new URLSearchParams(Object.entries(options).filter(([,value])=>value!==undefined).map(([key,value])=>[key,String(value)])).toString();return authenticated(()=>fetch(`/api/skills/${encodeURIComponent(name)}${query?'?'+query:''}`,{credentials:'same-origin',cache:'no-store'})).then(readSchema(skillDetailResponseSchema)).then(value=>value as SkillDetail);};
export const getSkillProposal=(id:string)=>authenticated(()=>fetch(`/api/skill-proposals/${encodeURIComponent(id)}`,{credentials:'same-origin',cache:'no-store'})).then(readSchema(skillProposalResponseSchema)).then(value=>value as SkillProposal);
// Catalog reads are deduplicated app-wide while in flight: every composer, Settings and
// background surface asks for the same binding's catalog, and uncoordinated effect refires
// once fired 45 requests in a single test — well past the server's per-session budget of 30.
// Identical concurrent reads share one request. A caller's abort detaches only its
// own view of the shared read: siblings still awaiting it are unaffected. Entries evict as
// soon as the read settles, so retries after a failure always reach the network.
type ModelsRead={promise:Promise<{models:ModelInfo[];error?:string}>;controller:AbortController;waiting:number};
const modelsReads = new Map<string, ModelsRead>();
export const getModels = (refresh = false, signal?: AbortSignal, target?:AccountAuthTarget) => {
  const query = new URLSearchParams({ ...(refresh ? { refresh: '1' } : {}), ...(target?{providerId:target.providerId,accountId:target.accountId??''}:{}) }).toString();
  const key = query;
  let entry = modelsReads.get(key);
  if (!entry) {
    const controller = new AbortController();
    const promise = getSchema(modelsResponseSchema, `/api/models${query ? `?${query}` : ''}`, controller.signal).then(result => ({ ...result, models: keyedModels(result.models as ModelInfo[]) }));
    entry = { promise, controller, waiting: 0 };
    modelsReads.set(key, entry);
    const cleanup = () => { if (modelsReads.get(key) === entry) modelsReads.delete(key); };
    promise.then(cleanup, cleanup);
  }
  const read = entry;
  read.waiting++;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    read.waiting--;
    if (read.waiting === 0 && modelsReads.get(key) === read) read.controller.abort();
  };
  if (!signal) {
    read.promise.then(release, release);
    return read.promise;
  }
  return new Promise<{ models: ModelInfo[]; error?: string }>((resolve, reject) => {
    const aborted = () => { release(); reject(new DOMException('The read was aborted.', 'AbortError')); };
    if (signal.aborted) { aborted(); return; }
    const onAbort = () => aborted();
    signal.addEventListener('abort', onAbort, { once: true });
    read.promise.then(
      value => { signal.removeEventListener('abort', onAbort); release(); if (signal.aborted) reject(new DOMException('The read was aborted.', 'AbortError')); else resolve(value); },
      cause => { signal.removeEventListener('abort', onAbort); release(); reject(cause); },
    );
  });
};
export const getResourceTree = (id: string, path = '', signal?: AbortSignal) => getSchema(resourceTreeSchema, `/api/resources/${encodeURIComponent(id)}/tree${path ? '?path=' + encodeURIComponent(path) : ''}`, signal);
export const getThreadMessages = (id: string, beforeId?: string, limit = 300) => {
  const query = new URLSearchParams({ ...(beforeId ? { beforeId } : {}), limit: String(limit) }).toString();
  return getSchema(threadMessagesSchema, `/api/threads/${encodeURIComponent(id)}/messages?${query}`) as Promise<{ messages: Message[]; truncated: number }>;
};
// Deep message search over threads the snapshot windowed; in-window threads are
// already covered by the local matchingThreads scan.
export const searchThreadMessages = (q: string, threadIds: string[], signal?: AbortSignal) => {
  // The endpoint bounds `threads` to 4,000 characters; batch so every id is
  // covered, then union the hits.
  const batches: string[] = [];
  for (const id of threadIds) {
    const last = batches[batches.length - 1];
    if (last === undefined || last.length + id.length + 1 > 3500) batches.push(id);
    else batches[batches.length - 1] = last + ',' + id;
  }
  return Promise.all(batches.map(batch => {
    const query = new URLSearchParams({ q, threads: batch }).toString();
    return getSchema(threadSearchSchema, `/api/threads/search?${query}`, signal);
  })).then(pages => ({ threadIds: pages.flatMap(page => page.threadIds) }));
};
export const getResourceContent = (id: string, path = '', signal?: AbortSignal) => authenticated(() => fetch(`/api/resources/${encodeURIComponent(id)}/content${path ? '?path=' + encodeURIComponent(path) : ''}`, { credentials: 'same-origin', cache: 'no-store', signal, redirect: 'error' }));
export const getWidgetMount = async (id: string) => {
  const mount = await authenticated(() => fetch(`/api/artifacts/${encodeURIComponent(id)}/mount`, { credentials: 'same-origin', cache: 'no-store' })).then(readSchema(widgetMountSchema));
  // The mount URL carries the edit token in its fragment; it must stay on the
  // widget origin bootstrap advertised or the credential would leak elsewhere.
  let expected: string, actual: string;
  try { expected = new URL(widgetOrigin).origin; actual = new URL(mount.url).origin; } catch { throw invalidResponse(); }
  if (actual !== expected) throw invalidResponse();
  return mount;
};
type CredentialScope={artifactId:string;threadId:string;revision:number};
export type CredentialMetadata={present:boolean;version:number;expiresAt:number|null};
const credentialPath=(scope:CredentialScope,key:string)=>`/api/artifacts/${encodeURIComponent(scope.artifactId)}/credentials/${encodeURIComponent(key)}`;
export const getCredentialSlot=(scope:CredentialScope,key:string)=>authenticated(()=>fetch(credentialPath(scope,key)+'?'+new URLSearchParams({threadId:scope.threadId,artifactRevision:String(scope.revision)}),{credentials:'same-origin',cache:'no-store',redirect:'error'})).then(readSchema(credentialMetadataSchema));
export const saveCredentialSlot=(scope:CredentialScope,key:string,token:string,version:number)=>authenticated(()=>fetch(credentialPath(scope,key),{method:'PUT',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify({threadId:scope.threadId,artifactRevision:scope.revision,token,version})})).then(readSchema(credentialMetadataSchema));
export const removeCredentialSlot=(scope:CredentialScope,key:string,version:number)=>authenticated(()=>fetch(credentialPath(scope,key),{method:'DELETE',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify({threadId:scope.threadId,artifactRevision:scope.revision,version})})).then(readSchema(credentialMetadataSchema));

export function subscribe(after: number, accept: (event: WorkspaceEvent | null) => void, connectivity: (online: boolean) => void, reconnect: () => Promise<void> = async () => {}) {
  const desktop=window.harnessDesktop;
  if(desktop?.onWorkspaceChanged){
    let closed=false,pending=false,again=false,connected=true,retry=250,sequence=after,timer:ReturnType<typeof setTimeout>|undefined;
    const resync=async()=>{
      if(closed||!connected)return;
      if(pending){again=true;return;}pending=true;
      clearTimeout(timer);
      try{do{again=false;await reconnect();retry=250;if(!closed&&connected)connectivity(true);}while(again&&!closed&&connected);}
      catch{if(!closed){connectivity(false);if(connected){timer=setTimeout(()=>void resync(),retry);retry=Math.min(retry*2,5000);}}}
      finally{pending=false;}
    };
    const remove=desktop.onWorkspaceChanged(change=>{
      if(closed)return;
      const wasConnected=connected;
      connected=change.connected;
      connectivity(connected);
      if(!connected){clearTimeout(timer);return;}
      if(change.event!==undefined&&!change.gap){
        const parsed=workspaceEventSchema.safeParse(change.event);
        if(parsed.success){
          const event=parsed.data as WorkspaceEvent;
          if(event.seq<=sequence)return;
          if(wasConnected&&!pending&&event.seq===sequence+1){
            sequence=event.seq;
            accept(event);
            return;
          }
          sequence=Math.max(sequence,event.seq);
          void resync();
          return;
        }
      }
      if(change.sequence>sequence)sequence=change.sequence;
      void resync();
    });
    // Register before refreshing so a change between the initial snapshot and
    // this subscription cannot be missed. No persistent renderer socket opens.
    void resync();
    return()=>{closed=true;clearTimeout(timer);remove();};
  }
  let source: EventSource | undefined;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sequence = after;
  const receive = (message: MessageEvent<string>) => {
    try {
      const value = JSON.parse(message.data) as unknown;
      const parsed = workspaceEventSchema.safeParse(value);
      if (!parsed.success) {
        // A sequence-bearing malformed envelope is acknowledged so replay cannot
        // loop forever, but it never enters state. The null signal requests one
        // coalesced snapshot resync from the caller instead.
        const seq = (value as { seq?: unknown } | null)?.seq;
        if (!Number.isSafeInteger(seq) || (seq as number) <= sequence) return;
        sequence = seq as number;
        accept(null);
        return;
      }
      const event = parsed.data as WorkspaceEvent;
      if (event.seq <= sequence) return;
      sequence = event.seq;
      accept(event);
    } catch { /* An invalid event cannot replace the last durable snapshot. */ }
  };
  const connect = () => {
    if (closed) return;
    const stream = new EventSource(`/api/events?after=${sequence}`);
    source = stream;
    const isCurrent = () => !closed && source === stream;
    stream.onopen = () => { if (isCurrent()) connectivity(true); };
    stream.onerror = () => {
      if (!isCurrent()) return;
      source = undefined;
      stream.close(); connectivity(false);
      const session = bootstrapPromise;
      const recover = async () => {
        if (closed) return;
        try { await renewSession(session); if (closed) return; await reconnect(); if (!closed) connect(); }
        catch { if (!closed) timer = setTimeout(() => { void recover(); }, 2000); }
      };
      if (!closed) timer = setTimeout(() => { void recover(); }, 500);
    };
    const receiveCurrent = (event: MessageEvent<string>) => { if (isCurrent()) receive(event); };
    stream.onmessage = receiveCurrent;
    stream.addEventListener('workspace', receiveCurrent as EventListener);
  };
  connect();
  return () => { closed = true; clearTimeout(timer); source?.close(); };
}

export interface ToolEffectRecord {
  effectId: string;
  invocationId: string;
  attemptId: number;
  parentInvocationId: string | null;
  threadId: string;
  toolId: string;
  state: string;
  publicRedactedSummary: string;
  targetPreconditions: string[];
  approvalId: string | null;
  providerReceiptRef: string | null;
  createdAt: string;
  updatedAt: string;
  owner: { threadId: string; runId: string | null; epoch: number; projectId: string | null; workspaceId: string | null; accountBinding: string | null };
  transitions: { from: string | null; to: string; at: string; note?: string }[];
  outcome?: { value?: unknown; error?: string };
}
export interface ToolEffectApproval { approvalId: string; operationId: string; owner: { threadId: string; runId: string | null; epoch: number; projectId: string | null; workspaceId: string | null; accountBinding: string | null }; targetPreconditions: string[]; expiresAt: string; issuedAt: string; remainingUses: number; issuer: string }
export interface ToolEffectObservation { effect: ToolEffectRecord | null; approval: ToolEffectApproval | null; freshness: 'CURRENT' | 'STALE' | 'INDETERMINATE'; coverage: string[] }
export const getToolEffectObservation = async (threadId: string, invocationId: string): Promise<ToolEffectObservation> => {
  const context = await authenticated(() => fetch(`/api/tool-effects/${encodeURIComponent(threadId)}`, { credentials: 'same-origin', cache: 'no-store' })).then(readSchema(toolEffectContextResponseSchema));
  try {
    const observation = await authenticated(() => fetch(`/api/tool-effects/${encodeURIComponent(threadId)}/observations?` + new URLSearchParams({ scopeKey: context.scopeKey, invocationId }), { credentials: 'same-origin', cache: 'no-store' })).then(readSchema(toolEffectObservationResponseSchema)).then(value=>value as {effect: ToolEffectRecord; approval: ToolEffectApproval | null; freshness: ToolEffectObservation['freshness']});
    return { ...observation, coverage: context.coverage };
  } catch (error) {
    if (error instanceof ApiError && error.code === 'NOT_FOUND')
      return { effect: null, approval: null, freshness: 'INDETERMINATE', coverage: context.coverage };
    throw error;
  }
};

// #1531 T05 — profile network proxy management (authenticated, no-store).
export const getNetworkProxy=()=>authenticated(()=>fetch('/api/network-proxy',{credentials:'same-origin',cache:'no-store',redirect:'error'})).then(readSchema(networkProxyPublicStateSchema));
export const saveNetworkProxy=(input:NetworkProxySave)=>authenticated(()=>fetch('/api/network-proxy',{method:'PUT',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify(input)})).then(readSchema(networkProxyPublicStateSchema));
export const removeNetworkProxy=(input:NetworkProxyDelete)=>authenticated(()=>fetch('/api/network-proxy',{method:'DELETE',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify(input)})).then(readSchema(networkProxyPublicStateSchema));

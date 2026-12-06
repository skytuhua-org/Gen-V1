import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { HarnessError, type Thread, type WorkspaceEvent } from '../contracts/index.ts';
import { Sha256Hex } from '../contracts/hashing.ts';
import { z } from 'zod';
import { PLANNING_PROVENANCE, planDataId, AgentJobSchema, type AgentJob } from '../contracts/planning.ts';
import {
  agentScopeSchema, inventoryQuerySchema, historyQuerySchema, contentQuerySchema, updatesQuerySchema,
  type AgentScope, type AgentSummary, type InventoryQuery, type InventoryPage, type HistoryQuery, type HistoryPage,
  type ContentQuery, type MessageSlice, type UpdatesQuery, type InventoryUpdates, type PersonalAgentInventory,
} from '../contracts/agent-inventory.ts';
import { digest, type Store } from '../storage/store.ts';

type Scope = ReturnType<typeof agentScopeSchema.parse>;
interface Change { sequence: number; before: AgentSummary[]; after: AgentSummary[]; transcriptIds: string[] }
interface Cursor { kind: string; scope: string; position: string | number; version: string | number; messageId?: string }
interface MessageRow { row: number; id: string; threadId: string; role: MessageSlice['role']; createdAt: string; runId: string | null; content: string; contentLength: number; contentIdentity: string | null }
const cmp = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const rootId = (id: string) => 'thread:' + id;
const jobId = (parent: string, job: string) => `job:${encodeURIComponent(parent)}:${encodeURIComponent(job)}`;
const agentJobsSchema = z.array(AgentJobSchema).max(24);
const text = (value: string | undefined | null, size = 512) => value?.slice(0, size) ?? null;
const sha256=Sha256Hex;
const cursorSchema=z.strictObject({
 kind:z.enum(['inventory','history','content']),scope:sha256,
 position:z.union([z.string().min(1).max(1024),z.number().int().positive().max(Number.MAX_SAFE_INTEGER)]),
 version:z.union([sha256,z.literal(1),z.string().regex(/^\d+:[a-f0-9]{0,64}$/)]),
 messageId:z.string().min(1).max(500).optional(),
}).superRefine((cursor,ctx)=>{
 const bad=(message:string)=>ctx.addIssue({code:'custom',message});
 if(cursor.kind==='inventory'&&(typeof cursor.position!=='string'||typeof cursor.version!=='string'||!/^[a-f0-9]{64}$/.test(cursor.version)||cursor.messageId!==undefined))bad('Invalid inventory cursor.');
 if(cursor.kind==='history'&&(typeof cursor.position!=='number'||cursor.version!==1||cursor.messageId!==undefined))bad('Invalid history cursor.');
 if(cursor.kind==='content'&&(typeof cursor.position!=='number'||typeof cursor.version!=='string'||!/^\d+:[a-f0-9]{0,64}$/.test(cursor.version)||!cursor.messageId))bad('Invalid content cursor.');
});
/** Validate a signed cursor payload before its fields drive paging arithmetic or resync decisions. */
export function parseAgentCursorPayload(value:unknown):Cursor|null{
 const parsed=cursorSchema.safeParse(value);
 return parsed.success?parsed.data as Cursor:null;
}
const invalidCursor = () => new HarnessError('INVALID_CURSOR', 'The cursor is invalid for this read scope');
const resync = () => new HarnessError('RESYNC_REQUIRED', 'The read scope changed; resync from its first page');
const invalidProjectionState = (): never => { throw new HarnessError('AGENT_PROJECTION_STORE_INVALID', 'Durable agent projection state is invalid.'); };
const sqlJson = (path: string): string => `CASE WHEN json_valid(body)=1 THEN json_extract(body,'${path}') END`;
function parseProjectionJson(body: string): unknown {
  try { return JSON.parse(body); }
  catch { invalidProjectionState(); }
}
function projectionRow(store: Store, kind: string, id: string): {threadId: string | null; value: unknown} | null {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get(kind, id) as {threadId: string | null; body: string} | undefined;
  return row === undefined ? null : {threadId: row.threadId, value: parseProjectionJson(row.body)};
}
function checkedProjectionState<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidProjectionState();
  return parsed.data as T;
}
const projectionThreadSchema = z.looseObject({
  id: z.string().min(1), title: z.string(), projectName: z.string().nullable(), createdAt: z.string(), updatedAt: z.string(),
  status: z.enum(['ready', 'working', 'awaiting_input', 'stopped', 'interrupted', 'completed', 'failed']), epoch: z.number().int().nonnegative(),
  runId: z.string().nullable(), modelId: z.string().nullable(), sessionPath: z.string().nullable(), accountId: z.string().nullable().optional(),
  mode: z.enum(['plan', 'build']).optional(), kind: z.enum(['main', 'side', 'delegate']).optional(), parentThreadId: z.string().optional(),
  jobId: z.string().optional(), projectId: z.string().optional(), workspaceId: z.string().optional(), sideParentId: z.string().optional(),
});
const projectionThreadScanSchema = z.looseObject({
  id: z.string().min(1), kind: z.enum(['main', 'side', 'delegate']).optional(), sideParentId: z.string().optional(),
  runId: z.string().nullable().optional(), projectId: z.string().nullable().optional(),
});
function scannedProjectionThread(store: Store, threadId: string): Thread | null {
  const row = projectionRow(store, 'thread', threadId);
  if (!row) return null;
  const thread = checkedProjectionState(projectionThreadScanSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || (row.threadId !== null && row.threadId !== threadId)) invalidProjectionState();
  return thread;
}
function storedProjectionThread(store: Store, threadId: string): Thread | null {
  const row = projectionRow(store, 'thread', threadId);
  if (!row) return null;
  const thread = checkedProjectionState(projectionThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || (row.threadId !== null && row.threadId !== threadId)) invalidProjectionState();
  return thread;
}
const projectionProjectSchema = z.looseObject({id: z.string().min(1), name: z.string().optional(), authority: z.looseObject({kind: z.string().min(1)})});
function storedProjectionProject(store: Store, projectId: string): {id: string; name?: string; authority: {kind: string}} | null {
  const row = projectionRow(store, 'workspaceProject', projectId);
  if (!row) return null;
  const project = checkedProjectionState(projectionProjectSchema, row.value) as {id: string; name?: string; authority: {kind: string}};
  if (project.id !== projectId || row.threadId !== null) invalidProjectionState();
  return project;
}
const projectionDataSchema = z.looseObject({id: z.string().min(1), threadId: z.string().min(1), revision: z.number().int().positive(), provenance: z.string(), createdAt: z.string().optional(), value: z.unknown()});
const projectionMessageRowSchema = z.looseObject({
  row: z.number().int().positive(), id: z.string().min(1), threadId: z.string().min(1), role: z.enum(['user', 'assistant', 'activity']),
  createdAt: z.string(), runId: z.string().nullable(), content: z.string(), contentLength: z.number().int().nonnegative(),
  contentIdentity: sha256.nullable(),
});
function checkedProjectionMessageRow(value: unknown): MessageRow {
  return checkedProjectionState(projectionMessageRowSchema, value) as unknown as MessageRow;
}
function storedProjectionData(store: Store, id: string): {id: string; threadId: string; revision: number; provenance: string; createdAt: string; value?: unknown} | null {
  const row = projectionRow(store, 'data', id);
  if (!row) return null;
  const record = checkedProjectionState(projectionDataSchema, row.value) as {id: string; threadId: string; revision: number; provenance: string; createdAt: string; value?: unknown};
  if (record.id !== id || row.threadId !== record.threadId) invalidProjectionState();
  return record;
}
function archivedProjectionThread(store: Store, threadId: string): boolean {
  const row = store.db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?').get('archivedThread', threadId) as {threadId: string | null; body: string} | undefined;
  if (!row) return false;
  const marker = parseProjectionJson(row.body);
  if (!marker) return false;
  const legacyThreadMarker = typeof marker === 'object' && !Array.isArray(marker) && (marker as {id?: unknown}).id === threadId;
  if ((marker !== true && !legacyThreadMarker) || (row.threadId !== null && row.threadId !== threadId)) invalidProjectionState();
  return true;
}

/** Personal-only read model over the canonical Store. No runtime or command dependency. */
export class AgentProjection implements PersonalAgentInventory {
  readonly authority = 'personal' as const;
  private readonly secret = randomBytes(32);
  private readonly groups = new Map<string, AgentSummary[]>();
  private readonly items = new Map<string, AgentSummary>();
  private readonly childOwners = new Map<string, string>();
  private readonly actions = new Map<string, string | null>();
  private readonly listeners = new Set<() => void>();
  private readonly changes: Change[] = [];
  private sequence: number;
  private floor: number;
  private generation = 0;
  private stop: () => void;

  constructor(private readonly store: Store) {
    store.db.function('gen_agent_message_identity', { deterministic: true }, body => {
      if (typeof body !== 'string') throw Error('Invalid message body');
      return createHash('sha256').update(body).digest('hex');
    });
    this.sequence = this.floor = store.sequence;
    this.rebuild();
    this.stop = store.subscribe(event => this.onEvent(event));
  }
  dispose() { this.stop(); this.listeners.clear(); this.changes.length = 0; this.groups.clear(); this.items.clear(); this.childOwners.clear(); this.actions.clear(); }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }

  private scope(input: AgentScope): Scope {
    const scope = agentScopeSchema.parse(input);
    return { ...scope, statuses: [...new Set(scope.statuses ?? [])].sort(), text: (scope.text ?? '').toLowerCase() };
  }
  private scopeKey(scope: Scope) { return digest({ authority: this.authority, ...scope }); }
  private matches(item: AgentSummary, scope: Scope) {
    return (scope.includeArchived || !item.archived)
      && (scope.projectId === undefined || item.projectId === scope.projectId)
      && (!scope.statuses?.length || scope.statuses.includes(item.status))
      && (!scope.text || `${item.title}\n${item.projectName ?? ''}\n${item.currentAction ?? ''}`.toLowerCase().includes(scope.text));
  }
  private encode(cursor: Cursor) {
    const payload = Buffer.from(JSON.stringify(cursor)).toString('base64url');
    return payload + '.' + createHmac('sha256', this.secret).update(payload).digest('base64url');
  }
  private decode(token: string, kind: string, scope: string): Cursor {
    const [payload, signature, extra] = token.split('.');
    if (!payload || !signature || extra || !/^[\w-]+$/.test(payload) || !/^[\w-]+$/.test(signature)) throw invalidCursor();
    const actual = Buffer.from(signature, 'base64url'), expected = createHmac('sha256', this.secret).update(payload).digest();
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw invalidCursor();
    let decoded: unknown;
    try { decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { throw invalidCursor(); }
    const value = parseAgentCursorPayload(decoded);
    if (!value || value.kind !== kind || value.scope !== scope) throw invalidCursor();
    return value;
  }
  private ancestors(items: AgentSummary[]) {
    const ids = new Set(items.map(item => item.agentId)), parents = new Set(items.flatMap(item => item.parentId && !ids.has(item.parentId) ? [item.parentId] : []));
    return [...parents].flatMap(id => this.items.has(id) ? [this.items.get(id)!] : []).sort((a, b) => cmp(a.orderKey, b.orderKey));
  }
  inventory(input: InventoryQuery): InventoryPage {
    const query = inventoryQuerySchema.parse(input), { limit, cursor, ...filters } = query, scope = this.scope(filters), scopeKey = this.scopeKey(scope);
    const matches = [...this.items.values()].filter(item => this.matches(item, scope)).sort((a, b) => cmp(a.orderKey, b.orderKey));
    // Progress and text streaming cannot invalidate a page. Changed membership/order explicitly requires resync.
    const version = digest(matches.map(item => [item.agentId, item.orderKey]));
    let after = '';
    if (cursor) { const value = this.decode(cursor, 'inventory', scopeKey); if (value.version !== version) throw resync(); after = String(value.position); }
    const rows = matches.filter(item => cmp(item.orderKey, after) > 0).slice(0, limit + 1), items = rows.slice(0, limit);
    return { authority: this.authority, scopeKey, sequence: this.sequence, items, ancestors: this.ancestors(items),
      nextCursor: rows.length > limit ? this.encode({ kind: 'inventory', scope: scopeKey, position: items.at(-1)!.orderKey, version }) : null };
  }

  private personal(thread: Thread) {
    const project = thread.projectId ? storedProjectionProject(this.store, thread.projectId) : null;
    return !project || project.authority?.kind === 'local';
  }
  private assertValidRows(kind: string, filter: { id?: string; threadId?: string } = {}) {
    const where = ['kind=?', 'json_valid(body)<>1'], args: string[] = [kind];
    if (filter.id !== undefined) { where.push('id=?'); args.push(filter.id); }
    if (filter.threadId !== undefined) { where.push('thread_id=?'); args.push(filter.threadId); }
    if (this.store.db.prepare('SELECT 1 FROM entities WHERE ' + where.join(' AND ') + ' LIMIT 1').get(...args)) invalidProjectionState();
  }
  private jobs(parent: Thread): AgentJob[] {
    const id = planDataId(parent.id);
    this.assertValidRows('data', { id, threadId: parent.id });
    const record = storedProjectionData(this.store, id);
    if (!record || record.threadId !== parent.id || record.provenance !== PLANNING_PROVENANCE) return [];
    let agents = record.value && typeof record.value === 'object' && !Array.isArray(record.value) ? (record.value as { agents?: unknown }).agents : undefined;
    if (typeof agents === 'string') {
      try { agents = JSON.parse(agents); }
      catch { invalidProjectionState(); }
    }
    if (agents === undefined) return [];
    const parsed = agentJobsSchema.safeParse(agents);
    if (!parsed.success) invalidProjectionState();
    return parsed.data as AgentJob[];
  }
  private action(threadId: string) {
    if (!this.actions.has(threadId)) {
      this.assertValidRows('message', { threadId });
      const row = this.store.db.prepare(`SELECT substr(${sqlJson('$.content')},1,512) AS content FROM entities WHERE kind='message' AND thread_id=? AND ${sqlJson('$.threadId')}=? AND ${sqlJson('$.role')}='activity' ORDER BY rowid DESC LIMIT 1`).get(threadId, threadId) as { content: string } | undefined;
      this.actions.set(threadId, row?.content ?? null);
    }
    return this.actions.get(threadId)!;
  }
  private readGroup(id: string): AgentSummary[] {
    const scanned = scannedProjectionThread(this.store, id);
    if (!scanned || scanned.kind === 'delegate' || scanned.kind === 'side' || scanned.sideParentId) return [];
    const jobs = this.jobs(scanned);
    this.assertValidRows('message', { threadId: id });
    const hasConversation = jobs.length || scanned.runId || this.store.db.prepare(`SELECT 1 FROM entities WHERE kind='message' AND thread_id=? AND ${sqlJson('$.threadId')}=? AND ${sqlJson('$.role')} IN ('user','assistant') AND length(trim(${sqlJson('$.content')}))>0 LIMIT 1`).get(id, id);
    if (!jobs.length && !hasConversation && !scanned.runId) return [];
    const parent = storedProjectionThread(this.store, id);
    if (!parent || !this.personal(parent)) return [];
    const project = parent.projectId ? storedProjectionProject(this.store, parent.projectId) : null;
    const archived = archivedProjectionThread(this.store, id);
    const base = { rootId: rootId(id), projectId: parent.projectId ?? null, projectName: text(project?.name ?? parent.projectName, 160), archived };
    // Creation and canonical IDs are stable; progress, unread, title and updatedAt never move a column.
    const prefix = JSON.stringify([base.projectId ?? '', parent.createdAt, parent.id]);
    const root: AgentSummary = { ...base, agentId: rootId(id), parentId: null, jobId: null, threadId: id,
      title: text(parent.title, 160)!, status: parent.status, modelId: text(parent.modelId, 300), mode: parent.mode === 'plan' ? 'plan' : 'build', currentAction: this.action(id),
      reportedPercent: null, createdAt: parent.createdAt, updatedAt: parent.updatedAt, orderKey: prefix + ':0', revision: this.sequence, readOnly: false, metadata: 'thread' };
    return [root, ...jobs.map(job => {
      const child = job.childThreadId ? storedProjectionThread(this.store, job.childThreadId) : null;
      const linked = child?.kind === 'delegate' && child.parentThreadId === id && child.jobId === job.id && this.personal(child)
        && (child.projectId ?? null) === (parent.projectId ?? null);
      return { ...base, agentId: jobId(id, job.id), parentId: root.agentId, jobId: job.id, threadId: linked ? child.id : null,
        title: text(job.name, 160)!, status: job.status, modelId: linked ? text(child.modelId, 300) : null,
        currentAction: text(job.summary) ?? (linked ? this.action(child.id) : null), reportedPercent: job.reportedPercent, createdAt: job.createdAt, updatedAt: job.updatedAt,
        orderKey: prefix + ':1:' + JSON.stringify([job.createdAt, job.id]), revision: this.sequence,
        archived: archived || Boolean(linked && archivedProjectionThread(this.store, child.id)), readOnly: true,
        metadata: !job.childThreadId ? 'legacy_job' as const : linked ? 'canonical_job' as const : 'child_link_unavailable' as const };
    })];
  }
  private replaceGroup(id: string) {
    const before = this.groups.get(id) ?? [];
    for (const item of before) { this.items.delete(item.agentId); if (item.threadId && item.parentId) this.childOwners.delete(item.threadId); }
    const after = this.readGroup(id);
    this.groups.set(id, after);
    for (const item of after) {
      const previous = before.find(old => old.agentId === item.agentId);
      if (previous && JSON.stringify({ ...previous, revision: 0 }) === JSON.stringify({ ...item, revision: 0 })) item.revision = previous.revision;
      this.items.set(item.agentId, item);
      if (item.threadId && item.parentId) this.childOwners.set(item.threadId, id);
    }
    return { before, after };
  }
  private rebuild() {
    const previous = new Map(this.items);
    this.groups.clear(); this.items.clear(); this.childOwners.clear();
    this.assertValidRows('thread');
    const rows = this.store.db.prepare(`SELECT id FROM entities WHERE kind='thread' AND coalesce(${sqlJson('$.kind')},'main') NOT IN ('delegate','side') AND ${sqlJson('$.sideParentId')} IS NULL`).all() as { id: string }[];
    for (const row of rows) this.replaceGroup(row.id);
    for (const [id, item] of this.items) {
      const old = previous.get(id);
      if (old && JSON.stringify({ ...old, revision: 0 }) === JSON.stringify({ ...item, revision: 0 })) item.revision = old.revision;
    }
  }
  private onEvent(event: WorkspaceEvent) {
    if (event.seq <= this.sequence) return;
    const gap = event.seq !== this.sequence + 1;
    this.sequence = event.seq;
    if (gap) { this.generation++; this.actions.clear(); this.rebuild(); this.changes.length = 0; this.floor = event.seq; }
    else {
      const before: AgentSummary[] = [], after: AgentSummary[] = [], transcriptIds: string[] = [];
      const transcriptType = event.type === 'operation.progress' ? 'activity' : event.type === 'agent.transcript' ? (event.payload as { result?: { type?: string } } | null)?.result?.type : event.type.replace(/^runtime\./, '');
      // thread.create has no event address; its canonical receipt contains the created thread.
      const created = event.type === 'thread.create' ? (event.payload as { result?: { id?: unknown } } | null)?.result?.id : undefined;
      const threadId = typeof created === 'string' && created ? created : event.threadId;
      const global = (event.type === 'thread.create' && !threadId) || event.type === 'workspace.recovered' || event.type.startsWith('workspace.project.');
      const affectsInventory = event.type !== 'ui_present';
      if (global) {
        // Project mutations may carry a thread address but still affect every member of that project.
        if (event.type === 'workspace.recovered') { this.generation++; this.actions.clear(); }
        before.push(...this.items.values()); this.rebuild(); after.push(...this.items.values());
      } else if (threadId && affectsInventory) {
        if (transcriptType === 'activity' || transcriptType === 'error') this.actions.delete(threadId);
        const current = storedProjectionThread(this.store, threadId), owners = new Set([this.childOwners.get(threadId), current?.kind === 'delegate' ? current.parentThreadId : threadId]);
        for (const id of owners) if (id) { const change = this.replaceGroup(id); before.push(...change.before); after.push(...change.after); }
        if (['assistant.delta', 'assistant.message', 'activity', 'error'].includes(transcriptType ?? '') || /^(message\.send|input\.)/.test(event.type) || event.type === 'agent.followUp') {
          const inputThreadId=event.type==='agent.followUp'?(event.payload as {result?:{childThreadId?:string}})?.result?.childThreadId:threadId;
          for (const item of after) if (item.threadId === inputThreadId) transcriptIds.push(item.agentId);
        }
      }
      const old = new Map(before.map(item => [item.agentId, item])), next = new Map(after.map(item => [item.agentId, item]));
      this.changes.push({ sequence: event.seq, before: before.filter(item => !next.has(item.agentId) || next.get(item.agentId)!.revision !== item.revision),
        after: after.filter(item => !old.has(item.agentId) || old.get(item.agentId)!.revision !== item.revision), transcriptIds });
      if (this.changes.at(-1)!.before.length + this.changes.at(-1)!.after.length > 100) { this.changes.length = 0; this.floor = event.seq; }
      if (this.changes.length > 512) this.floor = this.changes.shift()!.sequence;
    }
    for (const listener of this.listeners) { try { listener(); } catch { /* A reader cannot interrupt canonical commits. */ } }
  }

  private target(agentId: string, includeArchived: boolean) {
    const item = this.items.get(agentId);
    if (!item?.threadId || (item.archived && !includeArchived)) throw new HarnessError('NOT_FOUND', 'Agent transcript is unavailable in this scope');
    const root = storedProjectionThread(this.store, this.items.get(item.rootId)!.threadId!);
    if (!root || !this.personal(root)) throw new HarnessError('CAPABILITY_DENIED', 'Personal transcript authority is unavailable');
    // Revalidate canonical parent/job linkage on every read; a summary grants no authority.
    const live = this.readGroup(root.id).find(row => row.agentId === agentId);
    if (!live?.threadId || live.threadId !== item.threadId || (live.archived && !includeArchived)) throw new HarnessError('NOT_FOUND', 'Agent transcript linkage changed');
    return live;
  }
  private historyScope(item: AgentSummary, includeArchived: boolean) { return digest({ agentId: item.agentId, threadId: item.threadId, includeArchived }); }
  private contentVersion(row: MessageRow) { return `${this.generation}:${row.contentIdentity ?? ''}`; }
  private messageSlice(row: MessageRow, scope: string, offset = 0): MessageSlice {
    // SQLite counts an unpaired escaped surrogate once, while its UTF-8 slice
    // can return several replacement characters for the same characters. Never
    // publish content whose length contradicts the declared message length or
    // the cursor arithmetic that resumes from it.
    const length = [...row.content].length;
    if (!Number.isSafeInteger(row.contentLength) || row.contentLength < offset || length !== Math.min(4096, row.contentLength - offset))
      throw new HarnessError('CAPABILITY_DENIED', 'The agent transcript text is unavailable in this read model.');
    const next = offset + length, version = this.contentVersion(row);
    return { id: row.id, threadId: row.threadId, role: row.role, createdAt: row.createdAt, runId: row.runId, content: row.content,
      contentOffset: offset, contentLength: row.contentLength,
      nextContentCursor: next < row.contentLength ? this.encode({ kind: 'content', scope, messageId: row.id, position: next, version }) : null };
  }
  private messageSelect = `SELECT rowid AS row,id,${sqlJson('$.threadId')} AS threadId,${sqlJson('$.role')} AS role,${sqlJson('$.createdAt')} AS createdAt,${sqlJson('$.runId')} AS runId,substr(${sqlJson('$.content')},?,4096) AS content,length(${sqlJson('$.content')}) AS contentLength,CASE WHEN length(${sqlJson('$.content')})>4096 THEN gen_agent_message_identity(body) ELSE NULL END AS contentIdentity FROM entities`;
  history(input: HistoryQuery): HistoryPage {
    const query = historyQuerySchema.parse(input), item = this.target(query.agentId, query.includeArchived), scope = this.historyScope(item, query.includeArchived);
    let before = Number.MAX_SAFE_INTEGER;
    if (query.cursor) { const cursor = this.decode(query.cursor, 'history', scope); before = Number(cursor.position); if (!Number.isSafeInteger(before) || before < 1) throw invalidCursor(); }
    this.assertValidRows('message', { threadId: item.threadId! });
    const rows = (this.store.db.prepare(this.messageSelect + ` WHERE kind='message' AND thread_id=? AND ${sqlJson('$.threadId')}=? AND rowid<? ORDER BY rowid DESC LIMIT ?`)
      .all(1, item.threadId!, item.threadId!, before, query.limit + 1) as unknown[]).map(checkedProjectionMessageRow);
    const selected = rows.slice(0, query.limit).reverse();
    return { authority: this.authority, agentId: item.agentId, threadId: item.threadId!, sequence: this.sequence,
      messages: selected.map(row => this.messageSlice(row, scope)),
      nextCursor: rows.length > query.limit ? this.encode({ kind: 'history', scope, position: selected[0].row, version: 1 }) : null };
  }
  content(input: ContentQuery): MessageSlice {
    const query = contentQuerySchema.parse(input), item = this.target(query.agentId, query.includeArchived), scope = this.historyScope(item, query.includeArchived);
    const cursor = this.decode(query.cursor, 'content', scope);
    const offset = Number(cursor.position);
    if (!Number.isSafeInteger(offset) || offset < 1) throw invalidCursor();
    this.assertValidRows('message', { threadId: item.threadId! });
    const found = this.store.db.prepare(this.messageSelect + ` WHERE kind='message' AND id=? AND thread_id=? AND ${sqlJson('$.threadId')}=?`)
      .get(offset + 1, cursor.messageId!, item.threadId!, item.threadId!);
    const row = found === undefined ? undefined : checkedProjectionMessageRow(found);
    if (!row || cursor.version !== this.contentVersion(row)) throw resync();
    return this.messageSlice(row, scope, offset);
  }
  updates(input: UpdatesQuery): InventoryUpdates {
    const query = updatesQuerySchema.parse(input), { after, scopeKey, visibleAgentIds, ...filters } = query, scope = this.scope(filters);
    if (scopeKey !== this.scopeKey(scope)) throw new HarnessError('INVALID_SCOPE', 'Update scope differs from the inventory scope');
    const result: InventoryUpdates = { authority: this.authority, scopeKey, fromSequence: after, sequence: this.sequence,
      resync: after < this.floor || after > this.sequence, upserts: [], removed: [], ancestors: [], transcripts: [] };
    if (result.resync) return result;
    const ids = new Set<string>(), ancestorIds = new Set<string>(), transcript = new Map<string, number>(), visible = new Set(visibleAgentIds);
    for (const change of this.changes) if (change.sequence > after) {
      for (const item of [...change.before, ...change.after]) if (this.matches(item, scope)) ids.add(item.agentId);
      // Filtered children still render their owning parent. Its metadata can change
      // without changing a matching child or making the parent match the filter.
      for (const item of change.after) if (!item.parentId && item.threadId &&
        this.groups.get(item.threadId)?.some(child => child.parentId === item.agentId && this.matches(child, scope))) ancestorIds.add(item.agentId);
      for (const id of change.transcriptIds) if (visible.has(id)) transcript.set(id, change.sequence);
    }
    if (ids.size + ancestorIds.size > 100) return { ...result, resync: true };
    for (const id of ids) { const item = this.items.get(id); if (item && this.matches(item, scope)) result.upserts.push(item); else result.removed.push(id); }
    result.upserts.sort((a, b) => cmp(a.orderKey, b.orderKey));
    const ancestors = new Map(this.ancestors(result.upserts).map(item => [item.agentId, item]));
    for (const id of ancestorIds) { const item = this.items.get(id); if (item) ancestors.set(id, item); }
    result.ancestors = [...ancestors.values()].sort((a, b) => cmp(a.orderKey, b.orderKey));
    result.transcripts = [...transcript].flatMap(([agentId, sequence]) => { const item = this.items.get(agentId); return item && this.matches(item, scope) ? [{ agentId, sequence }] : []; });
    return result;
  }
}

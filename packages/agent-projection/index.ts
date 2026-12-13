import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { sha256Hex } from '../core/hash.ts';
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
import { parseDurableStateJson, checkedDurableState } from '../storage/durable-rows.ts';
import { messageSql, nextMessageOffset, sqlJson } from '../storage/message-projection.ts';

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
const parseProjectionJson = (body: string) => parseDurableStateJson(body, invalidProjectionState);
type PreparedRowReader = { get(kind: string, id: string): unknown };
function readProjectionRow(reader: PreparedRowReader, kind: string, id: string): { threadId: string | null; value: unknown } | null {
  const row = reader.get(kind, id) as { threadId: string | null; body: string } | undefined;
  if (!row) return null;
  const value = parseProjectionJson(row.body);
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidProjectionState();
  return { threadId: row.threadId, value };
}
const checkedProjectionState = <T>(schema: z.ZodType<T>, value: unknown): T => checkedDurableState(schema, value, invalidProjectionState);
const projectionThreadSchema = z.looseObject({
  id: z.string().min(1), title: z.string(), projectName: z.string().nullable().optional(), createdAt: z.string(), updatedAt: z.string(),
  status: z.enum(['ready', 'working', 'awaiting_input', 'stopped', 'interrupted', 'completed', 'failed']), epoch: z.number().int().nonnegative().optional(),
  runId: z.string().nullable().optional(), modelId: z.string().nullable().optional(), sessionPath: z.string().nullable().optional(), accountId: z.string().nullable().optional(),
  mode: z.enum(['plan', 'build']).optional(), kind: z.enum(['main', 'side', 'delegate']).optional(), parentThreadId: z.string().optional(),
  jobId: z.string().optional(), projectId: z.string().optional(), workspaceId: z.string().optional(), sideParentId: z.string().optional(),
});
const projectionThreadScanSchema = z.looseObject({
  id: z.string().min(1), kind: z.enum(['main', 'side', 'delegate']).optional(), sideParentId: z.string().optional(),
  runId: z.string().nullable().optional(), projectId: z.string().nullable().optional(),
});
function scannedProjectionThread(reader: PreparedRowReader, threadId: string): Thread | null {
  const row = readProjectionRow(reader, 'thread', threadId);
  if (!row) return null;
  const thread = checkedProjectionState(projectionThreadScanSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || (row.threadId !== null && row.threadId !== threadId)) invalidProjectionState();
  return thread;
}
function storedProjectionThread(reader: PreparedRowReader, threadId: string): Thread | null {
  const row = readProjectionRow(reader, 'thread', threadId);
  if (!row) return null;
  const thread = checkedProjectionState(projectionThreadSchema, row.value) as unknown as Thread;
  if (thread.id !== threadId || (row.threadId !== null && row.threadId !== threadId)) invalidProjectionState();
  return thread;
}
const projectionProjectSchema = z.looseObject({id: z.string().min(1), name: z.string().optional(), authority: z.looseObject({kind: z.string().min(1)})});
function storedProjectionProject(reader: PreparedRowReader, projectId: string): {id: string; name?: string; authority: {kind: string}} | null {
  const row = readProjectionRow(reader, 'workspaceProject', projectId);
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
function storedProjectionData(reader: PreparedRowReader, id: string): {id: string; threadId: string; revision: number; provenance: string; createdAt: string; value?: unknown} | null {
  const row = readProjectionRow(reader, 'data', id);
  if (!row) return null;
  const record = checkedProjectionState(projectionDataSchema, row.value) as {id: string; threadId: string; revision: number; provenance: string; createdAt: string; value?: unknown};
  if (record.id !== id || row.threadId !== record.threadId) invalidProjectionState();
  return record;
}
function parseArchivedProjectionRow(row: {threadId: string | null; body: string} | undefined, threadId: string): boolean {
  if (!row) return false;
  const marker = parseProjectionJson(row.body);
  if (!marker) return false;
  const legacyThreadMarker = typeof marker === 'object' && !Array.isArray(marker) && (marker as {id?: unknown}).id === threadId;
  if ((marker !== true && !legacyThreadMarker) || (row.threadId !== null && row.threadId !== threadId)) invalidProjectionState();
  return true;
}

const messageSelect = `SELECT ${messageSql.columns},${messageSql.slice} AS content,${messageSql.length} AS contentLength,
  CASE WHEN ${messageSql.length}>${messageSql.limit} THEN gen_agent_message_identity(body) ELSE NULL END AS contentIdentity FROM entities`;

function sameSummaryExceptRevision(before: AgentSummary, after: AgentSummary): boolean {
  return JSON.stringify({ ...before, revision: 0 }) === JSON.stringify({ ...after, revision: 0 });
}

/** Personal-only read model over the canonical Store. No runtime or command dependency. */
export class AgentProjection implements PersonalAgentInventory {
  readonly authority = 'personal' as const;
  private readonly secret = randomBytes(32);
  private groups = new Map<string, AgentSummary[]>();
  private items = new Map<string, AgentSummary>();
  private childOwners = new Map<string, string>();
  private actions = new Map<string, string | null>();
  private readonly listeners = new Set<() => void>();
  private readonly changes: Change[] = [];
  private sequence: number;
  private floor: number;
  private generation = 0;
  private rebuildRequired = false;
  private readonly statements: {
    entityRow: ReturnType<Store['db']['prepare']>;
    archivedThread: ReturnType<Store['db']['prepare']>;
    invalidKind: ReturnType<Store['db']['prepare']>;
    invalidKindId: ReturnType<Store['db']['prepare']>;
    invalidKindThread: ReturnType<Store['db']['prepare']>;
    invalidKindIdThread: ReturnType<Store['db']['prepare']>;
    latestActivity: ReturnType<Store['db']['prepare']>;
    hasConversation: ReturnType<Store['db']['prepare']>;
    rootThreads: ReturnType<Store['db']['prepare']>;
    historyMessages: ReturnType<Store['db']['prepare']>;
    contentMessage: ReturnType<Store['db']['prepare']>;
  };
  private stop: () => void;

  constructor(private readonly store: Store) {
    const db = store.db;
    db.function('gen_agent_message_identity', { deterministic: true }, body => {
      if (typeof body !== 'string') throw Error('Invalid message body');
      return sha256Hex(body);
    });
    this.statements = {
      entityRow: db.prepare('SELECT thread_id AS threadId, body FROM entities WHERE kind=? AND id=?'),
      archivedThread: db.prepare("SELECT thread_id AS threadId, body FROM entities WHERE kind='archivedThread' AND id=?"),
      invalidKind: db.prepare('SELECT 1 FROM entities WHERE kind=? AND json_valid(body)<>1 LIMIT 1'),
      invalidKindId: db.prepare('SELECT 1 FROM entities WHERE kind=? AND id=? AND json_valid(body)<>1 LIMIT 1'),
      invalidKindThread: db.prepare('SELECT 1 FROM entities WHERE kind=? AND thread_id=? AND json_valid(body)<>1 LIMIT 1'),
      invalidKindIdThread: db.prepare('SELECT 1 FROM entities WHERE kind=? AND id=? AND thread_id=? AND json_valid(body)<>1 LIMIT 1'),
      latestActivity: db.prepare(`SELECT substr(${sqlJson('$.content')},1,512) AS content FROM entities WHERE kind='message' AND thread_id=? AND ${sqlJson('$.threadId')}=? AND ${sqlJson('$.role')}='activity' ORDER BY rowid DESC LIMIT 1`),
      hasConversation: db.prepare(`SELECT 1 FROM entities WHERE kind='message' AND thread_id=? AND ${sqlJson('$.threadId')}=? AND ${sqlJson('$.role')} IN ('user','assistant') AND length(trim(${sqlJson('$.content')}))>0 LIMIT 1`),
      rootThreads: db.prepare(`SELECT id FROM entities WHERE kind='thread' AND coalesce(${sqlJson('$.kind')},'main') NOT IN ('delegate','side') AND ${sqlJson('$.sideParentId')} IS NULL`),
      historyMessages: db.prepare(messageSelect + ` WHERE kind='message' AND thread_id=? AND ${sqlJson('$.threadId')}=? AND rowid<? ORDER BY rowid DESC LIMIT ?`),
      contentMessage: db.prepare(messageSelect + ` WHERE kind='message' AND id=? AND thread_id=? AND ${sqlJson('$.threadId')}=?`),
    };
    this.sequence = this.floor = store.sequence;
    this.rebuild();
    this.stop = store.subscribe(event => this.onEvent(event));
  }
  private stmt<K extends keyof AgentProjection['statements']>(name: K): AgentProjection['statements'][K] {
    void this.store.db;
    return this.statements[name];
  }
  private archivedThread(threadId: string): boolean {
    const row = this.stmt('archivedThread').get(threadId) as {threadId: string | null; body: string} | undefined;
    return parseArchivedProjectionRow(row, threadId);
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
    this.recoverIfNeeded();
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
    const project = thread.projectId ? storedProjectionProject(this.stmt('entityRow'), thread.projectId) : null;
    return !project || project.authority?.kind === 'local';
  }
  private assertValidRows(kind: string, filter: { id?: string; threadId?: string } = {}) {
    const found = filter.id !== undefined && filter.threadId !== undefined
      ? this.stmt('invalidKindIdThread').get(kind, filter.id, filter.threadId)
      : filter.id !== undefined
        ? this.stmt('invalidKindId').get(kind, filter.id)
        : filter.threadId !== undefined
          ? this.stmt('invalidKindThread').get(kind, filter.threadId)
          : this.stmt('invalidKind').get(kind);
    if (found) invalidProjectionState();
  }
  private jobs(parent: Thread): AgentJob[] {
    const id = planDataId(parent.id);
    this.assertValidRows('data', { id, threadId: parent.id });
    const record = storedProjectionData(this.stmt('entityRow'), id);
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
  private action(threadId: string, cache: Map<string, string | null> = this.actions) {
    if (!cache.has(threadId)) {
      this.assertValidRows('message', { threadId });
      const row = this.stmt('latestActivity').get(threadId, threadId) as { content: string } | undefined;
      cache.set(threadId, row?.content ?? null);
    }
    return cache.get(threadId)!;
  }
  private readGroup(id: string, revision = this.sequence, actionCache: Map<string, string | null> = this.actions): AgentSummary[] {
    const scanned = scannedProjectionThread(this.stmt('entityRow'), id);
    if (!scanned || scanned.kind === 'delegate' || scanned.kind === 'side' || scanned.sideParentId) return [];
    const jobs = this.jobs(scanned);
    this.assertValidRows('message', { threadId: id });
    const hasConversation = jobs.length || scanned.runId || this.stmt('hasConversation').get(id, id);
    if (!jobs.length && !hasConversation && !scanned.runId) return [];
    const parent = storedProjectionThread(this.stmt('entityRow'), id);
    if (!parent || !this.personal(parent)) return [];
    const project = parent.projectId ? storedProjectionProject(this.stmt('entityRow'), parent.projectId) : null;
    const archived = this.archivedThread(id);
    const base = { rootId: rootId(id), projectId: parent.projectId ?? null, projectName: text(project?.name ?? parent.projectName, 160), archived };
    // Creation and canonical IDs are stable; progress, unread, title and updatedAt never move a column.
    const prefix = JSON.stringify([base.projectId ?? '', parent.createdAt, parent.id]);
    const root: AgentSummary = { ...base, agentId: rootId(id), parentId: null, jobId: null, threadId: id,
      title: text(parent.title, 160)!, status: parent.status, modelId: text(parent.modelId, 300), mode: parent.mode === 'plan' ? 'plan' : 'build', currentAction: this.action(id, actionCache),
      reportedPercent: null, createdAt: parent.createdAt, updatedAt: parent.updatedAt, orderKey: prefix + ':0', revision, readOnly: false, metadata: 'thread' };
    return [root, ...jobs.map(job => {
      const child = job.childThreadId ? storedProjectionThread(this.stmt('entityRow'), job.childThreadId) : null;
      const linked = child?.kind === 'delegate' && child.parentThreadId === id && child.jobId === job.id && this.personal(child)
        && (child.projectId ?? null) === (parent.projectId ?? null);
      return { ...base, agentId: jobId(id, job.id), parentId: root.agentId, jobId: job.id, threadId: linked ? child.id : null,
        title: text(job.name, 160)!, status: job.status, modelId: linked ? text(child.modelId, 300) : null,
        currentAction: text(job.summary) ?? (linked ? this.action(child.id, actionCache) : null), reportedPercent: job.reportedPercent, createdAt: job.createdAt, updatedAt: job.updatedAt,
        orderKey: prefix + ':1:' + JSON.stringify([job.createdAt, job.id]), revision,
        archived: archived || Boolean(linked && this.archivedThread(child.id)), readOnly: true,
        metadata: !job.childThreadId ? 'legacy_job' as const : linked ? 'canonical_job' as const : 'child_link_unavailable' as const };
    })];
  }
  private planGroupReplacement(id: string, revision: number) {
    const before = this.groups.get(id) ?? [];
    const after = this.readGroup(id, revision);
    for (const item of after) {
      const previous = before.find(old => old.agentId === item.agentId);
      if (previous && sameSummaryExceptRevision(previous, item)) item.revision = previous.revision;
    }
    return { id, before, after };
  }
  private commitGroupReplacement(plan: { id: string; before: AgentSummary[]; after: AgentSummary[] }) {
    const retainedThreads = new Set(plan.after.flatMap(item => item.threadId ? [item.threadId] : []));
    for (const item of plan.before) {
      this.items.delete(item.agentId);
      if (item.threadId && item.parentId) this.childOwners.delete(item.threadId);
      if (item.threadId && !retainedThreads.has(item.threadId)) this.actions.delete(item.threadId);
    }
    if (plan.after.length) this.groups.set(plan.id, plan.after);
    else {
      this.groups.delete(plan.id);
      if (!retainedThreads.has(plan.id)) this.actions.delete(plan.id);
    }
    for (const item of plan.after) {
      this.items.set(item.agentId, item);
      if (item.threadId && item.parentId) this.childOwners.set(item.threadId, plan.id);
    }
    return { before: plan.before, after: plan.after };
  }
  private buildProjection(revision: number, resetActions = false) {
    this.assertValidRows('thread');
    const rows = this.stmt('rootThreads').all() as { id: string }[];
    const groups = new Map<string, AgentSummary[]>(), items = new Map<string, AgentSummary>(), childOwners = new Map<string, string>();
    const actionCache = resetActions ? new Map<string, string | null>() : new Map(this.actions);
    const liveThreads = new Set<string>();
    for (const row of rows) {
      const group = this.readGroup(row.id, revision, actionCache);
      if (group.length) groups.set(row.id, group);
      for (const item of group) {
        const old = this.items.get(item.agentId);
        if (old && sameSummaryExceptRevision(old, item)) item.revision = old.revision;
        items.set(item.agentId, item);
        if (item.threadId) liveThreads.add(item.threadId);
        if (item.threadId && item.parentId) childOwners.set(item.threadId, row.id);
      }
    }
    for (const threadId of [...actionCache.keys()]) {
      if (!liveThreads.has(threadId)) actionCache.delete(threadId);
    }
    return { groups, items, childOwners, actions: actionCache };
  }
  private rebuild(revision = this.sequence, resetActions = false) {
    const projection = this.buildProjection(revision, resetActions);
    this.groups = projection.groups;
    this.items = projection.items;
    this.childOwners = projection.childOwners;
    this.actions = projection.actions;
  }
  private rebuildThrough(sequence: number) {
    this.rebuild(sequence, true);
    this.sequence = sequence;
    this.floor = sequence;
    this.changes.length = 0;
    this.generation++;
    this.rebuildRequired = false;
  }
  private recoverIfNeeded() {
    if (this.rebuildRequired) this.rebuildThrough(this.store.sequence);
  }
  private onEvent(event: WorkspaceEvent) {
    if (event.seq <= this.sequence && !this.rebuildRequired) return;
    try {
      this.recoverIfNeeded();
      if (event.seq > this.sequence) {
        const gap = event.seq !== this.sequence + 1;
        if (gap) this.rebuildThrough(event.seq);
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
            before.push(...this.items.values());
            this.rebuild(event.seq, event.type === 'workspace.recovered');
            if (event.type === 'workspace.recovered') this.generation++;
            after.push(...this.items.values());
          } else if (threadId && affectsInventory) {
            if (transcriptType === 'activity' || transcriptType === 'error') this.actions.delete(threadId);
            const current = storedProjectionThread(this.stmt('entityRow'), threadId), owners = new Set([this.childOwners.get(threadId), current?.kind === 'delegate' ? current.parentThreadId : threadId]);
            const plans = [...owners].filter((id): id is string => Boolean(id)).map(id => this.planGroupReplacement(id, event.seq));
            for (const plan of plans) { const change = this.commitGroupReplacement(plan); before.push(...change.before); after.push(...change.after); }
            if (['assistant.delta', 'assistant.message', 'activity', 'error'].includes(transcriptType ?? '') || /^(message\.send|input\.)/.test(event.type) || event.type === 'agent.followUp') {
              const inputThreadId=event.type==='agent.followUp'?(event.payload as {result?:{childThreadId?:string}})?.result?.childThreadId:threadId;
              for (const item of after) if (item.threadId === inputThreadId) transcriptIds.push(item.agentId);
            }
          }
          const old = new Map(before.map(item => [item.agentId, item])), next = new Map(after.map(item => [item.agentId, item]));
          const change = { sequence: event.seq, before: before.filter(item => !next.has(item.agentId) || next.get(item.agentId)!.revision !== item.revision),
            after: after.filter(item => !old.has(item.agentId) || old.get(item.agentId)!.revision !== item.revision), transcriptIds };
          if (change.before.length + change.after.length > 100) { this.changes.length = 0; this.floor = event.seq; }
          else {
            this.changes.push(change);
            if (this.changes.length > 512) this.floor = this.changes.shift()!.sequence;
          }
          this.sequence = event.seq;
        }
      }
    } catch {
      // Store event delivery swallows subscriber failures so canonical commits are
      // not rolled back. Retain the last good projection and retry a full rebuild
      // on the next event or read instead of exposing partially advanced state.
      this.rebuildRequired = true;
    }
    for (const listener of this.listeners) { try { listener(); } catch { /* A reader cannot interrupt canonical commits. */ } }
  }

  private target(agentId: string, includeArchived: boolean) {
    const item = this.items.get(agentId);
    if (!item?.threadId || (item.archived && !includeArchived)) throw new HarnessError('NOT_FOUND', 'Agent transcript is unavailable in this scope');
    const root = storedProjectionThread(this.stmt('entityRow'), this.items.get(item.rootId)!.threadId!);
    if (!root || !this.personal(root)) throw new HarnessError('CAPABILITY_DENIED', 'Personal transcript authority is unavailable');
    // Revalidate canonical parent/job linkage on every read; a summary grants no authority.
    const live = this.readGroup(root.id).find(row => row.agentId === agentId);
    if (!live?.threadId || live.threadId !== item.threadId || (live.archived && !includeArchived)) throw new HarnessError('NOT_FOUND', 'Agent transcript linkage changed');
    return live;
  }
  private historyScope(item: AgentSummary, includeArchived: boolean) { return digest({ agentId: item.agentId, threadId: item.threadId, includeArchived }); }
  private contentVersion(row: MessageRow) { return `${this.generation}:${row.contentIdentity ?? ''}`; }
  private messageSlice(row: MessageRow, scope: string, offset = 0): MessageSlice {
    const next = nextMessageOffset(row.content, row.contentLength, offset);
    if (next === null) throw new HarnessError('CAPABILITY_DENIED', 'The agent transcript text is unavailable in this read model.');
    const version = this.contentVersion(row);
    return { id: row.id, threadId: row.threadId, role: row.role, createdAt: row.createdAt, runId: row.runId, content: row.content,
      contentOffset: offset, contentLength: row.contentLength,
      nextContentCursor: next < row.contentLength ? this.encode({ kind: 'content', scope, messageId: row.id, position: next, version }) : null };
  }
  history(input: HistoryQuery): HistoryPage {
    const query = historyQuerySchema.parse(input);
    this.recoverIfNeeded();
    const item = this.target(query.agentId, query.includeArchived), scope = this.historyScope(item, query.includeArchived);
    let before = Number.MAX_SAFE_INTEGER;
    if (query.cursor) { const cursor = this.decode(query.cursor, 'history', scope); before = Number(cursor.position); if (!Number.isSafeInteger(before) || before < 1) throw invalidCursor(); }
    this.assertValidRows('message', { threadId: item.threadId! });
    const rows = (this.stmt('historyMessages')
      .all(1, item.threadId!, item.threadId!, before, query.limit + 1) as unknown[]).map(checkedProjectionMessageRow);
    const selected = rows.slice(0, query.limit).reverse();
    return { authority: this.authority, agentId: item.agentId, threadId: item.threadId!, sequence: this.sequence,
      messages: selected.map(row => this.messageSlice(row, scope)),
      nextCursor: rows.length > query.limit ? this.encode({ kind: 'history', scope, position: selected[0].row, version: 1 }) : null };
  }
  content(input: ContentQuery): MessageSlice {
    const query = contentQuerySchema.parse(input);
    this.recoverIfNeeded();
    const item = this.target(query.agentId, query.includeArchived), scope = this.historyScope(item, query.includeArchived);
    const cursor = this.decode(query.cursor, 'content', scope);
    const offset = Number(cursor.position);
    if (!Number.isSafeInteger(offset) || offset < 1) throw invalidCursor();
    this.assertValidRows('message', { threadId: item.threadId! });
    const found = this.stmt('contentMessage')
      .get(offset + 1, cursor.messageId!, item.threadId!, item.threadId!);
    const row = found === undefined ? undefined : checkedProjectionMessageRow(found);
    if (!row || cursor.version !== this.contentVersion(row)) throw resync();
    return this.messageSlice(row, scope, offset);
  }
  updates(input: UpdatesQuery): InventoryUpdates {
    const query = updatesQuerySchema.parse(input), { after, scopeKey, visibleAgentIds, ...filters } = query, scope = this.scope(filters);
    if (scopeKey !== this.scopeKey(scope)) throw new HarnessError('INVALID_SCOPE', 'Update scope differs from the inventory scope');
    this.recoverIfNeeded();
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

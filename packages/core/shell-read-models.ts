import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {HarnessError, type Snapshot, type Thread, type LearningStatus, type RuntimeUsage} from '../contracts/index.ts';
import {getPreferences, preferencesSchema} from '../contracts/preferences.ts';
import {isConnectionProviderId} from '../contracts/connections.ts';
import type {ConnectionAccount} from '../contracts/accounts.ts';
import type {SkillSummary, SkillProposalSummary} from '../contracts/skills.ts';
import {shellResourceRowSchema,shellSettingsReadModelSchema,threadNavigationRevision} from '../contracts/shell-read-models.ts';
import type {SidebarSectionV1} from '../contracts/sidebar-sections.ts';
import type {DraftTransferReferences, NavigationPage, ShellPage, ShellResourceRow, ShellSettingsReadModel, ThreadNavigationRow} from '../contracts/shell-read-models.ts';
import {capabilityEnabled} from './capability-flags.ts';
import {digest, type Store} from '../storage/store.ts';

const preferences = z.object({...preferencesSchema.shape, keybindings: z.object(preferencesSchema.shape.keybindings.shape)});
const pageInput = z.strictObject({limit: z.number().int().min(1).max(100).default(50), cursor: z.string().max(2048).optional()});
const resourceInput = pageInput.extend({threadId: z.string().min(1).max(200).optional()});
const navInput = pageInput.extend({archived: z.boolean().default(false), text: z.string().trim().max(200).default('')});
type Owner = ThreadNavigationRow & Pick<Thread, 'sideParentId' | 'epoch'>;
type StoredSkillSummary = Omit<SkillSummary, 'enabled' | 'protected' | 'managed' | 'sourceThreadId' | 'sourceRunId' | 'migrationError'> & {
  enabled: unknown; protected: unknown; managed: unknown;
  sourceThreadId: string | null; sourceRunId: string | null; migrationError: string | null;
};
const invalidCursor = () => new HarnessError('INVALID_CURSOR', 'Reload this metadata list.');
const sqlJson = (path: string): string => `CASE WHEN json_valid(body)=1 THEN json_extract(body,'${path}') END`;
const sqlJsonType = (path: string): string => `CASE WHEN json_valid(body)=1 THEN json_type(body,'${path}') END`;
const known = <T extends object>(value: T, keys: readonly (keyof T)[]): T => Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]])) as T;
const objectRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const accountStamp = (value: string): string | null => {
  if (z.iso.datetime({offset: true}).max(64).safeParse(value).success) return value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(value + 'T00:00:00.000Z');
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
};
const taskStatuses = new Set(['ready', 'working', 'awaiting_input', 'stopped', 'interrupted', 'completed', 'failed']);
const supportedThread = (thread: Owner): Owner | null => {
  if (!objectRecord(thread) || typeof thread.id !== 'string' || typeof thread.title !== 'string' || typeof thread.createdAt !== 'string' || typeof thread.updatedAt !== 'string' || !taskStatuses.has(String(thread.status))) return null;
  const next = {...thread, projectName: typeof thread.projectName === 'string' ? thread.projectName : null, runId: typeof thread.runId === 'string' ? thread.runId : null};
  if (!objectRecord(next.presentation)) delete next.presentation;
  for (const key of ['projectId', 'parentThreadId', 'sideParentId', 'workspaceId', 'thinkingLevel'] as const) if (next[key] !== undefined && next[key] !== null && typeof next[key] !== 'string') delete next[key];
  if (next.modelId !== undefined && next.modelId !== null && typeof next.modelId !== 'string') next.modelId = null;
  if (next.kind !== undefined && !['main', 'side', 'delegate'].includes(String(next.kind))) delete next.kind;
  if (typeof next.epoch !== 'number') delete (next as Partial<Owner>).epoch;
  return next;
};

/** Metadata-only Personal read model. Fixed SQL fields keep bodies outside JS. */
export class ShellReadModels {
  private readonly secret = randomBytes(32);
  constructor(private readonly store: Store) {}
  private records<T>(kind: string, fields: string[], where = '', args: (string | number)[] = []): T[] {
    // Field lists and predicates are private constant call sites, never client input.
    const columns = fields.map(field => `'${field}',${sqlJson('$.'+field)}`).join(',');
    return (this.store.db.prepare(`SELECT json_object(${columns}) AS metadata FROM entities WHERE kind=? AND json_valid(body) ${where}`).all(kind, ...args) as {metadata: string}[]).map(row => JSON.parse(row.metadata) as T);
  }
  private owners() {
    const projects = new Map(this.records<{id: string; authority: {kind?: string} | null}>('workspaceProject', ['id', 'authority']).map(project => [project.id, project]));
    const all = this.records<Owner>('thread', ['id', 'title', 'projectId', 'projectName', 'createdAt', 'updatedAt', 'status', 'runId', 'kind', 'parentThreadId', 'sideParentId', 'presentation', 'workspaceId', 'epoch', 'modelId', 'thinkingLevel'], `AND ${sqlJson('$.id')}=id AND (thread_id IS NULL OR thread_id=id)`).map(supportedThread).filter((thread): thread is Owner => thread !== null);
    const byId = new Map(all.map(thread => [thread.id, thread]));
    const personal = (thread: Owner) => {
      const seen = new Set<string>(); let current: Owner | undefined = thread;
      while (current) {
        if (seen.has(current.id) || seen.size >= 8) return false; seen.add(current.id);
        const project = current.projectId ? projects.get(current.projectId) : undefined;
        if (project && project.authority?.kind !== 'local') return false;
        const parent = current.sideParentId ?? current.parentThreadId;
        if (!parent) return current.kind !== 'delegate' && current.kind !== 'side';
        current = byId.get(parent); if (!current) return false;
      }
      return false;
    };
    const archived = new Set((this.store.db.prepare("SELECT id FROM entities WHERE kind='archivedThread' AND body='true'").all() as {id: string}[]).map(row => row.id));
    return {all: all.filter(personal), archived};
  }
  private sidebarSections(): SidebarSectionV1[] | undefined {
    return capabilityEnabled('ui.sidebarSectionsV1')
      ? this.records<SidebarSectionV1>('sidebar_section', ['id', 'name', 'order', 'createdAt', 'updatedAt']).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      : undefined;
  }
  private sidebarSectionIds(): Set<string> | undefined {
    const sections = this.sidebarSections();
    return sections ? new Set(sections.map(section => section.id)) : undefined;
  }
  private row(thread: Owner, sectionIds?: Set<string>): ThreadNavigationRow {
    const {id, title, projectId, projectName, createdAt, updatedAt, status, runId, kind, parentThreadId, presentation, workspaceId, modelId, thinkingLevel} = thread;
    const sectionId = sectionIds && presentation && typeof presentation.sectionId === 'string' && sectionIds.has(presentation.sectionId) ? presentation.sectionId : undefined;
    return {id, title, projectName, createdAt, updatedAt, status, runId, modelId, thinkingLevel, ...(workspaceId ? {workspaceId} : {}), threadRevision: threadNavigationRevision(thread), ...(projectId ? {projectId} : {}), ...(kind ? {kind} : {}), ...(parentThreadId ? {parentThreadId} : {}), ...(presentation ? {presentation: {pinned: presentation.pinned === true, unread: presentation.unread === true, settled: presentation.settled === true, ...(typeof presentation.order === 'number' ? {order: presentation.order} : {}), ...(sectionId ? {sectionId} : {})}} : {})};
  }
  private page<T extends {id: string}>(rows: T[], query: z.infer<typeof pageInput>, scope: unknown): ShellPage<T> {
    const scopeKey = digest(scope), membership = digest(rows.map(row => row.id)); let index = 0;
    if (query.cursor) {
      const [payload, signature, extra] = query.cursor.split('.');
      if (!payload || extra || !/^[\w-]+$/.test(payload) || !/^[\w-]{43}$/.test(signature ?? '')) throw invalidCursor();
      const expected = createHmac('sha256', this.secret).update(payload).digest(), supplied = Buffer.from(signature, 'base64url');
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw invalidCursor();
      let value: {scope: string; membership: string; after: string};
      try {value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));} catch {throw invalidCursor();}
      if (value.scope !== scopeKey || value.membership !== membership || (index = rows.findIndex(row => row.id === value.after) + 1) < 1) throw invalidCursor();
    }
    const items = rows.slice(index, index + query.limit); let nextCursor: string | null = null;
    if (index + items.length < rows.length) {
      const payload = Buffer.from(JSON.stringify({scope: scopeKey, membership, after: items.at(-1)!.id})).toString('base64url');
      nextCursor = payload + '.' + createHmac('sha256', this.secret).update(payload).digest('base64url');
    }
    return {sequence: this.store.sequence, total: rows.length, items, nextCursor};
  }
  navigation(input: unknown): NavigationPage {
    const query = navInput.parse(input), {all, archived} = this.owners(), text = query.text.toLowerCase();
    const sections = this.sidebarSections();
    const sectionIds = sections && new Set(sections.map(section => section.id));
    const rows = all.filter(thread => !thread.sideParentId && thread.kind !== 'side' && archived.has(thread.id) === query.archived && (!text || (thread.title + ' ' + (thread.projectName ?? '')).toLowerCase().includes(text))).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).map(thread => this.row(thread, sectionIds ?? undefined));
    const stats = {pinned: 0, working: 0, waiting: 0, settled: 0, minOrder: 0, maxOrder: 0};
    for (const row of rows) {
      const presentation = row.presentation, order = presentation?.order ?? 0;
      if (presentation?.pinned) stats.pinned++;
      if (row.runId || row.status === 'working') stats.working++;
      if (row.status === 'awaiting_input') stats.waiting++;
      if (presentation?.settled) stats.settled++;
      stats.minOrder = Math.min(stats.minOrder, order);
      stats.maxOrder = Math.max(stats.maxOrder, order);
    }
    return {...this.page(rows, query, {kind: 'navigation', archived: query.archived, text}), order: 'created-desc', stats, ...(sections ? {sections} : {})};
  }
  navigationItem(id: string): ThreadNavigationRow {
    const {all, archived} = this.owners();
    const row = all.find(thread => thread.id === id && !archived.has(id) && !thread.sideParentId && thread.kind !== 'side');
    if (!row) throw new HarnessError('NOT_FOUND', 'Conversation metadata is unavailable.');
    return this.row(row, this.sidebarSectionIds());
  }
  archive(input: unknown = {}): ShellPage<ThreadNavigationRow> {
    const query = pageInput.parse(input), {all, archived} = this.owners();
    const sectionIds = this.sidebarSectionIds();
    const rows = all.filter(thread => archived.has(thread.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).map(thread => this.row(thread, sectionIds));
    return this.page(rows, query, {kind: 'archive'});
  }
  private visibleIds() {const {all, archived} = this.owners(); return all.filter(thread => !archived.has(thread.id)).map(thread => thread.id);}
  private visibleWhere() {return "AND (thread_id IS NULL OR thread_id IN (SELECT value FROM json_each(?)))";}
  resources(input: unknown = {}): ShellPage<ShellResourceRow> {
    return this.resourcePage(resourceInput.parse(input), this.visibleIds());
  }
  private resourcePage(query: z.infer<typeof resourceInput>, visibleIds: string[]): ShellPage<ShellResourceRow> {
    const id = query.threadId, scope = {kind: 'resources', threadId: id ?? null};
    if (id !== undefined && !visibleIds.includes(id)) return this.page([], query, scope);
    const where = id === undefined ? this.visibleWhere() : 'AND thread_id=?';
    const rows = this.records<ShellResourceRow>('resource', ['id', 'threadId', 'kind', 'label', 'writable', 'path'], where + ` AND thread_id=${sqlJson('$.threadId')} AND id=${sqlJson('$.id')}`, [id ?? JSON.stringify(visibleIds)]).flatMap(row => {const parsed = shellResourceRowSchema.safeParse({...row, writable: Boolean(row.writable)}); return parsed.success ? [parsed.data] : [];}).sort((a, b) => a.id.localeCompare(b.id));
    return this.page(rows, query, scope);
  }
  settings(): ShellSettingsReadModel {
    const {all, archived} = this.owners(), visible = all.filter(thread => !archived.has(thread.id)), ids = visible.map(thread => thread.id), where = this.visibleWhere();
    const count = (kind: string, extra = '') => Number((this.store.db.prepare('SELECT COUNT(*) AS n FROM entities WHERE kind=? AND json_valid(body) ' + where + extra).get(kind, JSON.stringify(ids)) as {n: number}).n);
    const stored = this.store.get<Snapshot['settings']>('settings', 'global') ?? {theme: 'dark', modelId: null};
    const settings: Snapshot['settings'] = {theme: stored.theme === 'light' || stored.theme === 'system' ? stored.theme : 'dark', modelId: typeof stored.modelId === 'string' ? stored.modelId : null, selectedAccounts: Object.fromEntries(Object.entries(stored.selectedAccounts ?? {}).filter(([key, value]) => isConnectionProviderId(key) && (value === null || typeof value === 'string'))), preferences: preferences.parse(getPreferences(stored))};
    const accountSchema = shellSettingsReadModelSchema.shape.accounts.element;
    const accounts = this.records<ConnectionAccount>('account', ['id', 'providerId', 'label', 'enabled', 'createdAt', 'updatedAt']).flatMap(row => {const createdAt = accountStamp(row.createdAt), updatedAt = accountStamp(row.updatedAt);if (!createdAt || !updatedAt) return []; const parsed = accountSchema.safeParse({...row, createdAt, updatedAt, enabled: Boolean(row.enabled)}); return parsed.success ? [parsed.data] : [];});
    const skillSchema = shellSettingsReadModelSchema.shape.skills.element, proposalSchema = shellSettingsReadModelSchema.shape.skillProposals.element, learningSchema = shellSettingsReadModelSchema.shape.learning;
    const skills = this.records<StoredSkillSummary>('skill', ['name', 'description', 'category', 'revision', 'state', 'enabled', 'protected', 'origin', 'managed', 'author', 'sourceThreadId', 'sourceRunId', 'createdAt', 'updatedAt', 'lastUsedAt', 'useCount', 'patchCount', 'migrationError']).flatMap(({enabled, protected: protectedFlag, managed, sourceThreadId, sourceRunId, migrationError, ...skill}) => {
      const usage = this.store.get<{count: number; lastUsedAt: string}>('skillUsage', skill.name);
      const candidate = {...skill, enabled: Boolean(enabled), protected: Boolean(protectedFlag), managed: Boolean(managed), ...(sourceThreadId === null ? {} : {sourceThreadId}), ...(sourceRunId === null ? {} : {sourceRunId}), ...(migrationError === null ? {} : {migrationError}), useCount: usage?.count ?? (Number.isSafeInteger(skill.useCount) && skill.useCount >= 0 ? skill.useCount : 0), lastUsedAt: usage?.lastUsedAt ?? (typeof skill.lastUsedAt === 'string' ? skill.lastUsedAt : null)};
      const parsed = skillSchema.safeParse(candidate);
      return parsed.success ? [parsed.data] : [];
    });
    const skillProposals = this.records<SkillProposalSummary>('skillProposal', ['id', 'createdAt', 'status', 'actor', 'targets'], `AND ${sqlJson('$.status')}='pending'`).flatMap(proposal => {
      const parsed = proposalSchema.safeParse({...proposal, actor: known(proposal.actor, ['kind', 'threadId', 'runId', 'evidence'])});
      return parsed.success ? [parsed.data] : [];
    });
    const [storedLearning] = this.records<LearningStatus>('learningStatus', ['supported', 'status', 'lastReview', 'lastCuratedAt'], 'AND id=?', ['global']);
    const learning = storedLearning ? {...storedLearning, supported: Boolean(storedLearning.supported)} : undefined;
    if (learning?.lastCuratedAt === null) delete learning.lastCuratedAt;
    if (learning?.lastReview) {
      learning.lastReview = known(learning.lastReview, ['sourceThreadId', 'sourceRunId', 'modelId', 'accountId', 'status', 'startedAt', 'finishedAt', 'toolCalls', 'inputBytes', 'appliedChanges', 'usage', 'error', 'cleanupConfirmed', 'engine', 'summary']);
      if (learning.lastReview.usage) {
        const usage = known<Partial<RuntimeUsage>>(learning.lastReview.usage, ['contextTokens', 'contextWindow', 'inputTokens', 'outputTokens', 'cost', 'activity', 'sessionPercent', 'weeklyPercent', 'contextBreakdown']);
        if (usage.contextBreakdown) {
          if (Array.isArray(usage.contextBreakdown)) usage.contextBreakdown = usage.contextBreakdown.filter(objectRecord).map(item => known(item, ['label', 'tokens'])).filter(item => typeof item.label === 'string' && typeof item.tokens === 'number');
          else delete usage.contextBreakdown;
        }
        learning.lastReview.usage = usage;
      }
    }
    const parsedLearning = learningSchema.safeParse(learning ?? {supported: false, status: 'idle', lastReview: null});
    const canonicalLearning = parsedLearning.success ? parsedLearning.data : {supported: false, status: 'idle' as const, lastReview: null};
    const projectMap = new Map(visible.filter(thread => thread.projectId).map(thread => [thread.projectId!, {id: thread.projectId!, name: thread.projectName ?? 'Project'}]));
    const resourcePage = this.resourcePage({limit: 100}, ids);
    return {sequence: this.store.sequence, settings, accounts, skills, skillProposals, learning: canonicalLearning, projects: [...projectMap.values()], resources: resourcePage.items, resourcePage: {total: resourcePage.total, nextCursor: resourcePage.nextCursor}, counts: {threads: visible.length, archivedThreads: all.filter(thread => archived.has(thread.id)).length, artifacts: count('artifact'), resources: resourcePage.total, uncertainOperations: count('operation', ` AND ${sqlJson('$.status')}='unknown'`)}};
  }
  draftReferences(keys: string[]): DraftTransferReferences {
    const visible = new Set(this.visibleIds()), references: DraftTransferReferences = {threads: [], skills: [], userStates: [], requests: []};
    for (const key of new Set(keys)) {
      if (key.startsWith('draft:') || key.startsWith('thinking:')) {const id = key.slice(key.indexOf(':') + 1); if (visible.has(id)) references.threads.push({id});}
      else if (key.startsWith('skill-draft:')) {const [skill] = this.records<{name: string; revision: number}>('skill', ['name', 'revision'], 'AND id=?', [key.slice(12)]); if (skill) references.skills.push(skill);}
      else if (key.startsWith('state:')) {const [state] = this.records<{id: string; revision: number; threadId: string}>('userState', ['id', 'revision', 'threadId'], `AND id=? AND thread_id=${sqlJson('$.threadId')} AND id=${sqlJson('$.id')}`, [key.slice(6)]); if (state && visible.has(state.threadId)) references.userStates.push({id: state.id, revision: state.revision});}
      else if (key.startsWith('request:')) {const index = key.lastIndexOf(':'), id = key.slice(8, index), suffix = key.slice(index + 1); const [request] = this.records<{id: string; threadId: string; revision: number; responseSchema: Record<string, unknown>}>('request', ['id', 'threadId', 'revision', 'responseSchema'], `AND id=? AND thread_id=${sqlJson('$.threadId')} AND id=${sqlJson('$.id')}`, [id]); if (request && visible.has(request.threadId)) {const presence = this.store.db.prepare(`SELECT ${sqlJsonType('$.presentation')} AS p FROM entities WHERE kind='request' AND id=? AND json_valid(body)`).get(id) as {p: string | null}; const planning = presence.p === 'object'; if (suffix === (planning ? 'planning' : String(request.revision))) references.requests.push({id, revision: request.revision, ...(planning ? {presentation: true} : {}), responseSchema: request.responseSchema});}}
    }
    // Export's signature guard must inspect every visible thread, even one without a draft key.
    references.threads = [...visible].map(id => ({id}));
    return references;
  }
}

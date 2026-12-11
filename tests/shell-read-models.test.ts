import {expect, it, vi} from 'vitest';
import type {RuntimeAdapter, Thread} from '../packages/contracts/index.ts';
import {serverTestApp} from './fixtures/server-test-app.ts';
import {draftTransferReferencesSchema, shellNavigationPageSchema, shellSettingsReadModelSchema, threadNavigationRowSchema} from '../packages/contracts/shell-read-models.ts';

async function fixture() {
  const runtime: RuntimeAdapter = {configure() {}, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {}};
  const { store, service, app, headers } = await serverTestApp('shell-metadata-', { runtime, removeRoot: 'guarded', port: 4317, beforeBuild({ store }) {
    store.internal('fixture', null, () => {
      const thread: Thread = {id: 'empty', title: 'Empty draft', projectName: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-06T00:00:00Z', status: 'ready', epoch: 0, runId: null, modelId: null, sessionPath: 'DO_NOT_PUBLISH_SESSION'};
      for (const [id, title] of [['empty', 'Empty draft'], ['second', 'Second task'], ['archived', 'Archived task'], ['company', 'Company private task']]) store.put('thread', id, id, {...thread, id, title, ...(id === 'company' ? {projectId: 'company-project'} : {}), privateUnknown: 'NEVER_PUBLISH'});
      store.put('workspaceProject', 'company-project', null, {id: 'company-project', authority: {kind: 'plugin', pluginId: 'company'}, name: 'Private namespace'});
      store.put('archivedThread', 'archived', 'archived', true);
      store.put('settings', 'global', null, {theme: 'light', modelId: 'test/model', secret: 'NEVER_PUBLISH', selectedAccounts: {openai: null, unknownCredential: 'NEVER_PUBLISH'}, preferences: {density: 'compact', unknownCredential: 'NEVER_PUBLISH'}});
      store.put('account', 'local-account', null, {id: 'local-account', providerId: 'openai', label: 'Personal subscription', enabled: true, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', credential: 'NEVER_PUBLISH'});
      store.put('resource', 'grant', 'empty', {id: 'grant', threadId: 'empty', kind: 'file', path: 'C:/granted/example.txt', label: 'Granted example', writable: false, createdAt: '', secret: 'NEVER_PUBLISH'});
      store.put('operation', 'uncertain', 'empty', {id: 'uncertain', status: 'unknown', args: {content: 'SOURCE_BODY_NEVER_PUBLISH'}});
      for (const kind of ['message', 'artifact', 'data', 'dataVersion', 'userState']) store.put(kind, kind + '-private', 'empty', {id: kind + '-private', threadId: 'empty', revision: 3, bindings: {}, content: 'SOURCE_BODY_NEVER_PUBLISH'.repeat(10000), values: {secret: 'SOURCE_BODY_NEVER_PUBLISH'}});
      store.put('request', 'decision', 'empty', {id: 'decision', threadId: 'empty', revision: 2, basis: [], status: 'accepted', presentation: {options: [{label: 'Private option body'}]}, responseSchema: {type: 'string'}, prompt: 'SOURCE_BODY_NEVER_PUBLISH', response: 'SOURCE_BODY_NEVER_PUBLISH'});
    });
  }});
  const snapshot = vi.spyOn(store, 'snapshot').mockImplementation(() => {throw Error('Full snapshot prohibited');});
  return {store, service, app, headers, snapshot};
}

it('pages real Personal navigation including empty drafts without session paths, source bodies or Company records', async () => {
  const f = await fixture();
  const page = await f.app.inject({url: '/api/shell/navigation?limit=1', headers: f.headers});
  expect(page.statusCode).toBe(200); expect(page.headers['cache-control']).toBe('no-store'); expect(shellNavigationPageSchema.safeParse(page.json()).success).toBe(true);
  expect(page.json()).toMatchObject({total: 2, items: [{id: 'second', title: 'Second task'}]});
  const next = await f.app.inject({url: '/api/shell/navigation?limit=1&cursor=' + encodeURIComponent(page.json().nextCursor), headers: f.headers});
  expect(next.json()).toMatchObject({items: [{id: 'empty', title: 'Empty draft'}], nextCursor: null});
  const archived = await f.app.inject({url: '/api/shell/navigation?archived=true', headers: f.headers});
  expect(archived.json()).toMatchObject({total: 1, items: [{id: 'archived'}]});
  for (const body of [page.body, next.body, archived.body]) expect(body).not.toMatch(/NEVER_PUBLISH|DO_NOT_PUBLISH_SESSION|SOURCE_BODY|Company private/);
  expect(f.snapshot).not.toHaveBeenCalled();
});

it('reads actual Settings metadata and diagnostic counts while withholding transcripts, operations, artifact state and unknown fields', async () => {
  const f = await fixture(), response = await f.app.inject({url: '/api/shell/settings', headers: f.headers});
  expect(response.statusCode).toBe(200); expect(shellSettingsReadModelSchema.safeParse(response.json()).success).toBe(true);
  expect(response.json()).toMatchObject({settings: {theme: 'light', modelId: 'test/model', preferences: {density: 'compact'}}, accounts: [{id: 'local-account', label: 'Personal subscription'}], resources: [{id: 'grant', path: 'C:/granted/example.txt'}], counts: {threads: 2, archivedThreads: 1, artifacts: 1, resources: 1, uncertainOperations: 1}});
  expect(response.body).not.toMatch(/NEVER_PUBLISH|SOURCE_BODY|DO_NOT_PUBLISH_SESSION|Private option body|Company private/);
  for (const field of ['messages', 'artifacts', 'operations', 'data', 'requests', 'userStates']) expect(response.json()).not.toHaveProperty(field);
  expect(f.snapshot).not.toHaveBeenCalled(); expect(response.headers['cache-control']).toBe('no-store');
});

it('canonicalizes legacy date-only account timestamps and filters invalid account rows', async () => {
  const f = await fixture();
  f.store.internal('account.fixture', null, () => {
    f.store.put('account', '11111111-1111-4111-8111-111111111111', null, {id: '11111111-1111-4111-8111-111111111111', providerId: 'openai', label: 'Legacy date account', enabled: true, createdAt: '2026-11-15', updatedAt: '2026-11-15'});
    f.store.put('account', '22222222-2222-4222-8222-222222222222', null, {id: '22222222-2222-4222-8222-222222222222', providerId: 'openai', label: 'Invalid date account', enabled: true, createdAt: 'not-a-date', updatedAt: '2026-11-15'});
  });
  const response = await f.app.inject({url: '/api/shell/settings', headers: f.headers});
  expect(response.statusCode).toBe(200);
  expect(shellSettingsReadModelSchema.safeParse(response.json()).success).toBe(true);
  const accounts = response.json().accounts;
  expect(accounts.find((row: {id: string}) => row.id === '11111111-1111-4111-8111-111111111111')).toMatchObject({createdAt: '2026-11-15T00:00:00.000Z', updatedAt: '2026-11-15T00:00:00.000Z'});
  expect(accounts.some((row: {id: string}) => row.id === '22222222-2222-4222-8222-222222222222')).toBe(false);
});

it('canonicalizes a valid unused skill and filters malformed proposal rows without hiding valid metadata', async () => {
  const f = await fixture();
  f.store.internal('skill-filter.fixture', null, () => {
    f.store.put('skill', 'unused-skill', null, {name: 'unused-skill', description: 'Never used', category: 'general', revision: 1, state: 'active', enabled: true, protected: false, origin: 'user', managed: false, author: 'user', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', patchCount: 0});
    f.store.put('skillProposal', 'malformed-proposal', null, {id: 'malformed-proposal', createdAt: '', status: 'pending', targets: ['read-case'], actor: {kind: 'agent', threadId: 'empty'}});
    f.store.put('skillProposal', 'valid-proposal', null, {id: 'valid-proposal', createdAt: '2026-11-06T00:00:00Z', status: 'pending', targets: ['read-case'], actor: {kind: 'agent', threadId: 'empty'}});
  });
  const response = await f.app.inject({url: '/api/shell/settings', headers: f.headers});
  expect(response.statusCode).toBe(200);
  expect(shellSettingsReadModelSchema.safeParse(response.json()).success).toBe(true);
  expect(response.json().skills.find((item: {name: string}) => item.name === 'unused-skill')).toMatchObject({useCount: 0, lastUsedAt: null});
  expect(response.json().skillProposals.map((item: {id: string}) => item.id)).toEqual(['valid-proposal']);
});

it('projects upstream Hermes skill rows with ISO offsets and absent optional metadata canonically', async () => {
  const f = await fixture();
  f.store.internal('skill.fixture', null, () => f.store.put('skill', 'upstream-skill', null, {
    name: 'upstream-skill', description: 'Original Hermes row', category: 'general', revision: 2,
    state: 'active', enabled: true, protected: false, origin: 'user', managed: false, author: 'user',
    createdAt: '2000-01-01T00:00:00+00:00', updatedAt: '2000-01-02T00:00:00+00:00',
    lastUsedAt: '2000-01-03T00:00:00+00:00', useCount: 4, patchCount: 1,
  }));
  const response = await f.app.inject({url: '/api/shell/settings', headers: f.headers});
  expect(response.statusCode).toBe(200);
  expect(shellSettingsReadModelSchema.safeParse(response.json()).success).toBe(true);
  const skill = response.json().skills.find((item: {name: string}) => item.name === 'upstream-skill');
  expect(skill).toMatchObject({createdAt: '2000-01-01T00:00:00+00:00', updatedAt: '2000-01-02T00:00:00+00:00', lastUsedAt: '2000-01-03T00:00:00+00:00'});
  for (const field of ['sourceThreadId', 'sourceRunId', 'migrationError']) expect(skill).not.toHaveProperty(field);
});

it('does not trust contradictory SQL custody in archived or global metadata read models', async () => {
  const f = await fixture();
  f.store.internal('foreign-custody.fixture', null, () => {
    f.store.put('archivedThread', 'second', 'foreign-thread', true);
    f.store.put('account', 'foreign-account', 'foreign-thread', {id: 'foreign-account', providerId: 'openai', label: 'Foreign account', enabled: true, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z'});
    f.store.put('skill', 'foreign-skill', 'foreign-thread', {name: 'foreign-skill', description: 'Foreign skill', category: 'general', revision: 1, state: 'active', enabled: true, protected: false, origin: 'user', managed: false, author: 'user', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', patchCount: 0});
    f.store.put('skill', 'custody-skill', null, {name: 'custody-skill', description: 'Canonical skill', category: 'general', revision: 1, state: 'active', enabled: true, protected: false, origin: 'user', managed: false, author: 'user', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', useCount: 1, patchCount: 0});
    f.store.put('skillUsage', 'custody-skill', 'foreign-thread', {count: 99, lastUsedAt: '2026-11-06T00:00:00Z'});
    f.store.put('skillProposal', 'foreign-proposal', 'foreign-thread', {id: 'foreign-proposal', createdAt: '2026-11-06T00:00:00Z', status: 'pending', targets: ['read-case'], actor: {kind: 'agent', threadId: 'empty'}});
    f.store.put('learningStatus', 'global', 'foreign-thread', {supported: true, status: 'idle', lastReview: null});
    const base = f.store.get<Thread>('thread', 'empty')!;
    f.store.put('workspaceProject', 'foreign-project', 'foreign-thread', {id: 'foreign-project', authority: {kind: 'plugin', pluginId: 'foreign'}, name: 'Foreign project'});
    f.store.put('thread', 'foreign-project-thread', 'foreign-project-thread', {...base, id: 'foreign-project-thread', title: 'Foreign project task', projectId: 'foreign-project'});
  });
  f.store.db.prepare('UPDATE entities SET thread_id=? WHERE kind=? AND id=?').run('foreign-thread', 'settings', 'global');

  const navigation = await f.app.inject({url: '/api/shell/navigation', headers: f.headers});
  expect(navigation.json().items.map((item: {id: string}) => item.id)).not.toContain('second');
  expect(navigation.json().items.map((item: {id: string}) => item.id)).not.toContain('foreign-project-thread');
  const archive = await f.app.inject({url: '/api/shell/archive', headers: f.headers});
  expect(archive.json().items.map((item: {id: string}) => item.id)).toContain('second');

  const settings = await f.app.inject({url: '/api/shell/settings', headers: f.headers});
  expect(settings.statusCode).toBe(200); expect(shellSettingsReadModelSchema.safeParse(settings.json()).success).toBe(true);
  expect(settings.json().settings).toMatchObject({theme: 'dark', modelId: null});
  expect(settings.json().accounts.some((row: {id: string}) => row.id === 'foreign-account')).toBe(false);
  expect(settings.json().skills.some((row: {name: string}) => row.name === 'foreign-skill')).toBe(false);
  expect(settings.json().skills.find((row: {name: string}) => row.name === 'custody-skill')).toMatchObject({useCount: 1});
  expect(settings.json().skillProposals.some((row: {id: string}) => row.id === 'foreign-proposal')).toBe(false);
  expect(settings.json().learning).toMatchObject({supported: false, status: 'idle'});

  const references = await f.app.inject({method: 'POST', url: '/api/shell/draft-references', headers: f.headers, payload: {keys: ['skill-draft:foreign-skill']}});
  expect(references.statusCode).toBe(200); expect(references.json().skills).toEqual([]);
});

it('reads only the selected draft identity/revision/schema references without losing valid transfer checks', async () => {
  const f = await fixture(), response = await f.app.inject({method: 'POST', url: '/api/shell/draft-references', headers: f.headers, payload: {keys: ['draft:empty', 'state:userState-private', 'request:decision:planning', 'draft:company']}});
  expect(response.statusCode).toBe(200); expect(draftTransferReferencesSchema.safeParse(response.json()).success).toBe(true);
  expect(response.json()).toMatchObject({threads: [{id: 'empty'}, {id: 'second'}], userStates: [{id: 'userState-private', revision: 3}], requests: [{id: 'decision', revision: 2, presentation: true, responseSchema: {type: 'string'}}]});
  expect(response.body).not.toMatch(/SOURCE_BODY|Private option body|company/);
  expect(f.snapshot).not.toHaveBeenCalled();
});

it('keeps compact reads protected and rejects malformed cursor/scope or oversized reference queries without writes', async () => {
  const f = await fixture(), sequence = f.store.sequence;
  expect((await f.app.inject({url: '/api/shell/settings', headers: {host: f.headers.host}})).statusCode).toBe(401);
  expect((await f.app.inject({url: '/api/shell/navigation', headers: {...f.headers, origin: 'https://foreign.invalid'}})).statusCode).toBe(403);
  for (const query of ['limit=101', 'authority=company', 'cursor=forged']) expect((await f.app.inject({url: '/api/shell/navigation?' + query, headers: f.headers})).statusCode).toBe(400);
  expect((await f.app.inject({method: 'POST', url: '/api/shell/draft-references', headers: {...f.headers, 'x-harness-csrf': ''}, payload: {keys: []}})).statusCode).toBe(403);
  expect((await f.app.inject({method: 'POST', url: '/api/shell/draft-references', headers: f.headers, payload: {keys: Array.from({length: 501}, (_, i) => 'draft:' + i)}})).statusCode).toBe(400);
  expect(f.store.sequence).toBe(sequence);
});

it('reports complete navigation bounds across pages and preserves a cursor during progress-only updates', async () => {
  const f = await fixture();
  f.store.internal('navigation.fixture', 'empty', () => {
    const base = f.store.get<Thread>('thread', 'empty')!;
    for (let i = 0; i < 125; i++) {const id = 'paged-' + String(i).padStart(3, '0'); f.store.put('thread', id, id, {...base, id, title: 'Paged ' + i, presentation: {pinned: true, order: i - 62}});}
  });
  const ids: string[] = [], first = (await f.app.inject({url: '/api/shell/navigation?limit=50', headers: f.headers})).json();
  expect(first).toMatchObject({total: 127, stats: {pinned: 125, minOrder: -62, maxOrder: 62}});
  ids.push(...first.items.map((item: {id: string}) => item.id));
  f.store.internal('runtime.progress', 'empty', () => {const thread = f.store.get<Thread>('thread', 'empty')!; f.store.put('thread', thread.id, thread.id, {...thread, updatedAt: '2026-11-07T00:00:00Z'});});
  let cursor = first.nextCursor;
  while (cursor) {
    const page = await f.app.inject({url: '/api/shell/navigation?limit=50&cursor=' + encodeURIComponent(cursor), headers: f.headers});
    expect(page.statusCode).toBe(200); ids.push(...page.json().items.map((item: {id: string}) => item.id)); cursor = page.json().nextCursor;
  }
  expect(new Set(ids).size).toBe(127); expect(ids).toContain('empty');
  const exact = await f.app.inject({url: '/api/shell/navigation/empty', headers: f.headers});
  expect(threadNavigationRowSchema.safeParse(exact.json()).success).toBe(true); expect(exact.json()).toMatchObject({id: 'empty', updatedAt: '2026-11-07T00:00:00Z'});
});

it('does not admit a draft reference whose JSON owner disagrees with the canonical stored owner', async () => {
  const f = await fixture();
  f.store.internal('custody.fixture', null, () => {
    f.store.put('userState', 'foreign-state', 'company', {id: 'foreign-state', threadId: 'empty', revision: 9, values: {secret: 'Private'}});
    f.store.put('request', 'foreign-request', 'company', {id: 'foreign-request', threadId: 'empty', revision: 9, responseSchema: {const: 'FOREIGN_SCHEMA'}});
  });
  const response = await f.app.inject({method: 'POST', url: '/api/shell/draft-references', headers: f.headers, payload: {keys: ['state:foreign-state', 'request:foreign-request:9']}});
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({userStates: [], requests: []});
  expect(response.body).not.toContain('FOREIGN_SCHEMA');
});

it('isolates malformed metadata JSON without changing valid shell projections', async () => {
  const f = await fixture();
  f.store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('thread', 'corrupt-thread', 'corrupt-thread', '{malformed');
  f.store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('resource', 'corrupt-resource', 'empty', '{malformed');
  f.store.db.prepare('INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?)').run('request', 'corrupt-request', 'empty', '{malformed');
  const navigation = await f.app.inject({url: '/api/shell/navigation', headers: f.headers});
  expect(navigation.statusCode).toBe(200); expect(navigation.json()).toMatchObject({total: 2});
  const settings = await f.app.inject({url: '/api/shell/settings', headers: f.headers});
  expect(settings.statusCode).toBe(200); expect(settings.json()).toMatchObject({counts: {threads: 2, resources: 1}});
  const references = await f.app.inject({method: 'POST', url: '/api/shell/draft-references', headers: f.headers, payload: {keys: ['request:corrupt-request:0']}});
  expect(references.statusCode).toBe(200); expect(references.json().requests).toEqual([]);
});

it('withholds unknown nested learning and usage fields while keeping reported review metadata', async () => {
  const f = await fixture();
  f.store.internal('learning.fixture', null, () => f.store.put('learningStatus', 'global', null, {supported: true, status: 'idle', lastReview: {sourceThreadId: 'empty', sourceRunId: 'run', modelId: 'test/model', accountId: null, status: 'completed', startedAt: '2026-11-06T00:00:00Z', toolCalls: 1, inputBytes: 4, appliedChanges: 0, rawPrompt: 'NESTED_LEARNING_PRIVATE', usage: {inputTokens: 12, cacheReadTokens: 7, cacheWriteTokens: 2, rawPrompt: 'NESTED_USAGE_PRIVATE'}}}));
  const response = await f.app.inject({url: '/api/shell/settings', headers: f.headers});
  expect(response.statusCode).toBe(200);
  expect(response.json().learning.lastReview).toMatchObject({status: 'completed', toolCalls: 1, usage: {inputTokens: 12, cacheReadTokens: 7, cacheWriteTokens: 2}});
  expect(response.body).not.toMatch(/NESTED_LEARNING_PRIVATE|NESTED_USAGE_PRIVATE/);
  expect(f.store.get<{lastReview: {rawPrompt: string}}>('learningStatus', 'global')!.lastReview.rawPrompt).toBe('NESTED_LEARNING_PRIVATE');
});

it('withholds unknown retained proposal actor fields without reading proposal operations', async () => {
  const f = await fixture();
  f.store.internal('proposal.fixture', null, () => f.store.put('skillProposal', 'proposal', null, {id: 'proposal', createdAt: '2026-11-06T00:00:00Z', status: 'pending', targets: ['read-case'], actor: {kind: 'agent', threadId: 'empty', credential: 'NESTED_ACTOR_PRIVATE'}, operations: [{content: 'PROPOSAL_BODY_PRIVATE'}]}));
  const response = await f.app.inject({url: '/api/shell/settings', headers: f.headers});
  expect(response.statusCode).toBe(200);
  expect(response.json().skillProposals).toMatchObject([{id: 'proposal', actor: {kind: 'agent', threadId: 'empty'}}]);
  expect(response.body).not.toMatch(/NESTED_ACTOR_PRIVATE|PROPOSAL_BODY_PRIVATE/);
});

it('does not turn a stale selected archived ID into an active navigation row', async () => {
  const f = await fixture();
  expect((await f.app.inject({url: '/api/shell/navigation/archived', headers: f.headers})).statusCode).toBe(404);
  const archive = await f.app.inject({url: '/api/shell/navigation?archived=true', headers: f.headers});
  expect(archive.json()).toMatchObject({items: [{id: 'archived'}]});
});

it('pages a separate complete Personal archive including side conversations without changing navigation', async () => {
  const f = await fixture();
  f.store.internal('archive.fixture', null, () => {
    const base = f.store.get<Thread>('thread', 'empty')!;
    for (const [id, sideParentId] of [['side-archive', 'empty'], ['private-side', 'company']] as const) {
      f.store.put('thread', id, id, {...base, id, title: id, kind: 'side', sideParentId});
      f.store.put('archivedThread', id, id, true);
    }
  });
  const first = await f.app.inject({url: '/api/shell/archive?limit=1', headers: f.headers});
  expect(first.statusCode).toBe(200);
  expect(first.json()).toMatchObject({total: 2, items: [{id: 'side-archive'}]});
  const next = await f.app.inject({url: '/api/shell/archive?limit=1&cursor=' + encodeURIComponent(first.json().nextCursor), headers: f.headers});
  expect(next.json()).toMatchObject({total: 2, items: [{id: 'archived'}], nextCursor: null});
  const navigation = await f.app.inject({url: '/api/shell/navigation?archived=true', headers: f.headers});
  expect(navigation.json()).toMatchObject({total: 1, items: [{id: 'archived'}]});
  expect((await f.app.inject({url: '/api/shell/settings', headers: f.headers})).json().counts.archivedThreads).toBe(2);
  expect(first.body + next.body).not.toMatch(/private-side|NEVER_PUBLISH|DO_NOT_PUBLISH_SESSION|SOURCE_BODY/);
  expect((await f.app.inject({url: '/api/shell/archive', headers: {host: f.headers.host}})).statusCode).toBe(401);
  expect((await f.app.inject({url: '/api/shell/archive?authority=company', headers: f.headers})).statusCode).toBe(400);
  expect((await f.app.inject({url: '/api/shell/navigation?archived=true&cursor=' + encodeURIComponent(first.json().nextCursor), headers: f.headers})).statusCode).toBe(400);
  expect(f.snapshot).not.toHaveBeenCalled();
});

it('keeps valid shell rows usable when stored projections contain legacy or malformed records', async () => {
 const f = await fixture();
 f.store.internal('malformed.fixture', null, () => {
  const base = f.store.get<Thread>('thread', 'empty')!;
  const legacy = {id: 'legacy-valid', title: 'Legacy valid', projectName: null, createdAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-02T00:00:00Z', status: 'ready', runId: null, sessionPath: null} as Thread;
  f.store.put('thread', 'legacy-valid', 'legacy-valid', legacy);
  f.store.put('thread', 'incomplete', 'incomplete', {id: 'incomplete', title: 'Incomplete legacy row', status: 'ready'});
  f.store.put('thread', 'bad-presentation', 'bad-presentation', {...base, id: 'bad-presentation', title: 'Bad presentation', presentation: 'malformed'});
  f.store.put('archivedThread', 'legacy-valid', 'legacy-valid', true);
  f.store.put('learningStatus', 'global', null, {supported: true, status: 'idle', lastReview: {status: 'completed', usage: {inputTokens: 12, contextBreakdown: {bad: true}}}});
 });
 const navigation = await f.app.inject({url: '/api/shell/navigation', headers: f.headers});
 expect(navigation.statusCode).toBe(200);
 expect(navigation.json()).toMatchObject({total: 3});
 expect(navigation.json().items.map((item: {id: string}) => item.id)).toEqual(expect.arrayContaining(['second', 'empty', 'bad-presentation']));
 expect(navigation.body).not.toContain('incomplete');
 const archive = await f.app.inject({url: '/api/shell/archive', headers: f.headers});
 expect(archive.statusCode).toBe(200); expect(archive.json()).toMatchObject({total: 2}); expect(archive.json().items.map((item: {id: string}) => item.id)).toContain('legacy-valid');
 const settings = await f.app.inject({url: '/api/shell/settings', headers: f.headers});
 expect(settings.statusCode).toBe(200); expect(settings.json().learning.lastReview).toBeNull(); expect(settings.json().counts).toMatchObject({threads: 3, archivedThreads: 2});
 const retry = await f.app.inject({url: '/api/shell/navigation', headers: f.headers});
 expect(retry.statusCode).toBe(200); expect(retry.json()).toMatchObject({total: navigation.json().total});
 expect(f.store.get<{title: string}>('thread', 'incomplete')).toMatchObject({title: 'Incomplete legacy row'});
});

it('keeps intact navigation available when another thread row has malformed JSON', async () => {
 const f = await fixture();
 const before = await f.app.inject({url: '/api/shell/navigation', headers: f.headers});
 expect(before.statusCode).toBe(200);
 f.store.db.prepare("INSERT INTO entities(kind,id,thread_id,body) VALUES('thread','corrupt-json','corrupt-json','{malformed')").run();
 const after = await f.app.inject({url: '/api/shell/navigation', headers: f.headers});
 expect(after.statusCode).toBe(200);
 expect(after.json()).toEqual(before.json());
});

it('projects exact hover metadata and changes its revision when a copy is assigned without a timestamp change',async()=>{
 const f=await fixture(),thread=f.store.get<Thread>('thread','empty')!;
 f.store.internal('fixture',null,()=>{f.store.put('workspaceProject','local-project',null,{id:'local-project',authority:{kind:'local'},name:'Local'});f.store.put('thread',thread.id,thread.id,{...thread,projectId:'local-project',workspaceId:'copy-one',modelId:'exact/model',thinkingLevel:'high'});});
 const first=await f.app.inject({url:'/api/shell/navigation/empty',headers:f.headers});
 expect(first.statusCode).toBe(200);expect(first.json()).toMatchObject({workspaceId:'copy-one',modelId:'exact/model',thinkingLevel:'high'});expect(first.json().threadRevision).toEqual(expect.any(String));
 f.store.internal('fixture',null,()=>{f.store.put('thread',thread.id,thread.id,{...f.store.get<Thread>('thread',thread.id)!,workspaceId:'copy-two'});});
 const second=await f.app.inject({url:'/api/shell/navigation/empty',headers:f.headers});expect(second.json().updatedAt).toBe(first.json().updatedAt);expect(second.json().threadRevision).not.toBe(first.json().threadRevision);
 expect(second.body).not.toMatch(/DO_NOT_PUBLISH_SESSION|NEVER_PUBLISH/);expect(f.snapshot).not.toHaveBeenCalled();
});

it('filters granted resources by owner thread and binds cursors to that scope', async () => {
  const f = await fixture();
  f.store.internal('fixture', null, () => {f.store.put('resource', 'grant-second', 'second', {id: 'grant-second', threadId: 'second', kind: 'file', path: 'C:/granted/other.txt', label: 'Other grant', writable: false, createdAt: ''});});
  const all = await f.app.inject({url: '/api/shell/resources', headers: f.headers});
  expect(all.json()).toMatchObject({total: 2});
  const owned = await f.app.inject({url: '/api/shell/resources?threadId=empty', headers: f.headers});
  expect(owned.statusCode).toBe(200);
  expect(owned.json()).toMatchObject({total: 1, items: [{id: 'grant', threadId: 'empty', threadTitle: 'Empty draft'}], nextCursor: null});
  const other = await f.app.inject({url: '/api/shell/resources?threadId=second', headers: f.headers});
  expect(other.json()).toMatchObject({total: 1, items: [{id: 'grant-second', threadId: 'second'}]});
  const missing = await f.app.inject({url: '/api/shell/resources?threadId=archived', headers: f.headers});
  expect(missing.json()).toMatchObject({total: 0, items: []});
  expect((await f.app.inject({url: '/api/shell/resources?threadId=empty&authority=company', headers: f.headers})).statusCode).toBe(400);
  expect(f.snapshot).not.toHaveBeenCalled();
});

it('reads only the selected thread grants and avoids projecting owners twice for Settings', async () => {
 const f = await fixture();
 f.store.internal('fixture', null, () => {
  for (let i=0;i<30;i++) {
   const id='unrelated-'+i;
   f.store.put('resource',id,'second',{id,threadId:'second',kind:'file',path:'C:/granted/other-'+i+'.txt',label:id,writable:false});
  }
 });
 const prepare = f.store.db.prepare.bind(f.store.db), batches: number[] = [];
 let ownerReads = 0;
 const spy = vi.spyOn(f.store.db, 'prepare').mockImplementation(sql => {
  const statement = prepare(sql);
  if (sql.includes("json_extract(body,'$.sideParentId')")) ownerReads++;
  if (sql.includes("json_extract(body,'$.writable')")) {
   const all = statement.all.bind(statement);
   vi.spyOn(statement,'all').mockImplementation((...args: Parameters<typeof all>) => {const rows=all(...args); batches.push(rows.length); return rows;});
  }
  return statement;
 });
 try {
  const scoped = await f.app.inject({url:'/api/shell/resources?threadId=empty',headers:f.headers});
  expect(scoped.json()).toMatchObject({total:1,items:[{id:'grant'}]});
  expect(batches).toEqual([1]);
  ownerReads=0;
  const settings=await f.app.inject({url:'/api/shell/settings',headers:f.headers});
  expect(settings.json()).toMatchObject({resourcePage:{total:31},counts:{resources:31}});
  expect(ownerReads).toBe(1);
 } finally {spy.mockRestore();}
});

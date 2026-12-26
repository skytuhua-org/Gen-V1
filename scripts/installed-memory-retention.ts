import {expect, type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {sha256Hex} from './hashing.ts';
import {lstat, mkdir, readFile, realpath, writeFile} from 'node:fs/promises';
import {isAbsolute, join, resolve} from 'node:path';
import {digest, Store} from '../packages/storage/store.ts';
import {ProjectMemory} from '../packages/core/project-memory.ts';

// Matches verify-installed-desktop.ts: shared Windows merge-group runners need a wider
// interaction budget than fast local hardware; this tolerates contention, not product regressions (issue #2765).
const INSTALLED_UI_ACTION_TIMEOUT_MS=process.env.CI?90_000:30_000;
import {registeredCapabilityFlags} from '../packages/core/capability-flags.ts';
import type {MemoryAuxiliaryRecord} from '../packages/core/memory-consolidation.ts';
import {memoryExportSchema, memoryForgetPreviewSchema, memoryMutationResultSchema, memoryPreparedRequestSchema, memorySourceDetailSchema, projectMemoryViewSchema, type MemoryAction, type MemoryPreparedRequest, type MemoryScope, type MemorySourceRefV1, type ProjectMemoryView} from '../packages/contracts/project-memory.ts';
import type {Message, Thread} from '../packages/contracts/index.ts';

export const INSTALLED_MEMORY_LIVE_PROMPT = 'Use ISO 8601 UTC dates for installed retention reports. Keep the installed retention checklist with the project. Remember this durable project constraint for future work: the evidence ledger uses paired UTC dates. This is durable project knowledge, not a one-time instruction. Reply only OK.';

export const INSTALLED_MEMORY_CASE = Object.freeze({
  projectId: 'installed-memory-project', threadId: 'installed-memory-thread',
  projectName: 'Installed retention proof', threadTitle: 'Installed memory review',
  initialText: 'Use UTC for installed retention reports.',
  editedText: 'Use ISO 8601 UTC dates for installed retention reports.',
  sourceText: 'Pinned source: use UTC for installed retention reports.\n<script>window.installedMemorySourceExecuted=true</script>',
  changedSourceText: 'A later message revision changed this instruction. The retained source must remain exact.',
  acceptText: 'Keep the installed retention checklist with the project.',
  rejectText: 'Proposed: publish the disposable retention checklist globally.',
  sensitiveText: 'Private disposable retention note: keep the amber launch schedule local.',
  staleText: 'Stale fixture: preserve the conflict rather than overwriting installed memory.',
  missingText: 'Missing-source fixture: review remains available but mutation is denied.',
  secondThreadId: 'installed-memory-second-thread', secondThreadTitle: 'Installed memory second owner',
  emptyProjectId: 'installed-empty-memory-project', emptyThreadId: 'installed-empty-memory-thread',
  emptyProjectName: 'Installed empty memory proof', emptyThreadTitle: 'Installed empty memory review',
});
type DirectoryIdentity = {path: string; dev: string; ino: string};
type SeedItem = {id: string; revision: number; source: MemorySourceRefV1};
export interface InstalledMemorySeed {
  evidenceRoot: DirectoryIdentity; profile: DirectoryIdentity; project: DirectoryIdentity;
  profileId: string; projectIdentity: string; projectId: string; threadId: string;
  items: Record<'edit' | 'accept' | 'reject' | 'forget' | 'stale' | 'missing', SeedItem>;
  empty: {projectId: string; projectIdentity: string; threadId: string; projectName: string; threadTitle: string; project: DirectoryIdentity};
}
export type InstalledMemoryObservation = Record<string, unknown>;
export type InstalledMemoryMode = 'default-off' | 'enabled';

async function directoryIdentity(path: string): Promise<DirectoryIdentity> {
  if (!isAbsolute(path) || resolve(path) !== path) throw Error('The memory fixture needs an absolute canonical evidence directory.');
  const info = await lstat(path, {bigint: true});
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== path) throw Error('The memory fixture directory must be ordinary and not redirected.');
  return {path, dev: String(info.dev), ino: String(info.ino)};
}
async function requireAbsent(path: string) {
  try {await lstat(path);} catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error;}
  throw Error('The exclusive installed-memory profile or project already exists.');
}
function defaultFlags() {
  const flags = registeredCapabilityFlags();
  if (flags['memory.projectV1'] || flags['memory.externalRecallExperimentV1']) throw Error('Installed retention verification requires production default-off memory flags.');
}

/** Only a new disposable profile is seeded. Host activation is a separate installed-launch option. */
export async function seedInstalledMemoryProfile(directory: string): Promise<InstalledMemorySeed> {
  defaultFlags();
  const evidenceRoot = await directoryIdentity(directory), profilePath = join(directory, 'host'), projectPath = join(directory, 'memory-project'), emptyProjectPath = join(directory, 'empty-memory-project');
  await requireAbsent(profilePath); await requireAbsent(projectPath); await requireAbsent(emptyProjectPath);
  await mkdir(profilePath); await mkdir(projectPath); await mkdir(emptyProjectPath);
  const profile = await directoryIdentity(profilePath), project = await directoryIdentity(projectPath), emptyProject = await directoryIdentity(emptyProjectPath);
  const store = new Store(profile.path), stamp = new Date().toISOString();
  try {
    const fixture = INSTALLED_MEMORY_CASE;
    const thread: Thread = {id: fixture.threadId, title: fixture.threadTitle, projectId: fixture.projectId, projectName: fixture.projectName, createdAt: stamp, updatedAt: stamp, status: 'completed', epoch: 1, runId: null, modelId: null, accountId: null, sessionPath: null, kind: 'main'};
    const sources = {edit: fixture.sourceText, accept: fixture.acceptText, reject: fixture.rejectText, forget: fixture.sensitiveText, stale: fixture.staleText, missing: fixture.missingText};
    store.internal('installed.memory.fixture', null, () => {
      store.put('workspaceProject', fixture.projectId, null, {id: fixture.projectId, name: fixture.projectName, authority: {kind: 'local'}, rootPath: project.path, createdAt: stamp});
      store.put('workspaceProjectRoot', fixture.projectId, null, {path: project.path, identity: {dev: project.dev, ino: project.ino}});
      store.put('thread', thread.id, thread.id, thread);
      store.put('thread', fixture.secondThreadId, fixture.secondThreadId, {id: fixture.secondThreadId, title: fixture.secondThreadTitle, projectId: fixture.projectId, projectName: fixture.projectName, createdAt: stamp, updatedAt: stamp, status: 'completed', epoch: 1, runId: null, modelId: null, accountId: null, sessionPath: null, kind: 'main'} satisfies Thread);
      store.put('workspaceProject', fixture.emptyProjectId, null, {id: fixture.emptyProjectId, name: fixture.emptyProjectName, authority: {kind: 'local'}, rootPath: emptyProject.path, createdAt: stamp});
      store.put('workspaceProjectRoot', fixture.emptyProjectId, null, {path: emptyProject.path, identity: {dev: emptyProject.dev, ino: emptyProject.ino}});
      store.put('thread', fixture.emptyThreadId, fixture.emptyThreadId, {id: fixture.emptyThreadId, title: fixture.emptyThreadTitle, projectId: fixture.emptyProjectId, projectName: fixture.emptyProjectName, createdAt: stamp, updatedAt: stamp, status: 'completed', epoch: 1, runId: null, modelId: null, accountId: null, sessionPath: null, kind: 'main'} satisfies Thread);
      for (const [kind, content] of Object.entries(sources)) {
        const id = 'installed-memory-source-' + kind;
        store.put('message', id, thread.id, {id, threadId: thread.id, role: 'user', content, createdAt: stamp, runId: null} satisfies Message);
      }
      return {fixture: 'installed-memory-retention', sourceCount: 6};
    });
    // This constructor-local predicate never changes the process capability registry.
    const memory = new ProjectMemory(store, {enabled: () => true}), access = await memory.access(fixture.projectId, fixture.threadId), emptyAccess = await memory.access(fixture.emptyProjectId, fixture.emptyThreadId);
    const review = (operation: MemoryAction) => memory.review(access, {id: randomUUID(), type: 'project.memory.review', threadId: thread.id, payload: {operation}}, 'installed-retention-fixture');
    review({action: 'configure', baseRevision: 0, enabled: true, sourceThreadIds: [thread.id]});
    const items = {} as InstalledMemorySeed['items'];
    for (const kind of ['edit', 'accept', 'reject', 'forget', 'stale', 'missing'] as const) {
      const source = memory.captureMessage(access, 'installed-memory-source-' + kind);
      const item = memory.propose(access, {kind: 'CONSTRAINT', text: kind === 'edit' ? fixture.initialText : sources[kind], sourceRefs: [source], sensitivity: kind === 'forget' ? 'SENSITIVE' : 'NORMAL'}, {kind: 'USER', id: 'installed-retention-fixture'});
      if (kind === 'edit' || kind === 'forget' || kind === 'stale' || kind === 'missing') review({action: 'accept', itemId: item.id, baseRevision: item.revision});
      items[kind] = {id: item.id, revision: kind === 'edit' || kind === 'forget' || kind === 'stale' || kind === 'missing' ? 2 : 1, source};
    }
    // Fixture-level source loss is seeded before any installed process opens the
    // profile, preserving the sole-writer invariant while making the exact
    // pinned revision genuinely unavailable.
    store.internal('installed.memory.source.missing', thread.id, () => {
      store.remove('projectMemorySource', digest(items.missing.source));
      return {digest: items.missing.source.digest};
    });
    // The installed source view must resolve the captured bytes, not today's message body.
    store.internal('installed.memory.source.changed', thread.id, () => {
      const message = store.get<Message>('message', items.edit.source.sourceId)!;
      store.put('message', message.id, thread.id, {...message, content: fixture.changedSourceText});
      return {sourceId: message.id};
    });
    review({action: 'configure', baseRevision: 1, enabled: false, sourceThreadIds: [thread.id]});
    defaultFlags();
    return {evidenceRoot, profile, project, profileId: access.profileId, projectIdentity: access.projectIdentity, projectId: fixture.projectId, threadId: fixture.threadId, items,
      empty: {projectId: fixture.emptyProjectId, projectIdentity: emptyAccess.projectIdentity, threadId: fixture.emptyThreadId, projectName: fixture.emptyProjectName, threadTitle: fixture.emptyThreadTitle, project: emptyProject}};
  } finally {store.close();}
}

/** Bind the seeded established thread to an explicitly advertised loopback model before the installed launch. */
export async function bindInstalledMemoryModel(seed: InstalledMemorySeed): Promise<string | null> {
  const modelId = await localOpenAiModel();
  if (!modelId) return null;
  await assertInstalledMemoryProfile(seed);
  const store = new Store(seed.profile.path);
  try {
    store.internal('installed.memory.model.fixture', seed.threadId, () => {
      const thread = store.get<Thread>('thread', seed.threadId);
      if (!thread) throw Error('The installed memory thread fixture is unavailable.');
      store.put('thread', thread.id, thread.id, {...thread, modelId});
      return {modelId};
    });
  } finally {store.close();}
  return modelId;
}

export async function assertInstalledMemoryProfile(seed: InstalledMemorySeed) {
  for (const expected of [seed.evidenceRoot, seed.profile, seed.project, seed.empty.project]) {
    const actual = await directoryIdentity(expected.path);
    if (actual.dev !== expected.dev || actual.ino !== expected.ino) throw Error('The installed memory profile or project identity changed.');
  }
}
async function readView(page: Page, seed: InstalledMemorySeed, expected = {available: false, enabled: false}, owner = {projectId: seed.projectId, projectIdentity: seed.projectIdentity, threadId: seed.threadId, sourceThreadIds: [seed.threadId]}) {
  const result = await page.evaluate(async ({projectId, threadId}) => {
    const response = await fetch('/api/projects/' + encodeURIComponent(projectId) + '/memory?' + new URLSearchParams({threadId}), {credentials: 'same-origin', cache: 'no-store', redirect: 'error'});
    if (!response.ok || response.headers.get('cache-control') !== 'no-store') throw Error('Installed memory read failed or was cacheable.');
    return response.json();
  }, {projectId: owner.projectId, threadId: owner.threadId});
  const view = projectMemoryViewSchema.parse(result);
  expect(view.scope).toMatchObject({projectId: owner.projectId, projectIdentity: owner.projectIdentity, threadId: owner.threadId, accountId: null});
  expect(view).toMatchObject({...expected, sourceThreadIds: owner.sourceThreadIds});
  return view;
}
/** Posts from inside the installed page with its own session, and its CSRF token unless `csrf` is false. */
async function apiPost(page: Page, path: string, body: Record<string, unknown>, csrf = true) {
  return page.evaluate(async ({path, body, csrf}) => {
    const headers: Record<string, string> = {'content-type': 'application/json'};
    if (csrf) {
      const launch = new URLSearchParams(location.hash.slice(1)).get('launch');
      const bootstrapResponse = await fetch('/api/bootstrap', {credentials: 'same-origin', cache: 'no-store', headers: launch ? {'x-harness-launch': launch} : {}});
      if (!bootstrapResponse.ok) throw Error('Installed host bootstrap failed: ' + bootstrapResponse.status);
      headers['x-harness-csrf'] = (await bootstrapResponse.json() as {csrfToken?: string}).csrfToken ?? '';
    }
    const response = await fetch(path, {method: 'POST', credentials: 'same-origin', cache: 'no-store', headers, body: JSON.stringify(body)});
    const text = await response.text();
    return {status: response.status, body: text ? JSON.parse(text) as unknown : null};
  }, {path, body, csrf});
}
async function hostCommand(page: Page, type: string, payload: Record<string, unknown>, threadId: string) {
  const {status, body} = await apiPost(page, '/api/commands', {id: randomUUID(), type, threadId, payload});
  if (status < 200 || status > 299) throw Error('Installed host command ' + type + ' failed: ' + status + ' ' + JSON.stringify(body).slice(0, 500));
}
async function memoryAction(page: Page, scope: MemoryScope, operation: MemoryAction, commandId: string = randomUUID(), csrf = true) {
  return apiPost(page, '/api/projects/' + encodeURIComponent(scope.projectId) + '/memory/actions', {commandId, scope, operation}, csrf);
}
async function memoryJson(page: Page, path: string) {
  return page.evaluate(async path => {
    const response = await fetch(path, {credentials: 'same-origin', cache: 'no-store', redirect: 'error'});
    if (!response.ok) throw Error('Installed memory API failed: ' + response.status);
    return response.json();
  }, path);
}
async function localOpenAiModel(): Promise<string | null> {
  const base = process.env.GEN_LOCAL_OPENAI_BASE_URL;
  if (!base) return null;
  try {
    const response = await fetch(base.replace(/\/$/, '') + '/models', {signal: AbortSignal.timeout(3000)});
    const value = await response.json() as {data?: {id?: unknown}[]};
    const id = value.data?.find(entry => typeof entry.id === 'string')?.id;
    return typeof id === 'string' ? 'local-openai/' + id : null;
  } catch { return null; }
}
async function snapshotThread(page: Page, threadId: string) {
  return page.evaluate(async threadId => {
    const snapshot = await fetch('/api/snapshot', {credentials: 'same-origin', cache: 'no-store'}).then(response => response.json() as Promise<{threads?: {id?: string; status?: string; epoch?: number; runId?: string | null; modelId?: string | null; sessionPath?: string | null; error?: string}[]}>);
    return snapshot.threads?.find(thread => thread.id === threadId) ?? null;
  }, threadId);
}
async function latestPrepared(page: Page, seed: InstalledMemorySeed): Promise<MemoryPreparedRequest | null> {
  const result = await memoryJson(page, '/api/projects/' + encodeURIComponent(seed.projectId) + '/memory/requests/latest?' + new URLSearchParams({threadId: seed.threadId}));
  return result ? memoryPreparedRequestSchema.parse(result) : null;
}

/** Exercise the enabled host's real prepared-memory path with a loopback local model when one is explicitly supplied. */
async function verifyInstalledLiveMemoryForeground(page: Page, seed: InstalledMemorySeed, observations: InstalledMemoryObservation[], directory: string) {
  const modelId = await localOpenAiModel();
  if (!modelId) {
    observations.push({step: 'installed-live-memory-foreground', status: 'NOT_RUN', reason: 'GEN_LOCAL_OPENAI_BASE_URL did not advertise a loopback local model to the verifier.'});
    return;
  }
  try {
    const modelName = modelId.split('/').slice(1).join('/');
    await page.getByRole('combobox', {name: 'Model'}).click({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
    await page.getByRole('searchbox', {name: 'Search models'}).fill(modelName);
    await page.getByRole('option', {name: 'Local ' + modelName, exact: true}).click({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', {name: 'Model and reasoning', exact: true})).toHaveCount(0);
    const prompt = INSTALLED_MEMORY_LIVE_PROMPT;
    const composer = page.getByRole('textbox', {name: 'Message', exact: true});
    await composer.fill(prompt);
    const requestsPath = '/api/projects/' + encodeURIComponent(seed.projectId) + '/memory/requests/';
    const prepareResult = await apiPost(page, requestsPath + 'prepare', {threadId: seed.threadId, prompt, modelId});
    expect(prepareResult.status, JSON.stringify(prepareResult.body)).toBe(200);
    const prepared = memoryPreparedRequestSchema.parse(prepareResult.body);
    expect(prepared.phase).toBe('PREPARING');
    expect(prepared.items.length).toBeLessThanOrEqual(8);
    expect(prepared.injectedBytes).toBeLessThanOrEqual(4096);
    expect(prepared.items.some(item => item.id === seed.items.edit.id && item.revision === 3)).toBe(true);
    expect(prepared.items.some(item => item.id === seed.items.accept.id && item.revision === 2)).toBe(true);
    const excludeResult = await apiPost(page, requestsPath + encodeURIComponent(prepared.requestId) + '/exclude', {scope: prepared.scope, contextGeneration: prepared.contextGeneration, itemId: seed.items.accept.id, revision: 2});
    expect(excludeResult.status, JSON.stringify(excludeResult.body)).toBe(200);
    const excluded = memoryPreparedRequestSchema.parse(excludeResult.body);
    expect(excluded.requestId).toBe(prepared.requestId);
    expect(excluded.items.some(item => item.id === seed.items.accept.id)).toBe(false);
    expect(excluded.items.some(item => item.id === seed.items.edit.id && item.revision === 3)).toBe(true);
    await composer.click();
    await expect(composer).toHaveValue(prompt);
    await expect(composer).toBeFocused({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
    const send = page.getByRole('button', {name: 'Send message', exact: true});
    await expect(send).toBeEnabled({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
    const before = await snapshotThread(page, seed.threadId);
    // No screen selects a prepared request any more, so bind it to the composer's own send.
    await page.route('**/api/commands', async route => {
      const body = route.request().postDataJSON() as {type?: string; payload?: Record<string, unknown>};
      await route.continue(body.type === 'message.send' ? {postData: JSON.stringify({...body, payload: {...body.payload, requestContextId: prepared.requestId}})} : {});
    });
    try {
      await send.click();
      await expect.poll(async () => (await snapshotThread(page, seed.threadId))?.epoch ?? 0, {timeout: INSTALLED_UI_ACTION_TIMEOUT_MS}).toBeGreaterThan(before?.epoch ?? 1);
    } finally {
      await page.unroute('**/api/commands');
    }
    await expect.poll(async () => {
      const thread = await snapshotThread(page, seed.threadId);
      return (thread?.status === 'ready' || thread?.status === 'completed') && !thread.runId && !thread.error;
    }, {timeout: 180_000, intervals: [1000, 2000, 5000]}).toBe(true);
    const captured = await latestPrepared(page, seed);
    expect(captured?.phase).toBe('CAPTURED');
    expect(captured?.requestId).toBe(prepared.requestId);
    expect(captured?.items.some(item => item.id === seed.items.edit.id && item.revision === 3)).toBe(true);
    expect(captured?.items.some(item => item.id === seed.items.accept.id)).toBe(false);
    expect(captured?.recall.selectedRevisions).toContainEqual({itemId: seed.items.edit.id, revision: 3});
    expect(captured?.recall.selectedRevisions).not.toContainEqual({itemId: seed.items.accept.id, revision: 2});
    expect(captured?.injectedBytes ?? 4097).toBeLessThanOrEqual(4096);
    const usagePath = '/api/projects/' + encodeURIComponent(seed.projectId) + '/memory/usage?' + new URLSearchParams({threadId: seed.threadId});
    await expect.poll(async () => {
      const usage = await memoryJson(page, usagePath) as {extraction?: {modelCalls?: number; pending?: number}};
      return (usage.extraction?.modelCalls ?? 0) > 0 && usage.extraction?.pending === 0;
    }, {timeout: 180_000, intervals: [1000, 2000, 5000]}).toBe(true);
    const afterExtraction = await readView(page, seed, {available: true, enabled: true});
    const proposals = afterExtraction.items.filter(row => row.item.state === 'PROPOSED').map(row => ({id: row.item.id, revision: row.item.revision, text: row.item.text}));
    expect(proposals.length).toBeGreaterThan(0);
    const recallReceipt = {selected: captured?.recall.selectedRevisions, excludedRevision: {itemId: seed.items.accept.id, revision: 2}, items: captured?.items.length, injectedBytes: captured?.injectedBytes, byteBudget: 4096, itemBudget: 8};
    observations.push({step: 'installed-live-memory-foreground', status: 'PASS', provider: 'local-openai', modelId, requestId: prepared.requestId,
      runtimeScope: 'ordinary installed task execution through the local-openai runtime', nativeScope: 'actual installed Electron composer send',
      scope: 'ordinary composer send through the installed application, bound by the verifier to the request it prepared through the API; exclusion applies only to this captured request',
      screenshot: await screenshot(page, directory, 'installed-memory-live-foreground.png')});
    observations.push({step: 'installed-live-memory-recall', status: 'PASS', provider: 'local-openai', modelId, requestId: prepared.requestId,
      runtimeScope: 'model-visible prepared request transported as local-openai system memory', nativeScope: 'actual installed host preparation and capture receipt', recall: recallReceipt});
    observations.push({step: 'installed-live-memory-extraction', status: 'PASS', provider: 'local-openai', modelId, sourceRunObserved: true,
      runtimeScope: 'ephemeral model-only local-openai extraction transport', nativeScope: 'automatic installed host extraction lifecycle', extraction: {observedAutomatic: true, proposals}});
  } catch (error) {
    observations.push({step: 'installed-live-memory-foreground', status: 'FAIL', error: error instanceof Error ? error.message.slice(0, 2000) : 'Installed live memory proof failed.', screenshot: await screenshot(page, directory, 'installed-memory-live-foreground-failure.png').catch(() => null)});
    throw error;
  }
}

async function verifyInstalledLiveMemoryCheckpoint(page: Page, seed: InstalledMemorySeed, observations: InstalledMemoryObservation[], directory: string) {
  if (!process.env.GEN_LOCAL_OPENAI_BASE_URL) return;
  try {
    const before = await snapshotThread(page, seed.threadId);
    await hostCommand(page, 'run.compact', {}, seed.threadId);
    await expect.poll(async () => {
      const thread = await snapshotThread(page, seed.threadId);
      return (thread?.status === 'ready' || thread?.status === 'completed') && !thread.runId && !thread.error && (thread.epoch ?? 0) > (before?.epoch ?? 0);
    }, {timeout: 60_000, intervals: [500, 1000, 2000]}).toBe(true);
    const after = await snapshotThread(page, seed.threadId);
    observations.push({step: 'installed-live-memory-checkpoint', status: 'PASS', provider: 'local-openai', compactionEpoch: after?.epoch, sessionPath: after?.sessionPath, durableDigestVerification: 'POST_EXIT_STORAGE_AUDIT', runtimeScope: 'adapter-local stateless local-openai compaction boundary', nativeScope: 'required host-owned memory checkpoint persisted before compaction', scope: 'manual installed run.compact after foreground settlement; exact checkpoint digest is audited from durable storage after process exit', screenshot: await screenshot(page, directory, 'installed-memory-live-checkpoint.png')});
  } catch (error) {
    observations.push({step: 'installed-live-memory-checkpoint', status: 'FAIL', error: error instanceof Error ? error.message.slice(0, 2000) : 'Installed checkpoint proof failed.', screenshot: await screenshot(page, directory, 'installed-memory-live-checkpoint-failure.png').catch(() => null)});
    throw error;
  }
}

async function screenshot(page: Page, directory: string, name: string) {
  const path = join(directory, name); await page.screenshot({path});
  const bytes = await readFile(path);
  return {file: name, bytes: bytes.length, sha256: sha256Hex(bytes), viewport: await page.evaluate(() => ({width: innerWidth, height: innerHeight})), theme: await page.evaluate(() => document.documentElement.dataset.theme ?? document.body.dataset.theme ?? null)};
}

/** Runs only after the caller verifies the installed executable, unique nonce and owned CDP session. */
export async function verifyInstalledMemory(page: Page, seed: InstalledMemorySeed, iteration: number, observations: InstalledMemoryObservation[], mode: InstalledMemoryMode = 'default-off') {
  await assertInstalledMemoryProfile(seed);
  const directory = seed.evidenceRoot.path, fixture = INSTALLED_MEMORY_CASE;
  const commandTypes: string[] = [];
  const observeCommand = (request: import('@playwright/test').Request) => {
    if (new URL(request.url()).pathname !== '/api/commands' || request.method() !== 'POST') return;
    const type = (request.postDataJSON() as {type?: unknown})?.type;
    if (typeof type === 'string' && commandTypes.length < 100) commandTypes.push(type.slice(0, 100));
  };
  page.on('request', observeCommand);
  try {
    const enabledHost = mode === 'enabled', expected = {available: enabledHost, enabled: enabledHost};
    const emptyOwner = {projectId: fixture.emptyProjectId, projectIdentity: seed.empty.projectIdentity, threadId: fixture.emptyThreadId, sourceThreadIds: [] as string[]};
    if (enabledHost && iteration === 1) {
      const emptyBefore = await readView(page, seed, {available: true, enabled: false}, emptyOwner);
      expect(emptyBefore.items).toHaveLength(0);
      expect(emptyBefore.tombstones).toHaveLength(0);
      expect(emptyBefore.eligibleThreads).toEqual([{id: fixture.emptyThreadId, title: fixture.emptyThreadTitle}]);
      const configureEmpty = (sourceThreadIds: string[]) => memoryAction(page, emptyBefore.scope, {action: 'configure', baseRevision: emptyBefore.configRevision, enabled: true, sourceThreadIds});
      expect((await configureEmpty([])).status).toBeGreaterThanOrEqual(400);
      expect((await configureEmpty([fixture.emptyThreadId])).status).toBe(200);
      emptyOwner.sourceThreadIds = [fixture.emptyThreadId];
      const emptyView = await readView(page, seed, {available: true, enabled: true}, emptyOwner);
      expect(emptyView.items).toHaveLength(0);
      expect(emptyView.tombstones).toHaveLength(0);
      observations.push({iteration, step: 'r10-installed-empty-dataset', emptySourceThreadIdsInitially: true, emptySelectionRejected: true, enabledThroughExplicitOptIn: true, fabricatedRowCount: 0});
    }
    const openThread = (id: string) => page.locator('[data-thread-id="' + id + '"] .thread-item').click({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
    await openThread(seed.threadId);
    const installedComposer = page.locator('.composer-dock[data-composer-thread="' + seed.threadId + '"]').getByRole('textbox', {name: 'Message', exact: true});
    await expect(installedComposer).toBeEnabled({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
    const installedComposerDraft = 'インストール記憶下書き';
    if (iteration === 1) {
      await installedComposer.fill(installedComposerDraft);
      for (const key of ['ArrowRight', 'Enter', 'Escape']) {
        await installedComposer.evaluate((element, key) => {
          element.dispatchEvent(new CompositionEvent('compositionstart', {data: 'プ', bubbles: true, cancelable: true}));
          element.dispatchEvent(new KeyboardEvent('keydown', {key, isComposing: true, bubbles: true, cancelable: true}));
        }, key);
        await expect(installedComposer).toHaveValue(installedComposerDraft, {timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
        await expect(installedComposer).toBeFocused({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
      }
      await installedComposer.evaluate(element => element.dispatchEvent(new CompositionEvent('compositionend', {data: 'プ', bubbles: true, cancelable: true})));
    }
    const before = await readView(page, seed, {available: enabledHost, enabled: enabledHost && iteration > 1});
    observations.push({iteration, step: enabledHost ? 'installed-enabled-read' : 'installed-default-off-read', available: before.available, enabled: before.enabled, accountId: before.scope.accountId, itemCount: before.items.length, tombstoneCount: before.tombstones.length});
    let scope = before.scope;
    const act = (operation: MemoryAction, commandId?: string) => memoryAction(page, scope, operation, commandId);
    const configure = (sourceThreadIds: string[]) => act({action: 'configure', baseRevision: before.configRevision, enabled: true, sourceThreadIds});
    const succeed = async (operation: MemoryAction, state: string, revision: number) => {
      const result = await act(operation);
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      expect(memoryMutationResultSchema.parse(result.body).result).toMatchObject({state, revision});
    };
    const itemOf = (view: ProjectMemoryView, id: string) => view.items.find(value => value.item.id === id)?.item;
    const readItem = async (id: string) => itemOf(await readView(page, seed, expected), id);
    if (!enabledHost) {
      expect(before.disabledReason).toBeTruthy();
      const refused = await configure([seed.threadId]);
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(refused.body).toMatchObject({error: {code: 'MEMORY_DISABLED'}});
      expect(await readView(page, seed, expected)).toEqual(before);
      observations.push({iteration, step: 'installed-default-off-enable-rejected', status: refused.status, enableRejected: true, configRevision: before.configRevision});
    } else if (iteration === 1) {
      // Host activation does not grant source consent. Exercise both the
      // empty-selection guard and the explicit per-project opt-in action.
      expect((await configure([])).status).toBeGreaterThanOrEqual(400);
      expect((await readView(page, seed, {available: true, enabled: false})).configRevision).toBe(before.configRevision);
      expect((await configure([seed.threadId])).status).toBe(200);
      const optedIn = await readView(page, seed, expected);
      expect(optedIn.configRevision).toBe(before.configRevision + 1);
      observations.push({iteration, step: 'explicit-source-opt-in', configRevision: optedIn.configRevision, sourceThreadIds: optedIn.sourceThreadIds});
    }
    if (iteration === 1) {
      const readSource = (item: SeedItem) => memoryJson(page, '/api/projects/' + encodeURIComponent(seed.projectId) + '/memory/source?' + new URLSearchParams({threadId: seed.threadId, itemId: item.id, revision: String(item.revision), sourceDigest: item.source.digest, sourceRef: JSON.stringify(item.source)}));
      expect(await readItem(seed.items.edit.id)).toMatchObject({text: fixture.initialText, revision: 2, state: 'ACCEPTED'});
      const source = memorySourceDetailSchema.parse(await readSource(seed.items.edit));
      expect(source.content).toBe(fixture.sourceText);
      expect(source.ref).toEqual(seed.items.edit.source);
      expect(await page.evaluate(() => (window as unknown as {installedMemorySourceExecuted?: boolean}).installedMemorySourceExecuted)).toBeUndefined();
      observations.push({iteration, step: 'exact-pinned-source', itemId: seed.items.edit.id, source: seed.items.edit.source, capturedTextMatched: true, changedMessageNotSubstituted: true, inertText: true});
      if (enabledHost) {
        await expect(readSource(seed.items.missing)).rejects.toThrow('Installed memory API failed: 404');
        const missingEdit = await act({action: 'edit', itemId: seed.items.missing.id, baseRevision: 2, text: 'Unavailable installed source correction.'});
        expect(missingEdit.status).toBeGreaterThanOrEqual(400);
        expect(JSON.stringify(missingEdit.body)).toContain('The supporting source is unavailable.');
        expect(await readItem(seed.items.missing.id)).toMatchObject({revision: 2, text: fixture.missingText});
        observations.push({iteration, step: 'r10-installed-missing-pinned-source', itemId: seed.items.missing.id, unavailableEvidence: true, mutation: false, revision: 2});

        const accept: MemoryAction = {action: 'accept', itemId: seed.items.accept.id, baseRevision: seed.items.accept.revision};
        const denied = await memoryAction(page, before.scope, accept, undefined, false);
        expect(denied.status).toBe(403);
        expect((await readItem(seed.items.accept.id))?.revision).toBe(seed.items.accept.revision);
        observations.push({iteration, step: 'r10-installed-denied-csrf', status: denied.status, mutation: false, itemId: seed.items.accept.id});
        const foreign = await readView(page, seed, {available: true, enabled: true}, emptyOwner);
        const foreignDenied = await memoryAction(page, foreign.scope, accept);
        expect(foreignDenied.status).toBeGreaterThanOrEqual(400);
        expect((await readItem(seed.items.accept.id))?.revision).toBe(seed.items.accept.revision);
        observations.push({iteration, step: 'r10-installed-denied-foreign-scope', status: foreignDenied.status, mutation: false, itemId: seed.items.accept.id});

        const commandId = randomUUID(), first = await act(accept, commandId), retry = await act(accept, commandId);
        expect(first.status).toBe(200);
        expect(retry).toEqual(first);
        expect((await readView(page, seed, expected)).items.filter(value => value.item.id === seed.items.accept.id)).toHaveLength(1);
        observations.push({iteration, step: 'r10-installed-idempotent-retry', itemId: seed.items.accept.id, retriedSameCommandId: true, revision: 2, duplicateRevision: false});
      } else await succeed({action: 'accept', itemId: seed.items.accept.id, baseRevision: 1}, 'ACCEPTED', 2);
      await succeed({action: 'edit', itemId: seed.items.edit.id, baseRevision: 2, text: fixture.editedText}, 'ACCEPTED', 3);
      await succeed({action: 'reject', itemId: seed.items.reject.id, baseRevision: 1}, 'EXPIRED', 2);
      if (enabledHost) {
        const externalText = 'External installed same-owner host correction.', staleText = 'Installed same-owner correction typed while another revision landed.';
        await succeed({action: 'edit', itemId: seed.items.stale.id, baseRevision: 2, text: externalText, expiresAt: null}, 'ACCEPTED', 3);
        await succeed({action: 'edit', itemId: seed.items.stale.id, baseRevision: 2, text: staleText}, 'CONFLICT', 4);
        const conflicted = (await readView(page, seed, expected)).items.find(value => value.item.id === seed.items.stale.id);
        expect(conflicted?.item).toMatchObject({revision: 4, state: 'CONFLICT', text: staleText});
        expect(conflicted?.conflictRevisions.map(value => value.text)).toContain(externalText);
        observations.push({iteration, step: 'r10-installed-stale-conflict', itemId: seed.items.stale.id, externalRevision: 3, conflictRevision: 4, overwrite: false});
      }
    }
    const reviewed = await readView(page, seed, expected);
    expect(itemOf(reviewed, seed.items.edit.id)).toMatchObject({text: fixture.editedText, state: 'ACCEPTED', revision: 3});
    expect(itemOf(reviewed, seed.items.accept.id)).toMatchObject({text: fixture.acceptText, state: 'ACCEPTED', revision: 2});
    expect(itemOf(reviewed, seed.items.reject.id)).toMatchObject({state: 'EXPIRED', revision: 2, reviewDecision: {action: 'REJECT'}});
    observations.push({iteration, step: iteration === 1 ? 'review-edit-accept-reject' : 'restart-retained-review', editedRevision: 3, acceptedRevision: 2, rejectedState: 'EXPIRED'});
    if (iteration === 1) {
      const exported = await apiPost(page, '/api/projects/' + encodeURIComponent(seed.projectId) + '/memory/export', {scope: reviewed.scope});
      expect(exported.status).toBe(200);
      const output = memoryExportSchema.parse(exported.body), text = JSON.stringify(output, null, 2), exportName = 'installed-memory-redacted-export.json';
      if (Buffer.byteLength(text) > 1024 * 1024) throw Error('The installed memory export exceeded its fixture bound.');
      expect(output.scope).toEqual(reviewed.scope);
      expect(output.items.find(item => item.id === seed.items.forget.id)?.text).toBe('[redacted]');
      expect(text).not.toContain(fixture.sensitiveText);
      // JSON escapes the line break in the source text, so compare one line of it.
      expect(text).not.toContain(fixture.sourceText.split('\n')[0]);
      await assertInstalledMemoryProfile(seed);
      await writeFile(join(directory, exportName), text, {flag: 'wx'});
      observations.push({iteration, step: 'explicit-redacted-export', file: exportName, bytes: Buffer.byteLength(text), sha256: sha256Hex(text), redacted: output.redacted, sensitiveItemRedacted: true, sourceBodiesAbsent: true});
      await openThread(fixture.emptyThreadId);
      await openThread(seed.threadId);
      await expect(installedComposer).toHaveValue(installedComposerDraft);
      await installedComposer.click();
      await expect(installedComposer).toBeFocused({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
      observations.push({iteration, step: 'r10-installed-composer-draft-retained', composerTextPreserved: true, composerFocusable: true});
      if (enabledHost) await verifyInstalledLiveMemoryForeground(page, seed, observations, directory);
      const preview = memoryForgetPreviewSchema.parse(await memoryJson(page, '/api/projects/' + encodeURIComponent(seed.projectId) + '/memory/forget?' + new URLSearchParams({threadId: seed.threadId, itemId: seed.items.forget.id, revision: '2'})));
      expect(preview).toMatchObject({itemId: seed.items.forget.id, revision: 2, immediateExclusion: true, externalDeletion: 'NOT_SUPPORTED'});
      const beforeForget = await readView(page, seed, expected);
      expect(beforeForget.tombstones).toHaveLength(0);
      scope = beforeForget.scope; // A live run binds the thread again, which changes its review scope.
      observations.push({iteration, step: 'forget-preview', mutation: false, tombstoneCount: 0, itemId: seed.items.forget.id});
      await succeed({action: 'forget', itemId: seed.items.forget.id, baseRevision: 2}, 'DELETED', 3);
    }
    const after = await readView(page, seed, expected);
    expect(after.items.some(value => value.item.id === seed.items.forget.id)).toBe(false);
    expect(JSON.stringify(after)).not.toContain(fixture.sensitiveText);
    expect(after.tombstones).toHaveLength(1);
    expect(after.tombstones[0]).toMatchObject({itemId: seed.items.forget.id, deletionRevision: 3, purgeStatus: 'PENDING'});
    observations.push({iteration, step: iteration === 1 ? 'forget-tombstone' : 'restart-tombstone', tombstone: {itemId: after.tombstones[0].itemId, deletionRevision: after.tombstones[0].deletionRevision, purgeStatus: after.tombstones[0].purgeStatus}});
    if (iteration === 1 && enabledHost) await verifyInstalledLiveMemoryCheckpoint(page, seed, observations, directory);
  } catch (error) {
    observations.push({iteration, step: 'failed', error: error instanceof Error ? error.message.slice(0, 2000) : 'Installed memory review failed.', screenshot: await screenshot(page, directory, 'installed-memory-launch-' + iteration + '-failure.png').catch(() => null)});
    throw error;
  } finally {
    page.off('request', observeCommand);
    observations.push({iteration, step: 'review-command-observation', commandTypes, providerNetworkCalls: null, providerNetworkMeasurement: mode === 'enabled' && process.env.GEN_LOCAL_OPENAI_BASE_URL ? 'Loopback local OpenAI inference was explicitly enabled for foreground, extraction and compaction proof; external provider network calls were not measured.' : 'Not measured. This proof performs no model-generation or sign-in actions.'});
  }
}

/** Call only after the owned native process exits cleanly and its backend health endpoint stops. */
export async function observeInstalledMemoryStorage(seed: InstalledMemorySeed, iteration: number, mode: InstalledMemoryMode = 'default-off') {
  await assertInstalledMemoryProfile(seed); defaultFlags();
  const store = new Store(seed.profile.path);
  try {
    const memory = new ProjectMemory(store), access = await memory.access(seed.projectId, seed.threadId), view = memory.read(access), snapshot = store.snapshot();
    expect(access.profileId).toBe(seed.profileId); expect(access.projectIdentity).toBe(seed.projectIdentity);
    // This verifier process remains default-off. The persisted project consent
    // is inspected separately from the installed process's HTTP availability.
    expect(view).toMatchObject({available: false, enabled: mode === 'enabled', sourceThreadIds: [seed.threadId]});
    expect(view.items.find(row => row.item.id === seed.items.edit.id)?.item).toMatchObject({text: INSTALLED_MEMORY_CASE.editedText, revision: 3, state: 'ACCEPTED'});
    expect(view.items.find(row => row.item.id === seed.items.reject.id)?.item.reviewDecision?.action).toBe('REJECT');
    expect(view.tombstones).toHaveLength(1); expect(view.tombstones[0]).toMatchObject({itemId: seed.items.forget.id, deletionRevision: 3});
    const liveMemory = mode === 'enabled' && Boolean(process.env.GEN_LOCAL_OPENAI_BASE_URL);
    expect(snapshot.accounts).toEqual([]);
    if (!liveMemory) { expect(snapshot.usage).toEqual({}); expect(snapshot.modelRequests).toEqual({}); }
    expect(snapshot.threads).toHaveLength(3);
    const seededThread = snapshot.threads.find(thread => thread.id === seed.threadId);
    expect(seededThread).toBeTruthy();
    if (liveMemory) expect(seededThread).toMatchObject({runId: null, accountId: null, modelId: expect.stringContaining('local-openai/')});
    else expect(seededThread).toMatchObject({runId: null, modelId: null, accountId: null});
    expect(snapshot.threads.find(thread => thread.id === INSTALLED_MEMORY_CASE.secondThreadId)).toMatchObject({projectId: seed.projectId, runId: null, modelId: null, accountId: null});
    expect(snapshot.threads.find(thread => thread.id === seed.empty.threadId)).toMatchObject({projectId: seed.empty.projectId, runId: null, modelId: null, accountId: null});
    const recordCounts = Object.fromEntries(['outbox', 'modelRequest', 'projectMemoryAuxiliaryUsage', 'projectMemoryRequestUsage', 'projectMemoryExtraction', 'projectMemoryDerived'].map(kind => [kind, store.all(kind).length]));
    if (!liveMemory) {
      for (const [kind, count] of Object.entries(recordCounts)) if (!['projectMemoryAuxiliaryUsage', 'projectMemoryDerived'].includes(kind)) expect(count).toBe(0);
    } else {
      const inputs = store.all<{status: string; runId: string | null; content: string}>('outbox');
      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toMatchObject({status: 'handled', content: INSTALLED_MEMORY_LIVE_PROMPT});
      expect(inputs[0].runId).toEqual(expect.any(String));
      expect(recordCounts.modelRequest + Object.keys(snapshot.usage ?? {}).length).toBeGreaterThan(0);
      expect(snapshot.usage?.[seed.threadId]).toMatchObject({cost: 0});
      expect(recordCounts.projectMemoryRequestUsage).toBe(1);
      expect(recordCounts.projectMemoryExtraction).toBe(1);
    }
    const auxiliaryUsage = memory.usage(access), rows = store.all<Omit<MemoryAuxiliaryRecord, 'phase'> & {phase: string; modelId?: string}>('projectMemoryAuxiliaryUsage');
    if (!liveMemory) {
      expect(auxiliaryUsage.extraction).toMatchObject({modelCalls: 0, cost: 0, pending: 0});
      expect(auxiliaryUsage.consolidation).toMatchObject({modelCalls: 0, cost: 0, pending: 0});
    } else {
      expect(auxiliaryUsage.extraction.modelCalls).toBeGreaterThan(0); expect(auxiliaryUsage.extraction.cost).toBe(0); expect(auxiliaryUsage.extraction.pending).toBe(0);
      expect(auxiliaryUsage.consolidation).toMatchObject({modelCalls: 0, cost: 0, pending: 0});
      const extraction = rows.filter(row => row.phase === 'EXTRACTION' && row.providerId);
      expect(extraction.length).toBeGreaterThan(0);
      for (const row of extraction) expect(row).toMatchObject({profileId: seed.profileId, projectIdentity: seed.projectIdentity, projectId: seed.projectId, accountId: null, providerId: 'local-openai', settled: true});
      expect(extraction.some(row => row.usage.modelCalls > 0)).toBe(true);
      const requests = store.all<{requestId: string; latencyMs: number; injectedBytes: number}>('projectMemoryRequestUsage');
      expect(requests.length).toBeGreaterThan(0);
      for (const row of requests) { expect(row.latencyMs).toBeLessThanOrEqual(750); expect(row.injectedBytes).toBeLessThanOrEqual(4096); }
    }
    if (mode === 'enabled') {
      expect(recordCounts.projectMemoryAuxiliaryUsage).toBeGreaterThan(0);
      const ownedConsolidation = rows.filter(row => row.phase === 'CONSOLIDATION' && row.projectId === seed.projectId);
      expect(ownedConsolidation.length).toBeGreaterThan(0);
      for (const row of ownedConsolidation) expect(row).toMatchObject({profileId: seed.profileId, projectIdentity: seed.projectIdentity, projectId: seed.projectId, accountId: null, providerId: null, settled: true, usage: {modelCalls: 0}});
    }
    const checkpoints = store.all<{id: string; checkpoint?: {digest?: unknown; threadId?: string}}>('projectMemoryDerived').filter(row => row.id.startsWith('memory-checkpoint:') && row.checkpoint);
    if (liveMemory) {
      expect(checkpoints.length).toBeGreaterThan(0);
      for (const row of checkpoints) { expect(row.checkpoint?.threadId).toBe(seed.threadId); expect(String(row.checkpoint?.digest)).toMatch(/^[a-f0-9]{64}$/); }
    } else expect(checkpoints).toEqual([]);
    return {iteration, step: 'post-exit-storage', installedHostMode: mode, samePhysicalProfile: true, available: view.available, enabled: view.enabled, accountCount: snapshot.accounts!.length, activeRunCount: snapshot.threads.filter(thread => thread.runId).length, usageOwners: Object.keys(snapshot.usage).length, recordCounts, auxiliaryUsage, liveMemory: liveMemory ? {providerId: 'local-openai', extractionRecords: rows.filter(row => row.phase === 'EXTRACTION').length, retrievalRequests: store.all<{requestId: string; latencyMs: number; injectedBytes: number}>('projectMemoryRequestUsage').map(row => ({requestId: row.requestId, latencyMs: row.latencyMs, injectedBytes: row.injectedBytes})), checkpoints: checkpoints.map(row => ({id: row.id, digest: row.checkpoint?.digest}))} : null, providerNetworkCalls: null};
  } finally {store.close();}
}

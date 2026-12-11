import {expect, type Page} from '@playwright/test';
import {createHash, randomUUID} from 'node:crypto';
import {lstat, mkdir, readFile, realpath, writeFile} from 'node:fs/promises';
import {isAbsolute, join, resolve} from 'node:path';
import {digest, Store} from '../packages/storage/store.ts';
import {ProjectMemory} from '../packages/core/project-memory.ts';

// Matches verify-installed-desktop.ts: shared Windows merge-group runners need a wider
// interaction budget than fast local hardware; this tolerates contention, not product regressions (issue #2765).
const INSTALLED_UI_ACTION_TIMEOUT_MS=process.env.CI?90_000:30_000;
import {registeredCapabilityFlags} from '../packages/core/capability-flags.ts';
import type {MemoryAuxiliaryRecord} from '../packages/core/memory-consolidation.ts';
import {memoryExportSchema, memoryPreparedRequestSchema, projectMemoryViewSchema, type MemoryAction, type MemoryPreparedRequest, type MemorySourceRefV1} from '../packages/contracts/project-memory.ts';
import type {Message, Thread} from '../packages/contracts/index.ts';
import {cancelInstalledMemoryThroughNativeDialog, prepareInstalledNativeSave, readInstalledNativeSave, saveInstalledMemoryThroughNativeDialog, type InstalledNativeOwner, type InstalledNativeSaveObservation} from './installed-native-save.ts';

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
async function hostCommand(page: Page, type: string, payload: Record<string, unknown>, threadId?: string) {
  return page.evaluate(async ({type, payload, threadId}) => {
    const launch = new URLSearchParams(location.hash.slice(1)).get('launch');
    const bootstrapResponse = await fetch('/api/bootstrap', {credentials: 'same-origin', cache: 'no-store', headers: launch ? {'x-harness-launch': launch} : {}});
    if (!bootstrapResponse.ok) throw Error('Installed host bootstrap failed: ' + bootstrapResponse.status);
    const bootstrap = await bootstrapResponse.json() as {csrfToken?: string};
    const response = await fetch('/api/commands', {method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: {'content-type': 'application/json', 'x-harness-csrf': bootstrap.csrfToken ?? ''}, body: JSON.stringify({id: crypto.randomUUID(), type, ...(threadId ? {threadId} : {}), payload})});
    const text = await response.text();
    if (!response.ok) throw Error('Installed host command ' + type + ' failed: ' + response.status + ' ' + text.slice(0, 500));
    return text ? JSON.parse(text) as unknown : null;
  }, {type, payload, threadId});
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
  const modelId = await localOpenAiModel(), fixture = INSTALLED_MEMORY_CASE;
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
    let preparedPayload: unknown;
    const preparePath = (url: URL) => url.pathname.endsWith('/memory/requests/prepare');
    await page.route(preparePath, async route => {
      const response = await route.fetch();
      preparedPayload = await response.json();
      await route.fulfill({response});
    });
    try {
      await page.getByRole('button', {name: 'Inspect context usage', exact: true}).click();
      await expect.poll(() => preparedPayload !== undefined, {timeout: INSTALLED_UI_ACTION_TIMEOUT_MS}).toBe(true);
    } finally {
      await page.unroute(preparePath);
    }
    const prepared = memoryPreparedRequestSchema.parse(preparedPayload);
    expect(prepared.phase).toBe('PREPARING');
    expect(prepared.items.length).toBeLessThanOrEqual(8);
    expect(prepared.injectedBytes).toBeLessThanOrEqual(4096);
    expect(prepared.items.some(item => item.id === seed.items.edit.id && item.revision === 3)).toBe(true);
    expect(prepared.items.some(item => item.id === seed.items.accept.id && item.revision === 2)).toBe(true);
    const inspector = page.getByRole('dialog', {name: 'Context inspector', exact: true});
    let excludedPayload: unknown;
    const excludePath = (url: URL) => url.pathname.includes('/memory/requests/') && url.pathname.endsWith('/exclude');
    await page.route(excludePath, async route => {
      const response = await route.fetch();
      excludedPayload = await response.json();
      await route.fulfill({response});
    });
    try {
      await inspector.locator('article').filter({hasText: fixture.acceptText}).getByRole('button', {name: 'Exclude from this request', exact: true}).click();
      await expect.poll(() => excludedPayload !== undefined, {timeout: INSTALLED_UI_ACTION_TIMEOUT_MS}).toBe(true);
    } finally {
      await page.unroute(excludePath);
    }
    const excluded = memoryPreparedRequestSchema.parse(excludedPayload);
    expect(excluded.requestId).toBe(prepared.requestId);
    expect(excluded.items.some(item => item.id === seed.items.accept.id)).toBe(false);
    expect(excluded.items.some(item => item.id === seed.items.edit.id && item.revision === 3)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(inspector).toHaveCount(0);
    await expect(page.getByRole('button', {name: 'Inspect context usage', exact: true})).toBeFocused({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
    await composer.click();
    await expect(composer).toHaveValue(prompt);
    await expect(composer).toBeFocused({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
    const send = page.getByRole('button', {name: 'Send message', exact: true});
    await expect(send).toBeEnabled({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
    const before = await snapshotThread(page, seed.threadId);
    await send.click();
    await expect.poll(async () => (await snapshotThread(page, seed.threadId))?.epoch ?? 0, {timeout: INSTALLED_UI_ACTION_TIMEOUT_MS}).toBeGreaterThan(before?.epoch ?? 1);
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
      scope: 'ordinary composer send through the installed application; exclusion applies only to this captured request',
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
  return {file: name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), viewport: await page.evaluate(() => ({width: innerWidth, height: innerHeight})), theme: await page.evaluate(() => document.documentElement.dataset.theme ?? document.body.dataset.theme ?? null)};
}

/** Runs only after the caller verifies the installed executable, unique nonce and owned CDP session. */
export async function verifyInstalledMemoryUI(page: Page, seed: InstalledMemorySeed, iteration: number, observations: InstalledMemoryObservation[], nativeOwner: InstalledNativeOwner, mode: InstalledMemoryMode = 'default-off') {
  await assertInstalledMemoryProfile(seed);
  const directory = seed.evidenceRoot.path, fixture = INSTALLED_MEMORY_CASE;
  const commandTypes: string[] = [];
  let nativeDialog: InstalledNativeSaveObservation | undefined, nativeDownloadBehaviorRestored = false;
  const observeCommand = (request: import('@playwright/test').Request) => {
    if (new URL(request.url()).pathname !== '/api/commands' || request.method() !== 'POST') return;
    const type = (request.postDataJSON() as {type?: unknown})?.type;
    if (typeof type === 'string' && commandTypes.length < 100) commandTypes.push(type.slice(0, 100));
  };
  page.on('request', observeCommand);
  try {
    if (mode === 'enabled' && iteration === 1) {
      await page.getByRole('button', {name: fixture.emptyThreadTitle + ' Completed', exact: true}).or(page.getByRole('button', {name: fixture.emptyThreadTitle + ' Ready', exact: true})).first().click({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
      const emptyTrigger = page.locator('.workspace-overview-trigger');
      if (await emptyTrigger.getAttribute('aria-expanded') !== 'true') await emptyTrigger.click();
      await expect(emptyTrigger).toHaveAttribute('aria-expanded', 'true');
      const emptyOverview = page.getByRole('region', {name: 'Project overview window', exact: true});
      await emptyOverview.getByRole('button', {name: 'Project memory', exact: true}).click({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
      const emptyPanel = page.getByRole('dialog', {name: 'Project memory', exact: true});
      const emptyOwner = {projectId: fixture.emptyProjectId, projectIdentity: seed.empty.projectIdentity, threadId: fixture.emptyThreadId, sourceThreadIds: [] as string[]};
      const emptyBefore = await readView(page, seed, {available: true, enabled: false}, emptyOwner);
      expect(emptyBefore.items).toHaveLength(0);
      expect(emptyBefore.tombstones).toHaveLength(0);
      expect(emptyBefore.eligibleThreads).toEqual([{id: fixture.emptyThreadId, title: fixture.emptyThreadTitle}]);
      const emptySource = emptyPanel.getByRole('checkbox', {name: fixture.emptyThreadTitle, exact: true});
      await expect(emptySource).not.toBeChecked();
      await expect(emptyPanel.getByRole('button', {name: 'Enable for this project', exact: true})).toBeDisabled();
      await emptySource.check();
      await emptyPanel.getByRole('button', {name: 'Enable for this project', exact: true}).click();
      await expect(emptyPanel).toContainText('Enabled for this project');
      const emptyView = await readView(page, seed, {available: true, enabled: true}, {...emptyOwner, sourceThreadIds: [fixture.emptyThreadId]});
      expect(emptyView.items).toHaveLength(0);
      expect(emptyView.tombstones).toHaveLength(0);
      const emptyTab = async (name: 'Accepted' | 'Proposals' | 'Conflicts' | 'Deleted history', text: string) => {
        await emptyPanel.getByRole('tab', {name, exact: true}).click();
        await expect(emptyPanel.getByRole('tab', {name, exact: true})).toHaveAttribute('aria-selected', 'true');
        await expect(emptyPanel.getByRole('tabpanel')).toContainText(text);
        await expect(emptyPanel.locator('.project-memory-row')).toHaveCount(0);
      };
      await emptyTab('Accepted', 'No accepted memories.');
      await emptyTab('Proposals', 'No proposals memories.');
      await emptyTab('Conflicts', 'No conflicts memories.');
      await emptyTab('Deleted history', 'No deleted memories.');
      await emptyPanel.getByRole('tab', {name: 'Accepted', exact: true}).focus();
      await page.keyboard.press('ArrowRight');
      await expect(emptyPanel.getByRole('tab', {name: 'Proposals', exact: true})).toBeFocused({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
      await expect(emptyPanel.getByRole('tab', {name: 'Proposals', exact: true})).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('End');
      await expect(emptyPanel.getByRole('tab', {name: 'Deleted history', exact: true})).toBeFocused({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
      await expect(emptyPanel.getByRole('tab', {name: 'Deleted history', exact: true})).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('ArrowLeft');
      await expect(emptyPanel.getByRole('tab', {name: 'Conflicts', exact: true})).toBeFocused({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
      await expect(emptyPanel.getByRole('tab', {name: 'Conflicts', exact: true})).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('Home');
      await expect(emptyPanel.getByRole('tab', {name: 'Accepted', exact: true})).toBeFocused({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
      observations.push({iteration, step: 'r10-installed-empty-dataset', emptySourceThreadIdsInitially: true, enabledThroughExplicitOptIn: true, accepted: true, proposals: true, conflicts: true, deletedHistory: true, fabricatedRowCount: 0, keyboardLogicalTabs: true});
      await emptyPanel.getByRole('button', {name: 'Close dialog', exact: true}).click();
      if (await emptyTrigger.getAttribute('aria-expanded') === 'true') await emptyTrigger.click();
      await expect(emptyTrigger).toHaveAttribute('aria-expanded', 'false');
    }
    await page.getByRole('button', {name: fixture.threadTitle + ' Completed', exact: true}).or(page.getByRole('button', {name: fixture.threadTitle + ' Ready', exact: true})).first().click({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
    const installedComposer = page.locator('.composer-dock[data-composer-thread="' + seed.threadId + '"]').getByRole('textbox', {name: 'Message', exact: true});
    await expect(installedComposer).toBeEnabled({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
    const overviewTrigger = page.locator('.workspace-overview-trigger');
    if (await overviewTrigger.getAttribute('aria-expanded') !== 'true') await overviewTrigger.click();
    await expect(overviewTrigger).toHaveAttribute('aria-expanded', 'true');
    const overview = page.getByRole('region', {name: 'Project overview window', exact: true});
    await expect(overview).toBeVisible({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
    const memoryButton = overview.getByRole('button', {name: 'Project memory', exact: true});
    await expect(memoryButton).toBeEnabled({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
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
    if (await overviewTrigger.getAttribute('aria-expanded') !== 'true') await overviewTrigger.click();
    await expect(overviewTrigger).toHaveAttribute('aria-expanded', 'true');
    await expect(memoryButton).toBeEnabled({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
    await memoryButton.focus();
    await page.keyboard.press('Enter');
    const panel = page.getByRole('dialog', {name: 'Project memory', exact: true});
    const enabledHost = mode === 'enabled', expected = {available: enabledHost, enabled: enabledHost};
    const before = await readView(page, seed, {available: enabledHost, enabled: enabledHost && iteration > 1});
    observations.push({iteration, step: enabledHost ? 'installed-enabled-read' : 'installed-default-off-read', available: before.available, enabled: before.enabled, accountId: before.scope.accountId, itemCount: before.items.length, tombstoneCount: before.tombstones.length});
    if (enabledHost) {
      await expect(panel).not.toContainText('Project memory is disabled by this host.');
      if (iteration === 1) {
        // Host activation does not grant source consent. Exercise both the
        // empty-selection guard and the explicit per-project opt-in action.
        const selected = panel.getByRole('checkbox', {name: fixture.threadTitle, exact: true});
        await selected.uncheck();
        await expect(panel.getByRole('button', {name: 'Enable for this project', exact: true})).toBeDisabled();
        await selected.check();
        await panel.getByRole('button', {name: 'Enable for this project', exact: true}).click();
        await expect(panel).toContainText('Enabled for this project');
        const optedIn = await readView(page, seed, expected);
        expect(optedIn.configRevision).toBe(before.configRevision + 1);
        observations.push({iteration, step: 'explicit-source-opt-in', configRevision: optedIn.configRevision, sourceThreadIds: optedIn.sourceThreadIds});
        const memoryRead = (url: URL) => url.pathname === '/api/projects/' + seed.projectId + '/memory' && url.searchParams.get('threadId') === seed.threadId;
        let releaseLoading!: () => void, loadingReadCount = 0;
        const loadingHold = new Promise<void>(resolve => {releaseLoading = resolve;}), loadingContinuations: Promise<void>[] = [];
        await page.route(memoryRead, async route => {
          if (++loadingReadCount <= 2) await loadingHold;
          const continuation = route.continue(); loadingContinuations.push(continuation);
          return continuation;
        });
        try {
          await expect(panel.getByRole('button', {name: 'Refresh', exact: true})).toBeEnabled();
          await panel.getByRole('button', {name: 'Refresh', exact: true}).click();
          await expect(panel).toContainText('Refreshing project memory…');
          await expect(panel.getByRole('button', {name: 'Refresh', exact: true})).toBeEnabled();
          await expect(panel.getByRole('button', {name: 'Export redacted JSON', exact: true})).toBeDisabled();
          await panel.getByRole('button', {name: 'Refresh', exact: true}).click();
          await expect.poll(() => loadingReadCount).toBe(2);
          await page.keyboard.press('Tab');
          expect(await page.evaluate(() => {
            const dialog = document.querySelector('dialog.ui-modal');
            return !!dialog && document.activeElement instanceof HTMLElement && dialog.contains(document.activeElement);
          })).toBe(true);
        } finally {
          releaseLoading();
          await expect.poll(() => loadingContinuations.length).toBe(loadingReadCount);
          await Promise.allSettled(loadingContinuations);
          await page.unroute(memoryRead);
        }
        await expect(panel).not.toContainText('Refreshing project memory…');
        await expect(panel.getByRole('button', {name: 'Refresh', exact: true})).toBeEnabled();
        observations.push({iteration, step: 'r10-installed-loading-held-refresh', transport: 'actual installed responses continued after owned route timing hold', loadingStatus: true, mutationExportControlsDisabled: true, secondRefreshInvalidatedFirst: true, focusRemainedInDialog: true});
      }
      await expect(panel.getByRole('button', {name: 'Disable for this project', exact: true})).toBeEnabled();
    } else {
      await expect(panel.getByRole('button', {name: 'Enable for this project', exact: true})).toBeDisabled();
      await expect(panel).toContainText('Project memory is disabled by this host. Existing records remain reviewable.');
      await panel.getByRole('button', {name: 'Close dialog', exact: true}).focus();
      const unavailableFocus = {close: false, refresh: false, export: false};
      for (let step = 0; step < 100 && (!unavailableFocus.close || !unavailableFocus.refresh || !unavailableFocus.export); step++) {
        const label = await page.evaluate(() => document.activeElement instanceof HTMLElement ? (document.activeElement.textContent?.trim() || document.activeElement.getAttribute('aria-label') || '') : '');
        if (label === 'Close dialog') unavailableFocus.close = true;
        if (label === 'Refresh') unavailableFocus.refresh = true;
        if (label === 'Export redacted JSON') unavailableFocus.export = true;
        await page.keyboard.press('Tab');
      }
      expect(unavailableFocus).toEqual({close: true, refresh: true, export: true});
      observations.push({iteration, step: 'r10-installed-unavailable-keyboard-actions', visibleDisabledReason: true, enableRejected: true, closeFocusReached: unavailableFocus.close, refreshFocusReached: unavailableFocus.refresh, exportFocusReached: unavailableFocus.export});
    }
    const row = (id: string) => panel.getByRole('article', {name: 'Memory ' + id, exact: true});
    if (iteration === 1) {
      await expect(row(seed.items.edit.id)).toContainText(fixture.initialText);
      await row(seed.items.edit.id).getByRole('button', {name: 'View source ' + seed.items.edit.id + ' 1', exact: true}).click();
      const source = panel.getByRole('region', {name: 'Supporting source', exact: true});
      await expect(source.locator('pre')).toHaveText(fixture.sourceText);
      expect(await source.locator('pre').textContent()).toBe(fixture.sourceText);
      await expect(source).toContainText(seed.items.edit.source.sourceRevision);
      await expect(source).toContainText(seed.items.edit.source.digest);
      expect(await page.evaluate(() => (window as unknown as {installedMemorySourceExecuted?: boolean}).installedMemorySourceExecuted)).toBeUndefined();
      await source.scrollIntoViewIfNeeded(); await expect(source.locator('pre')).toBeVisible();
      observations.push({iteration, step: 'exact-pinned-source', itemId: seed.items.edit.id, source: seed.items.edit.source, capturedTextMatched: true, changedMessageNotSubstituted: true, inertText: true, screenshot: await screenshot(page, directory, 'installed-memory-source.png')});
      await source.getByRole('button', {name: 'Close source', exact: true}).click();
      if (mode === 'enabled') {
        await row(seed.items.missing.id).getByRole('button', {name: 'View source ' + seed.items.missing.id + ' 1', exact: true}).click();
        await expect(panel).toContainText('The exact supporting source revision is unavailable.');
        await expect(panel.getByRole('region', {name: 'Supporting source', exact: true})).toHaveCount(0);
        await row(seed.items.missing.id).getByRole('button', {name: 'Edit memory revision 2', exact: true}).click();
        const missingEditor = panel.getByRole('textbox', {name: 'Memory text', exact: true}), missingDraft = 'Unavailable installed source correction draft.';
        await missingEditor.fill(missingDraft);
        await panel.getByRole('button', {name: 'Save correction', exact: true}).click();
        await expect(panel).toContainText('The supporting source is unavailable.');
        await expect(missingEditor).toHaveValue(missingDraft);
        expect((await readView(page, seed, expected)).items.find(item => item.item.id === seed.items.missing.id)?.item).toMatchObject({revision: 2, text: fixture.missingText});
        await panel.getByRole('button', {name: 'Cancel edit', exact: true}).click();
        observations.push({iteration, step: 'r10-installed-missing-pinned-source', itemId: seed.items.missing.id, unavailableEvidence: true, mutation: false, revision: 2, deletionFencePreserved: true});
      }
      if (mode === 'enabled') {
        const sourceRead = (url: URL) => url.pathname === '/api/projects/' + seed.projectId + '/memory/source';
        let releaseDetail!: () => void, detailReadCount = 0;
        const detailHold = new Promise<void>(resolve => {releaseDetail = resolve;}), detailContinuations: Promise<void>[] = [];
        await page.route(sourceRead, async route => {
          if (++detailReadCount === 1) await detailHold;
          const continuation = route.continue(); detailContinuations.push(continuation);
          return continuation;
        });
        try {
          await row(seed.items.edit.id).getByRole('button', {name: 'View source ' + seed.items.edit.id + ' 1', exact: true}).click();
          await expect(panel).toContainText('Loading the pinned revision…');
          await expect.poll(() => detailReadCount).toBe(1);
          await panel.getByRole('button', {name: 'Close dialog', exact: true}).click();
          await expect(panel).toHaveCount(0);
        } finally {
          releaseDetail();
          await expect.poll(() => detailContinuations.length).toBe(detailReadCount);
          await Promise.allSettled(detailContinuations);
          await page.unroute(sourceRead);
        }
        await memoryButton.click({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
        await expect(panel).toBeVisible({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
        await expect(panel.getByRole('region', {name: 'Supporting source', exact: true})).toHaveCount(0);
        await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue(installedComposerDraft);
        expect((await readView(page, seed, expected)).items.find(item => item.item.id === seed.items.edit.id)?.item.revision).toBe(2);
        observations.push({iteration, step: 'r10-installed-close-held-source-detail', transport: 'actual installed source response continued after owned route timing hold', lateDetailPublished: false, composerDraftPreserved: true, mutation: false, itemId: seed.items.edit.id});

        const threadButton = (title: string) => page.getByRole('button', {name: title + ' Completed', exact: true}).or(page.getByRole('button', {name: title + ' Ready', exact: true})).first();
        const openSeededReview = async (title: string, projectName: string, threadId: string) => {
          await threadButton(title).click({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
          await expect(threadButton(title)).toHaveAttribute('aria-current', 'page', {timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
          await expect(page.locator('.composer-dock[data-composer-thread="' + threadId + '"]').first()).toBeVisible({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
          if (await overviewTrigger.getAttribute('aria-expanded') !== 'true') await overviewTrigger.click();
          await expect(overviewTrigger).toHaveAttribute('aria-expanded', 'true');
          await expect(memoryButton).toBeEnabled({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
          await memoryButton.click({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
          await expect(panel).toBeVisible({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
          await expect(panel).toContainText(projectName);
        };
        const closeReview = async () => {
          await panel.getByRole('button', {name: 'Close dialog', exact: true}).click();
          await expect(panel).toHaveCount(0);
        };
        const ownerMemoryRead = (url: URL) => url.pathname === '/api/projects/' + seed.projectId + '/memory' && url.searchParams.get('threadId') === seed.threadId;
        let ownerReadCount = 0, releaseOwnerRead!: () => void;
        const ownerReadHold = new Promise<void>(resolve => {releaseOwnerRead = resolve;}), ownerReadContinuations: Promise<void>[] = [];
        await page.route(ownerMemoryRead, async route => {
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          if (++ownerReadCount === 1) await ownerReadHold;
          const continuation = route.fulfill({response});
          ownerReadContinuations.push(continuation);
          return continuation;
        });
        try {
          await panel.getByRole('button', {name: 'Refresh', exact: true}).click();
          await expect.poll(() => ownerReadCount, {timeout: INSTALLED_UI_ACTION_TIMEOUT_MS}).toBe(1);
          await closeReview();
          await openSeededReview(fixture.emptyThreadTitle, fixture.emptyProjectName, fixture.emptyThreadId);
        } finally {
          releaseOwnerRead();
          await expect.poll(() => ownerReadContinuations.length, {timeout: INSTALLED_UI_ACTION_TIMEOUT_MS}).toBe(ownerReadCount);
          await Promise.allSettled(ownerReadContinuations);
          await page.unroute(ownerMemoryRead);
        }
        await expect(panel).toContainText(fixture.emptyProjectName);
        await expect(panel).not.toContainText(fixture.initialText);
        await expect(panel.locator('.project-memory-row')).toHaveCount(0);
        expect((await readView(page, seed, expected)).items.find(item => item.item.id === seed.items.edit.id)?.item.revision).toBe(2);
        observations.push({iteration, step: 'r10-installed-foreign-owner-held-read', transport: 'actual installed owner memory response executed at the host then held before browser fulfillment', lateOwnerRowsInForeignReview: false, foreignRowsEmpty: true, mutation: false, itemId: seed.items.edit.id});

        await closeReview();
        await openSeededReview(fixture.threadTitle, fixture.projectName, fixture.threadId);
        const ownerExport = (url: URL) => url.pathname === '/api/projects/' + seed.projectId + '/memory/export';
        let ownerExportCount = 0, releaseOwnerExport!: () => void;
        const ownerExportHold = new Promise<void>(resolve => {releaseOwnerExport = resolve;}), ownerExportContinuations: Promise<void>[] = [];
        await page.route(ownerExport, async route => {
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          if (++ownerExportCount === 1) await ownerExportHold;
          const continuation = route.fulfill({response});
          ownerExportContinuations.push(continuation);
          return continuation;
        });
        try {
          await panel.getByRole('button', {name: 'Export redacted JSON', exact: true}).click();
          await expect.poll(() => ownerExportCount, {timeout: INSTALLED_UI_ACTION_TIMEOUT_MS}).toBe(1);
          await closeReview();
          await openSeededReview(fixture.emptyThreadTitle, fixture.emptyProjectName, fixture.emptyThreadId);
        } finally {
          releaseOwnerExport();
          await expect.poll(() => ownerExportContinuations.length, {timeout: INSTALLED_UI_ACTION_TIMEOUT_MS}).toBe(ownerExportCount);
          await Promise.allSettled(ownerExportContinuations);
          await page.unroute(ownerExport);
        }
        await page.waitForTimeout(250);
        await expect(panel).toContainText(fixture.emptyProjectName);
        await expect(panel).not.toContainText('Redacted export download started.');
        await expect(panel).not.toContainText('Redacted export saved.');
        await expect(panel).not.toContainText('Redacted export downloaded.');
        expect((await readView(page, seed, expected)).items.find(item => item.item.id === seed.items.edit.id)?.item.revision).toBe(2);
        observations.push({iteration, step: 'r10-installed-foreign-owner-held-export', transport: 'actual installed owner export response executed at the host then held before browser fulfillment', lateExportSuccessInForeignReview: false, nativeSaveNotOpenedBeforeOwnerCurrentCheck: true, mutation: false, itemId: seed.items.edit.id});
        await closeReview();
        await openSeededReview(fixture.threadTitle, fixture.projectName, fixture.threadId);

        await row(seed.items.edit.id).getByRole('button', {name: 'Edit memory revision 2', exact: true}).click();
        const ownerDraftEditor = panel.getByRole('textbox', {name: 'Memory text', exact: true}), firstOwnerDraft = 'First installed owner unsent correction draft.', secondOwnerDraft = 'Second installed owner unsent correction draft.';
        await ownerDraftEditor.fill(firstOwnerDraft);
        await closeReview();
        await openSeededReview(fixture.secondThreadTitle, fixture.projectName, fixture.secondThreadId);
        await row(seed.items.edit.id).getByRole('button', {name: 'Edit memory revision 2', exact: true}).click();
        await expect(ownerDraftEditor).toHaveValue(fixture.initialText);
        await ownerDraftEditor.fill(secondOwnerDraft);
        await closeReview();
        await openSeededReview(fixture.threadTitle, fixture.projectName, fixture.threadId);
        await row(seed.items.edit.id).getByRole('button', {name: 'Edit memory revision 2', exact: true}).click();
        await expect(ownerDraftEditor).toHaveValue(firstOwnerDraft);
        await panel.getByRole('button', {name: 'Cancel edit', exact: true}).click();
        await closeReview();
        await openSeededReview(fixture.secondThreadTitle, fixture.projectName, fixture.secondThreadId);
        await row(seed.items.edit.id).getByRole('button', {name: 'Edit memory revision 2', exact: true}).click();
        await expect(ownerDraftEditor).toHaveValue(secondOwnerDraft);
        await panel.getByRole('button', {name: 'Cancel edit', exact: true}).click();
        expect((await readView(page, seed, expected)).items.find(item => item.item.id === seed.items.edit.id)?.item).toMatchObject({revision: 2, text: fixture.initialText});
        observations.push({iteration, step: 'r10-installed-owner-draft-isolation', itemId: seed.items.edit.id, firstOwnerThreadId: seed.threadId, secondOwnerThreadId: fixture.secondThreadId, foreignDraftTransferred: false, firstOwnerDraftRestored: true, secondOwnerDraftRestored: true, mutation: false});
        await closeReview();
        await openSeededReview(fixture.threadTitle, fixture.projectName, fixture.threadId);
      }
      await panel.getByRole('tab', {name: 'Accepted', exact: true}).focus();
      await page.keyboard.press('End');
      await expect(panel.getByRole('tab', {name: 'Deleted history', exact: true})).toBeFocused({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
      await expect(panel.getByRole('tab', {name: 'Deleted history', exact: true})).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('Home');
      await expect(panel.getByRole('tab', {name: 'Accepted', exact: true})).toBeFocused({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
      await expect(panel.getByRole('tab', {name: 'Accepted', exact: true})).toHaveAttribute('aria-selected', 'true');
      if (mode === 'enabled') {
        const deniedSourceChoice = panel.getByRole('checkbox', {name: fixture.threadTitle, exact: true});
        if (!(await deniedSourceChoice.isVisible())) await panel.locator('summary', {hasText: 'Source conversations'}).click();
        await expect(deniedSourceChoice).toBeVisible();
        await deniedSourceChoice.uncheck();
        await expect(deniedSourceChoice).not.toBeChecked();
        const deniedStatus = await page.evaluate(async ({projectId, scope, itemId, revision}) => {
          const response = await fetch(`/api/projects/${projectId}/memory/actions`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({commandId: crypto.randomUUID(), scope, operation: {action: 'accept', itemId, baseRevision: revision}})});
          return response.status;
        }, {projectId: seed.projectId, scope: before.scope, itemId: seed.items.accept.id, revision: seed.items.accept.revision});
        expect(deniedStatus).toBe(403);
        expect((await readView(page, seed, expected)).items.find(item => item.item.id === seed.items.accept.id)?.item.revision).toBe(seed.items.accept.revision);
        await expect(deniedSourceChoice).not.toBeChecked();
        await deniedSourceChoice.check();
        observations.push({iteration, step: 'r10-installed-denied-csrf', status: deniedStatus, mutation: false, dirtySourceChoicePreserved: true, itemId: seed.items.accept.id});

        const foreignScope = (await readView(page, seed, {available: true, enabled: true}, {projectId: fixture.emptyProjectId, projectIdentity: seed.empty.projectIdentity, threadId: fixture.emptyThreadId, sourceThreadIds: [fixture.emptyThreadId]})).scope;
        const foreignDenied = await page.evaluate(async ({projectId, scope, itemId, revision}) => {
          const launch = new URLSearchParams(location.hash.slice(1)).get('launch');
          const bootstrapResponse = await fetch('/api/bootstrap', {credentials: 'same-origin', headers: launch ? {'x-harness-launch': launch} : {}});
          const bootstrap = await bootstrapResponse.json() as {csrfToken: string};
          const response = await fetch(`/api/projects/${projectId}/memory/actions`, {method: 'POST', headers: {'content-type': 'application/json', 'x-harness-csrf': bootstrap.csrfToken}, body: JSON.stringify({commandId: crypto.randomUUID(), scope, operation: {action: 'accept', itemId, baseRevision: revision}})});
          return response.status;
        }, {projectId: fixture.emptyProjectId, scope: foreignScope, itemId: seed.items.accept.id, revision: seed.items.accept.revision});
        expect(foreignDenied).not.toBe(200);
        expect((await readView(page, seed, expected)).items.find(item => item.item.id === seed.items.accept.id)?.item.revision).toBe(seed.items.accept.revision);
        observations.push({iteration, step: 'r10-installed-denied-foreign-scope', status: foreignDenied, mutation: false, itemId: seed.items.accept.id});

        await row(seed.items.edit.id).getByRole('button', {name: 'Edit memory revision 2', exact: true}).click();
        const imeEditor = panel.getByRole('textbox', {name: 'Memory text', exact: true}), imeText = 'プロジェクト記憶ドラフト';
        await imeEditor.fill(imeText);
        await expect(imeEditor).toHaveValue(imeText);
        await expect(panel).toContainText('36 of 2048 UTF-8 bytes');
        for (const key of ['ArrowRight', 'Enter', 'Escape']) {
          await imeEditor.evaluate((element, key) => {
            element.dispatchEvent(new CompositionEvent('compositionstart', {data: 'プ', bubbles: true, cancelable: true}));
            element.dispatchEvent(new KeyboardEvent('keydown', {key, isComposing: true, bubbles: true, cancelable: true}));
          }, key);
          await expect(imeEditor).toHaveValue(imeText);
          await expect(panel).toBeVisible();
        }
        await imeEditor.evaluate(element => element.dispatchEvent(new CompositionEvent('compositionend', {data: 'プ', bubbles: true, cancelable: true})));
        await panel.getByRole('tab', {name: 'Conflicts', exact: true}).click();
        await expect(imeEditor).toHaveValue(imeText);
        await panel.getByRole('tab', {name: 'Accepted', exact: true}).click();
        await row(seed.items.edit.id).getByRole('button', {name: 'View source ' + seed.items.edit.id + ' 1', exact: true}).click();
        await expect(panel.getByRole('region', {name: 'Supporting source', exact: true})).toContainText(fixture.sourceText);
        await expect(imeEditor).toHaveValue(imeText);
        await panel.getByRole('button', {name: 'Close source', exact: true}).click();
        await expect(imeEditor).toHaveValue(imeText);
        await panel.getByRole('button', {name: 'Cancel edit', exact: true}).click();
        await expect(panel.getByRole('textbox', {name: 'Memory text', exact: true})).toHaveCount(0);
        await expect(row(seed.items.edit.id)).toContainText(fixture.initialText);
        observations.push({iteration, step: 'r10-installed-ime-cancel-edit', utf8Bytes: 36, compositionKeys: ['ArrowRight', 'Enter', 'Escape'], tabDraftPreserved: true, sourceInspectionDraftPreserved: true, mutation: false, itemId: seed.items.edit.id});

        await row(seed.items.edit.id).getByRole('button', {name: 'Forget ' + seed.items.edit.id, exact: true}).click();
        const cancelledForget = panel.getByRole('region', {name: 'Forget preview', exact: true});
        await expect(cancelledForget).toBeVisible({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
        await cancelledForget.getByRole('button', {name: 'Cancel', exact: true}).click();
        await expect(cancelledForget).toHaveCount(0);
        expect((await readView(page, seed, expected)).tombstones).toHaveLength(0);
        observations.push({iteration, step: 'r10-installed-cancel-forget', mutation: false, tombstoneCount: 0, itemId: seed.items.edit.id});

        await panel.getByRole('tab', {name: 'Proposals', exact: true}).click();
        await panel.getByRole('tab', {name: 'Proposals', exact: true}).focus();
        let keyboardAcceptFocused = false;
        for (let step = 0; step < 100 && !keyboardAcceptFocused; step++) {
          await page.keyboard.press('Tab');
          keyboardAcceptFocused = await page.evaluate(itemId => document.activeElement instanceof HTMLElement && document.activeElement.getAttribute('aria-label') === 'Accept ' + itemId, seed.items.accept.id);
        }
        expect(keyboardAcceptFocused).toBe(true);
        const actionPath = '/api/projects/' + seed.projectId + '/memory/actions';
        const actionBodies: {commandId?: string; operation?: {action?: string; itemId?: string}}[] = [];
        let droppedActionResponse = 0;
        const uncertainAction = (url: URL) => url.pathname === actionPath;
        await page.route(uncertainAction, async route => {
          const body = route.request().postDataJSON() as {commandId?: string; operation?: {action?: string; itemId?: string}};
          actionBodies.push(body);
          if (droppedActionResponse === 0 && body.operation?.action === 'accept' && body.operation.itemId === seed.items.accept.id) {
            droppedActionResponse++;
            const response = await route.fetch();
            expect(response.status()).toBe(200);
            await route.abort();
            return;
          }
          await route.continue();
        });
        const acceptControl = row(seed.items.accept.id).getByRole('button', {name: 'Accept ' + seed.items.accept.id, exact: true});
        try {
          await page.keyboard.press('Enter');
          await acceptControl.evaluate((button: HTMLButtonElement) => button.click());
          await expect.poll(() => actionBodies.length, {timeout: INSTALLED_UI_ACTION_TIMEOUT_MS}).toBe(2);
          await expect.poll(async () => (await readView(page, seed, expected)).items.find(item => item.item.id === seed.items.accept.id)?.item.revision).toBe(2);
        } finally {
          await page.unroute(uncertainAction);
        }
        expect(droppedActionResponse).toBe(1);
        expect(actionBodies.filter(body => body.operation?.action === 'accept' && body.operation.itemId === seed.items.accept.id)).toHaveLength(2);
        expect(actionBodies[1]?.commandId).toBe(actionBodies[0]?.commandId);
        expect((await readView(page, seed, expected)).items.filter(item => item.item.id === seed.items.accept.id)).toHaveLength(1);
        expect((await readView(page, seed, expected)).items.find(item => item.item.id === seed.items.accept.id)?.item).toMatchObject({state: 'ACCEPTED', revision: 2});
        await expect.poll(() => page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.getAttribute('role') === 'tab' && document.activeElement.getAttribute('aria-selected') === 'true')).toBe(true);
        observations.push({iteration, step: 'r10-installed-keyboard-mutation', itemId: seed.items.accept.id, keyboardFocusReached: true, mutation: 'accept', revision: 2, focusFallback: 'selected-owned-tab', focusRemainedInDialog: true});
        observations.push({iteration, step: 'r10-installed-uncertain-idempotency', transport: 'owned installed memory action response fetched after host execution then aborted before browser receipt', itemId: seed.items.accept.id, droppedActionResponse, retriedSameCommandId: true, duplicateActivationBlocked: true, revision: 2, duplicateRevision: false});

        await panel.getByRole('tab', {name: 'Accepted', exact: true}).click();
        await row(seed.items.edit.id).getByRole('button', {name: 'Edit memory revision 2', exact: true}).click();
        const offlineEditor = panel.getByRole('textbox', {name: 'Memory text', exact: true}), offlineDraft = 'Installed correction retained while the owned transport is offline.';
        await offlineEditor.fill(offlineDraft);
        const offlineSourceChoice = panel.getByRole('checkbox', {name: fixture.threadTitle, exact: true});
        if (!(await offlineSourceChoice.isVisible())) await panel.locator('summary', {hasText: 'Source conversations'}).click();
        await expect(offlineSourceChoice).toBeVisible();
        await offlineSourceChoice.uncheck();
        await expect(offlineSourceChoice).not.toBeChecked();
        const memoryTransport = (url: URL) => url.pathname === '/api/projects/' + seed.projectId + '/memory' || url.pathname.startsWith('/api/projects/' + seed.projectId + '/memory/');
        await page.route(memoryTransport, route => route.abort());
        try {
          await panel.getByRole('button', {name: 'Refresh', exact: true}).click();
          await expect(panel.locator('[role="alert"]').first()).toBeVisible({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
          await expect(offlineEditor).toHaveValue(offlineDraft);
        } finally {
          await page.unroute(memoryTransport);
        }
        await panel.getByRole('button', {name: 'Refresh', exact: true}).click();
        await expect(row(seed.items.edit.id)).toContainText(fixture.initialText);
        await expect(offlineEditor).toHaveValue(offlineDraft);
        if (!(await offlineSourceChoice.isVisible())) await panel.locator('summary', {hasText: 'Source conversations'}).click();
        await expect(offlineSourceChoice).toBeVisible();
        await expect(offlineSourceChoice).not.toBeChecked();
        await offlineSourceChoice.check();
        await panel.getByRole('button', {name: 'Cancel edit', exact: true}).click();
        observations.push({iteration, step: 'r10-installed-offline-retry-draft', transport: 'owned installed memory transport aborted then restored', errorShown: true, retryRecovered: true, draftPreserved: true, sourceChoicePreserved: true, mutation: false, itemId: seed.items.edit.id});
      }
      await row(seed.items.edit.id).getByRole('button', {name: 'Edit memory revision 2', exact: true}).click();
      await panel.getByRole('textbox', {name: 'Memory text', exact: true}).fill(fixture.editedText);
      await panel.getByRole('button', {name: 'Save correction', exact: true}).click();
      await expect(row(seed.items.edit.id)).toContainText(fixture.editedText);
      await expect(row(seed.items.edit.id)).toContainText('Accepted · revision 3');
      await panel.getByRole('tab', {name: 'Proposals', exact: true}).click();
      if (!(mode === 'enabled' && iteration === 1)) {
        await row(seed.items.accept.id).getByRole('button', {name: 'Accept ' + seed.items.accept.id, exact: true}).click();
        await expect(row(seed.items.accept.id)).toHaveCount(0);
      }
      await row(seed.items.reject.id).getByRole('button', {name: 'Reject ' + seed.items.reject.id, exact: true}).click();
      await expect(row(seed.items.reject.id)).toContainText('Rejected · revision 2');
      await panel.getByRole('tab', {name: 'Accepted', exact: true}).click();
      await expect(row(seed.items.accept.id)).toContainText('Accepted · revision 2');
      await expect(row(seed.items.reject.id)).toHaveCount(0);
      await row(seed.items.edit.id).scrollIntoViewIfNeeded();
      observations.push({iteration, step: 'review-edit-accept-reject', editedRevision: 3, acceptedRevision: 2, rejectedState: 'EXPIRED', screenshot: await screenshot(page, directory, 'installed-memory-reviewed.png')});
      await panel.getByRole('tab', {name: 'Proposals', exact: true}).click();
      await row(seed.items.reject.id).scrollIntoViewIfNeeded();
      observations.push({iteration, step: 'rejected-record-retained', screenshot: await screenshot(page, directory, 'installed-memory-rejected.png')});
      await panel.getByRole('tab', {name: 'Accepted', exact: true}).click();
      if (mode === 'enabled') {
        const staleRow = row(seed.items.stale.id), staleUnsent = 'Installed same-owner correction typed while another revision landed.';
        await staleRow.getByRole('button', {name: 'Edit memory revision 2', exact: true}).click();
        const staleEditor = panel.getByRole('textbox', {name: 'Memory text', exact: true});
        await staleEditor.fill(staleUnsent);
        const externalText = 'External installed same-owner host correction.';
        const currentScope = (await readView(page, seed, expected)).scope;
        const external = await page.evaluate(async ({projectId, scope, itemId, text}) => {
          const launch = new URLSearchParams(location.hash.slice(1)).get('launch');
          const bootstrapResponse = await fetch('/api/bootstrap', {credentials: 'same-origin', headers: launch ? {'x-harness-launch': launch} : {}});
          if (!bootstrapResponse.ok) return {status: bootstrapResponse.status, body: {error: 'BOOTSTRAP_FAILED'}};
          const bootstrap = await bootstrapResponse.json() as {csrfToken: string};
          const response = await fetch(`/api/projects/${projectId}/memory/actions`, {method: 'POST', headers: {'content-type': 'application/json', 'x-harness-csrf': bootstrap.csrfToken}, body: JSON.stringify({commandId: crypto.randomUUID(), scope, operation: {action: 'edit', itemId, baseRevision: 2, text, expiresAt: null}})});
          return {status: response.status, body: await response.json()};
        }, {projectId: seed.projectId, scope: currentScope, itemId: seed.items.stale.id, text: externalText});
        expect(external.status).toBe(200);
        expect(external.body).toMatchObject({result: {itemId: seed.items.stale.id, revision: 3}});
        await panel.getByRole('button', {name: 'Refresh', exact: true}).click();
        await expect(staleRow).toContainText('Accepted · revision 3');
        await expect(staleRow).toContainText(externalText);
        await expect(staleEditor).toHaveValue(staleUnsent);
        await panel.getByRole('button', {name: 'Save correction', exact: true}).click();
        await expect(panel.getByRole('tab', {name: 'Conflicts', exact: true})).toHaveAttribute('aria-selected', 'true');
        await expect(staleRow).toContainText('Conflict · revision 4');
        await expect(staleRow).toContainText(externalText);
        await expect(staleRow).toContainText(staleUnsent);
        const staleView = await readView(page, seed, expected);
        expect(staleView.items.find(item => item.item.id === seed.items.stale.id)?.item).toMatchObject({revision: 4, state: 'CONFLICT', text: staleUnsent});
        observations.push({iteration, step: 'r10-installed-stale-conflict', itemId: seed.items.stale.id, externalRevision: 3, conflictRevision: 4, overwrite: false, draftPreserved: true});
        await panel.getByRole('tab', {name: 'Accepted', exact: true}).click();
      }
      // connectOverCDP implicitly installs allowAndName. Restore Electron's real Save flow before proof.
      const browser = page.context().browser(); if (!browser) throw Error('The owned installed browser is unavailable.');
      const downloadControl = await browser.newBrowserCDPSession();
      try {await downloadControl.send('Browser.setDownloadBehavior', {behavior: 'default', eventsEnabled: false}); nativeDownloadBehaviorRestored = true;}
      finally {await downloadControl.detach();}
      await assertInstalledMemoryProfile(seed);
      const exportTarget = await prepareInstalledNativeSave(directory), exportName = 'installed-memory-redacted-export.json';
      await expect(panel.locator('[data-memory-export-status="saved"]')).toHaveCount(0);
      const saved = await saveInstalledMemoryThroughNativeDialog(nativeOwner, exportTarget,
        () => panel.getByRole('button', {name: 'Export redacted JSON', exact: true}).click(), async () => {
          const completion = panel.locator('[data-memory-export-status="saved"]');
          await expect(completion).toHaveText('Redacted export downloaded.', {timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
          await expect(completion).toHaveAttribute('data-memory-export-admitted', 'true');
          await expect(completion).toHaveAttribute('data-memory-export-filename', 'project-memory-' + seed.projectId + '.json');
          await assertInstalledMemoryProfile(seed);
          const bytes = await readInstalledNativeSave(exportTarget), digest = createHash('sha256').update(bytes).digest('hex');
          await expect(completion).toHaveAttribute('data-memory-export-bytes', String(bytes.length));
          await expect(completion).toHaveAttribute('data-memory-export-sha256', digest);
          return {bytes, digest};
        }, value => {nativeDialog = value;});
      nativeDialog = saved.dialog;
      const exportBytes = saved.value.bytes, exportDigest = saved.value.digest;
      if (exportBytes.length > 1024 * 1024) throw Error('The installed memory export exceeded its fixture bound.');
      const output = memoryExportSchema.parse(JSON.parse(exportBytes.toString('utf8')));
      expect(output.scope).toEqual((await readView(page, seed, expected)).scope);
      expect(output.items.find(item => item.id === seed.items.forget.id)?.text).toBe('[redacted]');
      expect(exportBytes.toString('utf8')).not.toContain(fixture.sensitiveText);
      expect(exportBytes.toString('utf8')).not.toContain(fixture.sourceText);
      observations.push({iteration, step: 'explicit-redacted-export', file: exportName, bytes: exportBytes.length, sha256: exportDigest, redacted: output.redacted, sensitiveItemRedacted: true, sourceBodiesAbsent: true,
        nativeSave: {downloadBehavior: 'default', downloadBehaviorResetAcknowledged: nativeDownloadBehaviorRestored, owner: {pid: nativeOwner.pid, executable: nativeOwner.executable},
          destination: {file: exportName, evidenceRoot: seed.evidenceRoot, absentBeforeDispatch: true, regularFileReadBack: true, identityLeaseHeldThroughReadback: true}, dialog: nativeDialog,
          completion: {status: 'saved', admitted: true, filename: 'project-memory-' + seed.projectId + '.json', bytes: exportBytes.length, sha256: exportDigest}}});
      const cancelDirectory = join(directory, 'cancelled-export-' + iteration); await mkdir(cancelDirectory, {recursive: true});
      await writeFile(join(cancelDirectory, 'owner.json'), JSON.stringify({purpose: 'installed cancelled native export evidence lease'}));
      const cancelTarget = await prepareInstalledNativeSave(cancelDirectory);
      let cancelledDialog: InstalledNativeSaveObservation | undefined;
      const cancelled = await cancelInstalledMemoryThroughNativeDialog(nativeOwner, cancelTarget,
        () => panel.getByRole('button', {name: 'Export redacted JSON', exact: true}).click(), async () => {
          const cancellation = panel.locator('[data-memory-export-status="cancelled"]');
          await expect(cancellation).toHaveText('Export cancelled.', {timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
          await expect(cancellation).toHaveAttribute('data-memory-export-admitted', 'true');
          await expect(panel.locator('[data-memory-export-status="saved"]')).toHaveCount(0);
          await expect(panel).not.toContainText('Redacted export downloaded.');
          try {await lstat(cancelTarget.path); throw Error('cancelled export created output');}
          catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;}
          return {absent: true};
        }, value => {cancelledDialog = value;});
      observations.push({iteration, step: 'r10-installed-cancelled-native-export', outputAbsent: cancelled.value.absent, noDownloadSuccessClaim: true, dialog: cancelledDialog,
        completion: {status: 'cancelled', admitted: true, filename: 'project-memory-' + seed.projectId + '.json'}});
      if (mode === 'enabled') {
        await panel.getByRole('button', {name: 'Close dialog', exact: true}).click();
        await expect(memoryButton).toBeFocused({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
        const composerAfterCancels = page.getByRole('textbox', {name: 'Message', exact: true});
        await expect(composerAfterCancels).toHaveValue(installedComposerDraft);
        await composerAfterCancels.click();
        await expect(composerAfterCancels).toBeFocused({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
        observations.push({iteration, step: 'r10-installed-cancel-composer-focus', memoryLauncherFocusRestored: true, composerTextPreserved: true, composerFocusable: true});
        if (await overviewTrigger.getAttribute('aria-expanded') === 'true') await overviewTrigger.click();
        await expect(overviewTrigger).toHaveAttribute('aria-expanded', 'false');
        await verifyInstalledLiveMemoryForeground(page, seed, observations, directory);
        await overviewTrigger.click();
        await expect(overviewTrigger).toHaveAttribute('aria-expanded', 'true');
        await memoryButton.click({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
        await expect(panel).toBeVisible({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
        await panel.getByRole('tab', {name: 'Accepted', exact: true}).click();

        await panel.getByRole('button', {name: 'Close dialog', exact: true}).click();
        const workbenchOpener = page.getByRole('button', {name: 'Sources and evidence', exact: true});
        await expect(workbenchOpener).toBeVisible({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
        await workbenchOpener.click();
        const workbench = page.getByRole('dialog', {name: 'Sources and evidence', exact: true});
        await workbench.getByRole('tab', {name: 'Evidence', exact: true}).click();
        await expect(workbench).toContainText('M05: Memory review');
        await workbench.getByRole('button', {name: 'Open memory review', exact: true}).click();
        await expect(panel).toBeVisible({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
        await expect(panel).toContainText('Read-only review. Manage memory from the project overview.');
        await panel.getByRole('tab', {name: 'Accepted', exact: true}).click();
        const readonlyRow = row(seed.items.edit.id);
        await expect(readonlyRow.getByRole('button', {name: 'Edit memory revision 3', exact: true})).toBeDisabled();
        await expect(readonlyRow.getByRole('button', {name: 'Forget ' + seed.items.edit.id, exact: true})).toBeDisabled();
        await readonlyRow.getByRole('button', {name: 'View source ' + seed.items.edit.id + ' 1', exact: true}).click();
        await expect(panel.getByRole('region', {name: 'Supporting source', exact: true})).toContainText(fixture.sourceText);
        observations.push({iteration, step: 'r10-installed-readonly-workbench', readOnlyCaption: true, mutationControlsDisabled: true, pinnedSourceAvailable: true, itemId: seed.items.edit.id});
        await panel.getByRole('button', {name: 'Close dialog', exact: true}).click();
        await expect(workbench).toBeVisible({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
        await workbench.getByRole('button', {name: 'Close dialog', exact: true}).click();
        if (await overviewTrigger.getAttribute('aria-expanded') !== 'true') await overviewTrigger.click();
        await expect(overviewTrigger).toHaveAttribute('aria-expanded', 'true');
        await memoryButton.click({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
        await expect(panel).toBeVisible({timeout: INSTALLED_UI_ACTION_TIMEOUT_MS});
        await expect(panel).not.toContainText('Read-only review. Manage memory from the project overview.');
        await panel.getByRole('tab', {name: 'Accepted', exact: true}).click();
      }
      await row(seed.items.forget.id).getByRole('button', {name: 'Forget ' + seed.items.forget.id, exact: true}).click();
      const preview = panel.getByRole('region', {name: 'Forget preview', exact: true});
      await expect(preview).toContainText('immediately excludes the item from retrieval');
      await expect(preview).toContainText('Deletion from external providers is not supported.');
      await preview.getByRole('button', {name: 'Confirm forget', exact: true}).click();
      await expect(row(seed.items.forget.id)).toHaveCount(0, {timeout: 30000});
    } else {
      await expect(row(seed.items.edit.id)).toContainText(fixture.editedText);
      await expect(row(seed.items.edit.id)).toContainText('Accepted · revision 3');
      await expect(row(seed.items.accept.id)).toContainText('Accepted · revision 2');
      await panel.getByRole('tab', {name: 'Proposals', exact: true}).click();
      await expect(row(seed.items.reject.id)).toContainText('Rejected · revision 2');
      await panel.getByRole('tab', {name: 'Accepted', exact: true}).click();
      await expect(row(seed.items.forget.id)).toHaveCount(0, {timeout: 30000});
      await row(seed.items.edit.id).scrollIntoViewIfNeeded();
      observations.push({iteration, step: 'restart-retained-review', editedRevision: 3, acceptedRevision: 2, rejectedState: 'EXPIRED', screenshot: await screenshot(page, directory, 'installed-memory-restart-reviewed.png')});
    }
    await panel.getByRole('tab', {name: 'Deleted history', exact: true}).click();
    await expect(panel.getByRole('tabpanel')).toContainText(seed.items.forget.id);
    await expect(panel.getByRole('tabpanel')).toContainText('Deletion revision 3');
    await expect(panel.getByRole('tabpanel')).toContainText('Physical purge pending');
    await expect(panel).not.toContainText(fixture.sensitiveText);
    const after = await readView(page, seed, expected);
    expect(after.items.some(value => value.item.id === seed.items.forget.id)).toBe(false);
    expect(after.tombstones).toHaveLength(1);
    expect(after.tombstones[0]).toMatchObject({itemId: seed.items.forget.id, deletionRevision: 3, purgeStatus: 'PENDING'});
    observations.push({iteration, step: iteration === 1 ? 'forget-tombstone' : 'restart-tombstone', tombstone: {itemId: after.tombstones[0].itemId, deletionRevision: after.tombstones[0].deletionRevision, purgeStatus: after.tombstones[0].purgeStatus}, screenshot: await screenshot(page, directory, iteration === 1 ? 'installed-memory-forgotten.png' : 'installed-memory-restart-tombstone.png')});
    if (iteration === 1 && mode === 'enabled') await verifyInstalledLiveMemoryCheckpoint(page, seed, observations, directory);
    await panel.getByRole('button', {name: 'Close dialog', exact: true}).click();
  } catch (error) {
    observations.push({iteration, step: 'failed', error: error instanceof Error ? error.message.slice(0, 2000) : 'Installed memory review failed.', screenshot: await screenshot(page, directory, 'installed-memory-launch-' + iteration + '-failure.png').catch(() => null),
      ...(nativeDownloadBehaviorRestored ? {nativeSave: {downloadBehavior: 'default', owner: {pid: nativeOwner.pid, executable: nativeOwner.executable}, dialog: nativeDialog ?? null}} : {})});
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

import {expect, type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {lstat, mkdir, realpath} from 'node:fs/promises';
import {isAbsolute, join, resolve} from 'node:path';
import {Store} from '../packages/storage/store.ts';
import {changeTaskMemory} from '../packages/core/task-memory.ts';
import type {Message, Snapshot, Thread} from '../packages/contracts/index.ts';

const fixture = {
  projectId: 'installed-memory-project', threadId: 'installed-memory-thread',
  projectName: 'Installed retention proof', threadTitle: 'Installed memory review',
  otherThreadId: 'installed-memory-other', messageId: 'installed-memory-message',
  message: 'Keep the report in this conversation.', key: 'format',
  initialText: 'Use UTC dates.', editedText: 'Use ISO 8601 UTC dates.',
};
type DirectoryIdentity = {path: string; dev: string; ino: string};
export interface InstalledMemorySeed {
  evidenceRoot: DirectoryIdentity; profile: DirectoryIdentity; project: DirectoryIdentity;
  projectId: string; threadId: string;
}
export type InstalledMemoryObservation = Record<string, unknown>;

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

/** Only a new disposable profile is seeded, before the installed host becomes its sole writer. */
export async function seedInstalledMemoryProfile(directory: string): Promise<InstalledMemorySeed> {
  const evidenceRoot = await directoryIdentity(directory), profilePath = join(directory, 'host'), projectPath = join(directory, 'memory-project');
  await requireAbsent(profilePath); await requireAbsent(projectPath);
  await mkdir(profilePath); await mkdir(projectPath);
  const profile = await directoryIdentity(profilePath), project = await directoryIdentity(projectPath);
  const store = new Store(profile.path), stamp = new Date().toISOString();
  try {
    const thread: Thread = {id: fixture.threadId, title: fixture.threadTitle, projectId: fixture.projectId, projectName: fixture.projectName, createdAt: stamp, updatedAt: stamp, status: 'completed', epoch: 1, runId: null, modelId: null, accountId: null, sessionPath: null, kind: 'main'};
    store.internal('installed.memory.fixture', null, () => {
      store.put('workspaceProject', fixture.projectId, null, {id: fixture.projectId, name: fixture.projectName, authority: {kind: 'local'}, rootPath: project.path, createdAt: stamp});
      store.put('workspaceProjectRoot', fixture.projectId, null, {path: project.path, identity: {dev: project.dev, ino: project.ino}});
      store.put('thread', thread.id, thread.id, thread);
      store.put('thread', fixture.otherThreadId, fixture.otherThreadId, {...thread, id: fixture.otherThreadId, title: 'Other conversation'});
      store.put('message', fixture.messageId, thread.id, {id: fixture.messageId, threadId: thread.id, role: 'user', content: fixture.message, createdAt: stamp, runId: null} satisfies Message);
      changeTaskMemory(store, thread.id, 'save', {key: fixture.key, content: fixture.initialText, baseRevision: 0}, 'user');
      return {fixture: 'installed-memory-retention'};
    });
    return {evidenceRoot, profile, project, projectId: fixture.projectId, threadId: thread.id};
  } finally {store.close();}
}

export async function assertInstalledMemoryProfile(seed: InstalledMemorySeed) {
  for (const expected of [seed.evidenceRoot, seed.profile, seed.project]) {
    const actual = await directoryIdentity(expected.path);
    if (actual.dev !== expected.dev || actual.ino !== expected.ino) throw Error('The installed memory profile or project identity changed.');
  }
}

function checkSnapshot(snapshot: Snapshot, revision: 1 | 2) {
  const owner = {projectId: fixture.projectId, runId: null, accountId: null, modelId: null};
  expect(snapshot.threads).toHaveLength(2);
  expect(snapshot.threads.find(thread => thread.id === fixture.threadId)).toMatchObject({...owner, title: fixture.threadTitle});
  expect(snapshot.threads.find(thread => thread.id === fixture.otherThreadId)).toMatchObject(owner);
  expect(snapshot.messages).toMatchObject([{id: fixture.messageId, threadId: fixture.threadId, role: 'user', content: fixture.message}]);
  expect(snapshot.memory).toMatchObject([{threadId: fixture.threadId, key: fixture.key, content: revision === 1 ? fixture.initialText : fixture.editedText, revision, author: 'user'}]);
  expect(snapshot.accounts).toEqual([]);
  expect(snapshot.usage).toEqual({});
  expect(snapshot.modelRequests).toEqual({});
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

export async function verifyInstalledMemory(page: Page, seed: InstalledMemorySeed, iteration: number, observations: InstalledMemoryObservation[]) {
  await assertInstalledMemoryProfile(seed);
  const snapshot = () => page.evaluate(async () => {
    const response = await fetch('/api/snapshot', {credentials: 'same-origin', cache: 'no-store', redirect: 'error'});
    if (!response.ok || response.headers.get('cache-control') !== 'no-store') throw Error('Installed snapshot failed or was cacheable.');
    return response.json() as Promise<Snapshot>;
  });
  checkSnapshot(await snapshot(), iteration === 1 ? 1 : 2);
  if (iteration === 1) {
    const update = {id: randomUUID(), type: 'memory.save', threadId: seed.threadId, payload: {key: fixture.key, content: fixture.editedText, baseRevision: 1}};
    expect(await apiPost(page, '/api/commands', update, false)).toMatchObject({status: 403, body: {error: {code: 'CSRF_REQUIRED'}}});
    checkSnapshot(await snapshot(), 1);
    expect(await apiPost(page, '/api/commands', update)).toMatchObject({status: 200, body: {result: {revision: 2}}});
    checkSnapshot(await snapshot(), 2);
  }
  observations.push({iteration, step: 'installed-snapshot', threadId: seed.threadId, noteRevision: 2, edited: iteration === 1});
}

export async function observeInstalledMemoryStorage(seed: InstalledMemorySeed, iteration: number) {
  await assertInstalledMemoryProfile(seed);
  const store = new Store(seed.profile.path);
  try {
    checkSnapshot(store.snapshot(), 2);
    expect(store.get('workspaceProjectRoot', seed.projectId)).toMatchObject({path: seed.project.path, identity: {dev: seed.project.dev, ino: seed.project.ino}});
    expect(store.all('outbox')).toEqual([]);
    expect(store.all('modelRequest')).toEqual([]);
    return {iteration, step: 'post-exit-storage', samePhysicalProfile: true, noteRevision: 2, accountCount: 0, activeRunCount: 0};
  } finally {store.close();}
}

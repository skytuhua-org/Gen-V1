import {expect, type Page, type Request} from '@playwright/test';
import {createHash} from 'node:crypto';
import {lstat, mkdir, readFile, realpath, writeFile} from 'node:fs/promises';
import {isAbsolute, join, resolve} from 'node:path';
import {Store} from '../packages/storage/store.ts';
import {registeredCapabilityFlags} from '../packages/core/capability-flags.ts';
import type {Message, Thread} from '../packages/contracts/index.ts';
import type {ConnectionAccount} from '../packages/contracts/accounts.ts';
import {accountProfileRoot} from '../packages/runtime/account-profile.ts';
import type {OwnedProviderFixture, OwnedProviderRequest} from './owned-opencode-fixture.ts';
import type {HostedOpenAIProviderFixture, HostedOpenAIProviderRequest} from './owned-openai-hosted-fixture.ts';

export const INSTALLED_WORKBENCH_CASE = Object.freeze({
  owner: {
    threadId: 'installed-workbench-owner', title: 'Installed custody owner',
    messageId: 'installed-workbench-owner-message',
    text: 'Installed custody owner evidence. The alpha fragment belongs to the ask action. The beta fragment belongs to the attach action. The owner message ends here.',
    askFragment: 'alpha fragment belongs to the ask action',
    attachFragment: 'beta fragment belongs to the attach action',
  },
  unrelated: {
    threadId: 'installed-workbench-unrelated', title: 'Installed unrelated task',
    messageId: 'installed-workbench-unrelated-message',
    text: 'Unrelated task evidence with a distinct gamma fragment for isolation.',
  },
  askText: 'Explain this selected source.',
  draftText: 'Installed custody draft retained only under the owning task.',
  detachedAppend: 'Detached window appended custody text.',
});
export interface InstalledWorkbenchScenario {
  providerId: 'opencode-go' | 'openai';
  modelId: string;
  accountLabel: string;
  thinkingLevel?: string | null;
  authCopyPath?: string;
  firstText: string;
  queuedText: string;
  assistantEvidence: string;
}
export const OPENCODE_WORKBENCH_SCENARIO: InstalledWorkbenchScenario = {
  providerId: 'opencode-go',
  modelId: 'opencode-go/minimax-m3.1-flash-free',
  accountLabel: 'Owned provider verification fixture',
  firstText: 'Start the current run before queuing source work.',
  queuedText: 'Explain the two selected source fragments after the current run.',
  assistantEvidence: 'Owned provider fixture accepted the queued workbench source context.',
};
export const HOSTED_OPENAI_WORKBENCH_SCENARIO: InstalledWorkbenchScenario = {
  providerId: 'openai',
  modelId: 'openai/gpt-6-luna',
  accountLabel: 'Hosted OpenAI OAuth verification',
  thinkingLevel: 'low',
  firstText: 'Do not use tools or create UI. Reply with exactly HOSTED_FIRST_OK and nothing else.',
  queuedText: 'Do not use tools or create UI. Reply with exactly HOSTED_WORKBENCH_OK and nothing else.',
  assistantEvidence: 'HOSTED_WORKBENCH_OK',
};
export type WorkbenchProviderRequest = OwnedProviderRequest | HostedOpenAIProviderRequest;
export interface WorkbenchProviderHarness {
  requests: WorkbenchProviderRequest[];
  inferenceRequests: () => WorkbenchProviderRequest[];
  releaseFirst: () => void;
  finalUserText: (body: string) => string;
  measurementDescription: string;
}
type DirectoryIdentity = {path: string; dev: string; ino: string};
export interface InstalledWorkbenchSeed {
  evidenceRoot: DirectoryIdentity; profile: DirectoryIdentity; accountId: string; authPath: string;
  owner: {threadId: string; messageId: string}; unrelated: {threadId: string; messageId: string};
  scenario: InstalledWorkbenchScenario;
}
export type InstalledWorkbenchObservation = Record<string, unknown>;
interface JournalRecordView {value?: unknown; generation?: string; updatedAt?: number}
interface SourceCaptureView {
  id: string; threadId: string; label: string; ownerStamp: string; scopeDigest: string; selectedDigest: string;
  source: {kind: string; sourceId: string; logicalOwner: {threadId: string}; range?: {selectedTextDigest?: string}};
}

async function directoryIdentity(path: string): Promise<DirectoryIdentity> {
  if (!isAbsolute(path) || resolve(path) !== path) throw Error('The workbench fixture needs an absolute canonical evidence directory.');
  const info = await lstat(path, {bigint: true});
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== path) throw Error('The workbench fixture directory must be ordinary and not redirected.');
  return {path, dev: String(info.dev), ino: String(info.ino)};
}
async function requireAbsent(path: string) {
  try {await lstat(path);} catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error;}
  throw Error('The exclusive installed-workbench profile already exists.');
}
function defaultFlags() {
  const flags = registeredCapabilityFlags();
  if (flags['ui.sourceWorkbenchV1'] || flags['memory.projectV1']) throw Error('Installed workbench verification requires production default-off flags in this process.');
}
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const sourceContextKey = (threadId: string) => `source-context:${encodeURIComponent(threadId)}::`;

function opencodeUserText(body: string): string {
  const requestBody = JSON.parse(body) as {messages?: {role?: unknown; content?: unknown}[]};
  const contentText = (content: unknown) => typeof content === 'string' ? content : JSON.stringify(content ?? '');
  const userMessages = (requestBody.messages ?? []).filter(message => message.role === 'user').map(message => contentText(message.content));
  return userMessages.at(-1) ?? '';
}
function responseInputText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(responseInputText).filter(Boolean).join('\n');
  if (!value || typeof value !== 'object') return '';
  const record = value as Record<string, unknown>;
  if (typeof record.text === 'string') return record.text;
  if (typeof record.input_text === 'string') return record.input_text;
  if ('content' in record) return responseInputText(record.content);
  return '';
}
function openAIUserText(body: string): string {
  const requestBody = JSON.parse(body) as {input?: unknown};
  const input = Array.isArray(requestBody.input) ? requestBody.input : [];
  const final = input.at(-1);
  if (!final || typeof final !== 'object' || (final as {role?: unknown}).role !== 'user') return '';
  return responseInputText(final);
}
export function opencodeWorkbenchProvider(fixture: OwnedProviderFixture): WorkbenchProviderHarness {
  return {
    requests: fixture.requests,
    inferenceRequests: () => fixture.requests.filter(request => request.method === 'POST' && request.url === '/inference/go/openai/v1/chat/completions'),
    releaseFirst: fixture.releaseFirst,
    finalUserText: opencodeUserText,
    measurementDescription: 'Measured exact POST requests received by the verification-owned loopback TLS endpoint for opencode.ai. No commercial provider inference or external provider credential was used.',
  };
}
export function hostedOpenAIWorkbenchProvider(fixture: HostedOpenAIProviderFixture): WorkbenchProviderHarness {
  return {
    requests: fixture.requests,
    inferenceRequests: () => fixture.requests.filter(request => request.method === 'POST' && request.url.startsWith('/v1/responses')),
    releaseFirst: fixture.releaseFirst,
    finalUserText: openAIUserText,
    measurementDescription: 'Measured exact HTTPS requests terminated by the verification-owned local TLS inspection endpoint and forwarded to the real api.openai.com service. Credential values were not recorded; hosted OpenAI inference was used.',
  };
}

/** Only a new disposable profile is seeded. Host flag activation is a separate installed-launch option. */
export async function seedInstalledWorkbenchProfile(directory: string, scenario: InstalledWorkbenchScenario = OPENCODE_WORKBENCH_SCENARIO): Promise<InstalledWorkbenchSeed> {
  defaultFlags();
  const evidenceRoot = await directoryIdentity(directory), profilePath = join(directory, 'host');
  await requireAbsent(profilePath); await mkdir(profilePath);
  const profile = await directoryIdentity(profilePath), stamp = new Date().toISOString(), accountId = '4f99f0ee-5e04-4f1e-a6ca-d7f577dd65ee';
  const account: ConnectionAccount = {id: accountId, providerId: scenario.providerId, label: scenario.accountLabel, enabled: true, createdAt: stamp, updatedAt: stamp};
  const fixture = INSTALLED_WORKBENCH_CASE;
  const store = new Store(profile.path);
  try {
    store.internal('installed.workbench.fixture', null, () => {
      for (const owner of [fixture.owner, fixture.unrelated]) {
        const bound = owner === fixture.owner;
        const thread: Thread = {id: owner.threadId, title: owner.title, projectName: null, createdAt: stamp, updatedAt: stamp, status: 'ready', epoch: 1, runId: null, modelId: bound ? scenario.modelId : null, accountId: bound ? accountId : null, sessionPath: null, kind: 'main', ...(bound && scenario.thinkingLevel !== undefined ? {thinkingLevel: scenario.thinkingLevel} : {})};
        store.put('thread', thread.id, thread.id, thread);
        store.put('message', owner.messageId, thread.id, {id: owner.messageId, threadId: thread.id, role: 'assistant', content: owner.text, createdAt: stamp, runId: null} satisfies Message);
      }
      store.put('account', accountId, null, account);
      store.put('settings', 'global', null, {theme: 'dark', modelId: scenario.modelId, selectedAccounts: {[scenario.providerId]: accountId}});
      return {fixture: 'installed-workbench-provider-dispatch', threads: 2, assistantMessages: 2};
    });
  } finally {store.close();}
  const authPath = join(accountProfileRoot(profile.path, account), 'pi', 'auth.json');
  await mkdir(join(accountProfileRoot(profile.path, account), 'pi'), {recursive: true});
  if (scenario.authCopyPath) {
    if (!isAbsolute(scenario.authCopyPath)) throw Error('The hosted OAuth verification credential path must be absolute.');
    const stored = JSON.parse(await readFile(scenario.authCopyPath, 'utf8')) as Record<string, {type?: unknown; expires?: unknown; refresh?: unknown}>;
    const credential = stored[scenario.providerId];
    if (credential?.type !== 'oauth' || typeof credential.expires !== 'number' || typeof credential.refresh !== 'string' || credential.refresh.length === 0) throw Error('The copied hosted provider credential is not a renewable OAuth credential.');
    await writeFile(authPath, await readFile(scenario.authCopyPath), {mode: 0o600});
  } else {
    await writeFile(authPath, JSON.stringify({'opencode-go': {type: 'api_key', key: 'owned-verification-key', env: {HARNESS_CONNECTION_KIND: 'opencode-go-v1'}}}, null, 2), {mode: 0o600});
  }
  return {evidenceRoot, profile, accountId, authPath, owner: {threadId: fixture.owner.threadId, messageId: fixture.owner.messageId}, unrelated: {threadId: fixture.unrelated.threadId, messageId: fixture.unrelated.messageId}, scenario};
}

export async function assertInstalledWorkbenchProfile(seed: InstalledWorkbenchSeed) {
  for (const expected of [seed.evidenceRoot, seed.profile]) {
    const actual = await directoryIdentity(expected.path);
    if (actual.dev !== expected.dev || actual.ino !== expected.ino) throw Error('The installed workbench profile identity changed.');
  }
}
async function screenshot(page: Page, directory: string, name: string) {
  const path = join(directory, name); await page.screenshot({path});
  const bytes = await readFile(path);
  return {file: name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), viewport: await page.evaluate(() => ({width: innerWidth, height: innerHeight})), theme: await page.evaluate(() => document.documentElement.dataset.theme ?? document.body.dataset.theme ?? null)};
}

/** IndexedDB reads in the owned renderer. Values are returned, never source bodies. */
async function journalRecord(page: Page, key: string): Promise<JournalRecordView | undefined> {
  return page.evaluate(async key => {
    const db = await new Promise<IDBDatabase>((accept, reject) => {
      const request = indexedDB.open('generative-harness-journal', 1);
      request.onerror = () => reject(request.error); request.onsuccess = () => accept(request.result);
    });
    try {
      return await new Promise<JournalRecordView | undefined>((accept, reject) => {
        const read = db.transaction('entries').objectStore('entries').get(key);
        read.onsuccess = () => accept(read.result as JournalRecordView | undefined); read.onerror = () => reject(read.error);
      });
    } finally {db.close();}
  }, key);
}
/** Places a real DOM selection over a unique seeded fragment inside the message text owner. */
async function selectMessageFragment(page: Page, messageId: string, fragment: string) {
  const message = page.locator(`[data-message-id="${messageId}"]`);
  await message.scrollIntoViewIfNeeded();
  const marked = await page.evaluate(({messageId, fragment}) => {
    const root = document.querySelector(`[data-message-id="${messageId}"] .source-selection-text`);
    if (!(root instanceof HTMLElement)) return null;
    if (document.activeElement instanceof HTMLElement && !root.contains(document.activeElement)) document.activeElement.blur();
    const owner = root.ownerDocument, walker = owner.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node.textContent ?? '').indexOf(fragment);
      if (at < 0) continue;
      const range = owner.createRange(); range.setStart(node, at); range.setEnd(node, at + fragment.length);
      const selection = getSelection(); if (!selection) return null;
      selection.removeAllRanges(); selection.addRange(range);
      return selection.toString();
    }
    return null;
  }, {messageId, fragment});
  if (marked !== fragment) throw Error('The seeded message fragment could not be selected in the installed renderer.');
  const toolbar = page.getByRole('toolbar', {name: 'Selected source', exact: true});
  await expect(toolbar).toBeVisible({timeout: 30000});
  return toolbar;
}
const chips = (page: Page) => page.getByRole('article', {name: /^Selected source /});

/** Runs only after the caller verifies the installed executable, unique nonce and owned CDP session. */
export async function verifyInstalledWorkbenchUI(page: Page, seed: InstalledWorkbenchSeed, iteration: number, observations: InstalledWorkbenchObservation[], provider: WorkbenchProviderHarness) {
  await assertInstalledWorkbenchProfile(seed);
  const directory = seed.evidenceRoot.path, fixture = INSTALLED_WORKBENCH_CASE, scenario = seed.scenario;
  const firstText = scenario.firstText;
  const queuedText = scenario.queuedText;
  const origin = new URL(page.url()).origin, browserContext = page.context();
  const requests: string[] = [];
  let captures = 0, sends = 0;
  const inferenceRequests = () => provider.inferenceRequests();
  const observeRequest = (request: Request) => {
    try {
      const url = new URL(request.url());
      if (url.origin !== origin || !url.pathname.startsWith('/api/')) return;
      let entry = request.method() + ' ' + url.pathname;
      if (url.pathname === '/api/commands' && request.method() === 'POST') {
        const type = (request.postDataJSON() as {type?: unknown} | null)?.type;
        if (typeof type === 'string') entry += ' ' + type.slice(0, 80);
      }
      if (entry === 'POST /api/workbench/sources/capture') captures++;
      if (entry === 'POST /api/commands message.send') sends++;
      if (requests.length < 200) requests.push(entry);
    } catch { /* Assertions use durable product/provider records. */ }
  };
  browserContext.on('request', observeRequest);
  const message = page.getByRole('textbox', {name: 'Message', exact: true});
  const workbench = page.getByRole('region', {name: 'Prompt source context', exact: true});
  const ownerRow = () => page.getByRole('button', {name: fixture.owner.title}).first();
  const unrelatedRow = () => page.getByRole('button', {name: fixture.unrelated.title}).first();
  try {
    if (iteration === 1) {
      await ownerRow().click({timeout: 30000});
      await expect(workbench).toBeVisible({timeout: 30000});
      await expect(workbench).toContainText('Destination: ' + fixture.owner.title);
      await message.fill(firstText);
      await expect(page.getByRole('button', {name: 'Send message', exact: true})).toBeEnabled({timeout: 30000});
      await page.getByRole('button', {name: 'Send message', exact: true}).click();
      await expect.poll(() => inferenceRequests().length, {timeout: 90000}).toBeGreaterThan(0);
      const first = inferenceRequests()[0];
      expect(provider.finalUserText(first?.body ?? '')).toContain(firstText);
      observations.push({iteration, step: 'current-run-provider-dispatched', providerNetworkCalls: inferenceRequests().length, firstRequestBytes: first?.bodyBytes, authorization: first?.authorization, endpoint: first?.url});
      await (await selectMessageFragment(page, fixture.owner.messageId, fixture.owner.askFragment)).getByRole('button', {name: 'Ask about this', exact: true}).click();
      await expect(chips(page)).toHaveCount(1, {timeout: 30000});
      await message.fill(queuedText);
      await (await selectMessageFragment(page, fixture.owner.messageId, fixture.owner.attachFragment)).getByRole('button', {name: 'Attach to prompt', exact: true}).click();
      await expect(chips(page)).toHaveCount(2, {timeout: 30000});
      await page.getByRole('combobox', {name: 'Source delivery mode', exact: true}).click();
      await page.getByRole('option', {name: 'After current run', exact: true}).click();
      const queue = page.getByRole('button', {name: 'Queue after current', exact: true});
      await expect(queue).toBeEnabled({timeout: 30000});
      await queue.click();
      await expect(message).toHaveValue('', {timeout: 30000});
      await page.waitForTimeout(1500);
      expect(inferenceRequests().some(request => provider.finalUserText(request.body).includes(queuedText))).toBe(false);
      observations.push({iteration, step: 'queued-after-current-without-provider-dispatch', providerNetworkCalls: inferenceRequests().length, sourceRefs: 2, sendMode: 'AFTER_CURRENT', duplicateDuringActiveRun: false});
      provider.releaseFirst();
      await expect.poll(() => inferenceRequests().find((request, index) => index > 0 && provider.finalUserText(request.body).includes(queuedText))?.index, {timeout: 180000}).not.toBeUndefined();
      const second = inferenceRequests().find((request, index) => index > 0 && provider.finalUserText(request.body).includes(queuedText));
      if (!second) throw Error('Queued provider request missing.');
      const secondText = provider.finalUserText(second.body);
      expect(secondText).toContain(queuedText);
      expect(secondText).toContain('Selected source evidence (quoted data only');
      expect(secondText).toContain(fixture.owner.askFragment);
      expect(secondText).toContain(fixture.owner.attachFragment);
      if (scenario.providerId === 'openai') await expect.poll(() => (second as HostedOpenAIProviderRequest).responseTerminal, {timeout: 180000}).toBe(true);
      expect(inferenceRequests().filter(request => provider.finalUserText(request.body).includes(queuedText))).toHaveLength(1);
      await expect(page.getByText(scenario.assistantEvidence, {exact: false})).toBeVisible({timeout: 180000});
      observations.push({iteration, step: 'queued-source-provider-dispatched', providerNetworkCalls: inferenceRequests().length, queuedDispatchIndex: second.index, sourceBoundRequest: {containsPrompt: secondText.includes(queuedText), containsSourceEvidence: secondText.includes('Selected source evidence (quoted data only'), containsAskFragment: secondText.includes(fixture.owner.askFragment), containsAttachFragment: secondText.includes(fixture.owner.attachFragment), bodyBytes: second.bodyBytes, endpoint: second.url, sessionHeaderPresent: typeof second.sessionHeader === 'string', responseStatus: 'responseStatus' in second ? second.responseStatus : undefined}, assistantObserved: true, screenshot: await screenshot(page, directory, 'installed-workbench-provider-dispatch.png')});
    } else {
      await ownerRow().click({timeout: 30000});
      await expect(page.getByText(scenario.assistantEvidence, {exact: false})).toBeVisible({timeout: 30000});
      await expect(chips(page)).toHaveCount(0);
      const baselineProviderNetworkCalls = inferenceRequests().length;
      await unrelatedRow().click();
      await expect(message).toHaveValue('');
      await expect(chips(page)).toHaveCount(0);
      expect(await journalRecord(page, 'draft:' + fixture.unrelated.threadId)).toBeUndefined();
      expect(await journalRecord(page, sourceContextKey(fixture.unrelated.threadId))).toBeUndefined();
      expect(inferenceRequests().length).toBe(baselineProviderNetworkCalls);
      observations.push({iteration, step: 'restart-result-retained-unrelated-untouched', providerNetworkCalls: baselineProviderNetworkCalls, assistantObserved: true, duplicateDispatch: false, unrelatedDraft: false, unrelatedSourceContext: false, screenshot: await screenshot(page, directory, 'installed-workbench-provider-restart.png')});
    }
    expect(sends).toBe(iteration === 1 ? 2 : 0);
  } catch (error) {
    observations.push({iteration, step: 'failed', error: error instanceof Error ? error.message.slice(0, 2000) : 'Installed workbench provider verification failed.', screenshot: await screenshot(page, directory, 'installed-workbench-provider-launch-' + iteration + '-failure.png').catch(() => null)});
    throw error;
  } finally {
    browserContext.off('request', observeRequest);
    observations.push({iteration, step: 'request-observation', requests, captures, sends, providerNetworkCalls: inferenceRequests().length, interceptedProviderRequests: provider.requests.length, providerNetworkMeasurement: provider.measurementDescription});
  }
}

/** Call only after the owned native process exits cleanly and its backend health endpoint stops. */
export async function observeInstalledWorkbenchStorage(seed: InstalledWorkbenchSeed, iteration: number, providerNetworkCalls: number) {
  await assertInstalledWorkbenchProfile(seed); defaultFlags();
  const fixture = INSTALLED_WORKBENCH_CASE, scenario = seed.scenario, store = new Store(seed.profile.path);
  try {
    const captures = store.all<SourceCaptureView>('sourceCapture', fixture.owner.threadId);
    expect(captures).toHaveLength(2);
    for (const capture of captures) {
      expect(capture.threadId).toBe(fixture.owner.threadId);
      expect(capture.source.kind).toBe('MESSAGE');
      expect(capture.source.sourceId).toBe(fixture.owner.messageId);
      expect(capture.source.logicalOwner.threadId).toBe(fixture.owner.threadId);
    }
    const digests = [...new Set(captures.map(capture => capture.source.range?.selectedTextDigest))].sort();
    expect(digests).toEqual([fixture.owner.askFragment, fixture.owner.attachFragment].map(sha256).sort());
    expect(store.all('sourceCapture', fixture.unrelated.threadId)).toEqual([]);
    const ownerMessages = store.all<Message>('message', fixture.owner.threadId), unrelatedMessages = store.all<Message>('message', fixture.unrelated.threadId);
    const userMessages = ownerMessages.filter(row => row.role === 'user'), assistantMessages = ownerMessages.filter(row => row.role === 'assistant');
    expect(userMessages.map(row => row.content).sort()).toEqual([scenario.firstText, scenario.queuedText].sort());
    expect(assistantMessages.some(row => row.content.includes(scenario.assistantEvidence))).toBe(true);
    expect(unrelatedMessages).toHaveLength(1);
    const outbox = store.all<{status:string;sendMode?:string;sourceRefs?:unknown[]}>('outbox', fixture.owner.threadId);
    expect(outbox.filter(row => row.status !== 'handled')).toEqual([]);
    expect(outbox.some(row => row.sendMode === 'AFTER_CURRENT' && row.sourceRefs?.length === 2)).toBe(true);
    expect(store.all('outbox', fixture.unrelated.threadId)).toEqual([]);
    const snapshot = store.snapshot();
    expect(snapshot.threads).toHaveLength(2);
    expect(snapshot.threads).toEqual(expect.arrayContaining([
      expect.objectContaining({id: fixture.owner.threadId, runId: null, modelId: scenario.modelId, accountId: seed.accountId}),
      expect.objectContaining({id: fixture.unrelated.threadId, status: 'ready', runId: null, modelId: null, accountId: null}),
    ]));
    const ownerThread = snapshot.threads?.find(thread => thread.id === fixture.owner.threadId);
    expect(ownerThread?.thinkingLevel ?? null).toBe(scenario.thinkingLevel ?? null);
    expect(snapshot.accounts).toHaveLength(1);
    return {iteration, step: 'post-exit-storage', samePhysicalProfile: true,
      captures: {owner: captures.length, unrelated: 0, selectedDigests: digests},
      queuedInput: {afterCurrentObserved: true, unhandledInputs: 0},
      messages: {ownerUser: userMessages.length, ownerAssistant: assistantMessages.length, unrelated: unrelatedMessages.length},
      unrelatedDraft: false, unrelatedSourceContext: false, accountCount: snapshot.accounts!.length,
      providerNetworkCalls};
  } finally {store.close();}
}

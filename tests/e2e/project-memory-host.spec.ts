import type { Locator, Page } from '@playwright/test';
import { mkdir, lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { memoryPreparedRequestSchema, type MemoryPreparedRequest, type MemoryTombstoneV1 } from '../../packages/contracts/project-memory.ts';
import { WorkspaceRepository } from '../../packages/core/workspace-layout.ts';
import type { Thread } from '../../packages/contracts/index.ts';
import { modelRequestObservationV1Schema, type ModelRequestObservationV1 } from '../../packages/contracts/model-request.ts';
import { MEMORY_STUDY_POLICY, runMemoryStudy } from '../../evals/project-memory-study.ts';
import { COMPACTION_COST_FAILURE, COMPACTION_HISTORY_PROMPT, COMPACTION_TAIL_PROMPT, MEMORY_CLAIM, MEMORY_FIXTURE_LABEL, MEMORY_HOST_PAGE_URL, MEMORY_HOST_URL, MEMORY_LAUNCH_TOKEN, MEMORY_SOURCE, MEMORY_SOURCE_PROMPT, type MemoryHostFixture, test, expect } from '../project-memory-host-fixture.ts';

const review = (page: Page) => page.getByRole('dialog', { name: 'Project memory', exact: true });
const inspector = (page: Page) => page.getByRole('dialog', { name: 'Context inspector', exact: true });
const composer = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
const memoryResponseTimeout = process.env.CI ? 60_000 : 10_000;
const memoryName = (text = MEMORY_CLAIM) => {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length > 48 ? `${normalized.slice(0, 48).trimEnd()}…` : normalized;
};
const memoryAction = (action: string, text = MEMORY_CLAIM) => `${action} memory “${memoryName(text)}”`;
const memorySource = (index = 1, text = MEMORY_CLAIM) => `View pinned source ${index} for memory “${memoryName(text)}”`;
const memoryRow = (root: Page | Locator, itemId: string) => root.locator(`[data-memory-item-id="${itemId}"]`);
async function writeDraft(page: Page, prompt: string) {
  const picker = page.getByRole('dialog', { name: 'Select project', exact: true });
  if (await picker.isVisible()) { await page.keyboard.press('Escape'); await expect(picker).toHaveCount(0); }
  // Use the normal pointer gesture after modal focus restoration. A bare fill
  // can race the launcher's queued focus without delivering an input event.
  await composer(page).click(); await composer(page).fill(prompt);
  await expect(composer(page)).toHaveValue(prompt);
}
async function openProjectOverview(page: Page) {
  const panel = page.getByRole('region', { name: 'Project overview', exact: true });
  if (!await panel.isVisible()) await page.getByRole('button', { name: /Select project$/ }).click();
  await expect(panel).toBeVisible();
  return panel;
}
async function closeReviewForThreadChange(page: Page) {
  await review(page).getByRole('button', {name: 'Close dialog', exact: true}).click();
  await expect(review(page)).toHaveCount(0);
  const picker = page.getByRole('dialog', {name: 'Select project', exact: true});
  if (await picker.isVisible()) {
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
  }
}
async function openReview(page: Page) {
  await openProjectOverview(page);
  await page.getByRole('button', { name: 'Project memory', exact: true }).click();
  await expect(review(page).getByRole('tab', { name: 'Accepted', exact: true })).toBeVisible();
}
async function preview(page: Page, memoryHost: MemoryHostFixture, threadId: string, prompt: string): Promise<MemoryPreparedRequest> {
  await writeDraft(page, prompt);
  const observedBefore = memoryHost.preparedResponses.length;
  const response = page.waitForResponse(value => {
    if (!value.url().endsWith('/memory/requests/prepare') || value.request().method() !== 'POST') return false;
    const body = value.request().postDataJSON() as { threadId?: unknown; prompt?: unknown } | null;
    return body?.threadId === threadId && body.prompt === prompt;
  }, { timeout: memoryResponseTimeout });
  await page.getByRole('button', { name: 'Inspect context usage', exact: true }).click();
  const result = await response; expect(result.status()).toBe(200);
  expect(memoryHost.preparedResponseCaptureError).toBeNull();
  const observations = memoryHost.preparedResponses.slice(observedBefore).filter(value => value.url === new URL(result.url()).pathname && value.threadId === threadId && value.prompt === prompt);
  expect(observations).toHaveLength(1);
  expect(observations[0]).toMatchObject({ status: 200, captureError: null });
  const prepared = memoryPreparedRequestSchema.parse(observations[0]!.response);
  await expect(inspector(page)).toContainText('Prepared for the current draft.');
  await expect(inspector(page)).toContainText(`Request ${prepared.requestId}`);
  return prepared;
}

async function connectMemoryProject(page: Page, memoryHost: MemoryHostFixture) {
  await page.goto(MEMORY_HOST_PAGE_URL);
  await expect(composer(page)).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toHaveText(MEMORY_FIXTURE_LABEL);
  expect((await page.context().cookies()).find(cookie => cookie.name === 'harness_session')).toMatchObject({ httpOnly: true, sameSite: 'Strict' });
  expect(await page.evaluate(async () => (await fetch('/api/snapshot', { credentials: 'omit' })).status)).toBe(401);

  await page.getByRole('button', { name: 'New thread', exact: true }).click();
  await page.getByRole('button', { name: 'Add project', exact: true }).click();
  const connection = page.getByRole('dialog', { name: 'Connect project', exact: true });
  const projectName = 'Memory lifecycle project';
  await connection.getByRole('textbox', { name: 'Project name', exact: true }).fill(projectName);
  await connection.getByRole('textbox', { name: 'Local folder', exact: true }).fill(memoryHost.projectPath);
  await connection.getByRole('button', { name: 'Connect project', exact: true }).click();
  await expect(connection).toHaveCount(0);
  await expect(page.locator('.composer').getByRole('button', { name: /Select project$/})).toHaveText(projectName);
  await expect(page.getByRole('dialog', { name: 'Select project', exact: true })).toHaveCount(0);
  await expect.poll(() => memoryHost.store.snapshot().threads.length).toBe(1);
  const thread = memoryHost.store.snapshot().threads[0]!;
  expect(thread).toMatchObject({ projectId: expect.any(String), projectName });
  expect(memoryHost.store.get('workspaceProject', thread.projectId!)).toMatchObject({
    id: thread.projectId, name: projectName, authority: { kind: 'local' },
  });
  return thread;
}

async function createMemoryProject(page: Page, memoryHost: MemoryHostFixture) {
  const thread = await connectMemoryProject(page, memoryHost);
  await openReview(page);
  await expect(review(page)).toContainText('Not enabled for this project');
  await review(page).getByRole('checkbox', { name: thread.title, exact: true }).check();
  await review(page).getByRole('button', { name: 'Enable for this project', exact: true }).click();
  await expect(review(page)).toContainText('Enabled for this project');
  expect((await memoryHost.memory(thread.id)).sourceThreadIds).toEqual([thread.id]);
  await review(page).getByRole('button', { name: 'Close dialog', exact: true }).click();

  await writeDraft(page, MEMORY_SOURCE_PROMPT);
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.getByText(MEMORY_SOURCE, { exact: true })).toBeVisible();
  await expect.poll(async () => (await memoryHost.memory(thread.id)).items.length).toBe(1);
  const proposed = (await memoryHost.memory(thread.id)).items[0]!.item;
  expect(proposed).toMatchObject({ state: 'PROPOSED', text: MEMORY_CLAIM, assertedBy: { kind: 'AGENT' } });
  expect(memoryHost.extractions).toHaveLength(1);
  expect(memoryHost.extractions[0]!.deliveries[0]).toMatchObject({ accountId: null, resources: [], sessionPath: null });
  expect(memoryHost.extractions[0]!.deliveries[0].threadId).not.toBe(thread.id);
  await expect.poll(() => memoryHost.extractions[0]!.disposed).toBe(true);
  return { thread, proposed };
}

test('memory launcher follows the real project-root connection transition', async ({page, memoryHost}) => {
  const created = await memoryHost.service.command({id: 'memory-launcher-thread-setup', type: 'thread.create', payload: {projectName: 'Memory launcher project'}});
  new WorkspaceRepository(memoryHost.store).migrateProjects();
  const setup = created.result as Thread;
  const migrated = memoryHost.store.get<Thread>('thread', setup.id)!;
  expect(migrated.projectId).toBeTruthy();
  await page.goto(MEMORY_HOST_PAGE_URL);
  await expect(composer(page)).toBeVisible();
  await page.locator(`[data-thread-id="${setup.id}"] .thread-item`).click();
  await openProjectOverview(page);
  const open = page.getByRole('button', {name: 'Project memory', exact: true});
  await expect(open).toBeDisabled();
  const memoryReads = () => memoryHost.requests.filter(request => request.url.includes('/memory')).length;
  const before = memoryReads();
  await open.evaluate((button: HTMLButtonElement) => button.click());
  expect(memoryReads()).toBe(before);

  await page.getByRole('button', {name: 'Connect this project to a local folder', exact: true}).click();
  const connection = page.getByRole('dialog', {name: 'Connect project', exact: true});
  await connection.getByRole('textbox', {name: 'Project name', exact: true}).fill('Memory launcher project');
  await connection.getByRole('textbox', {name: 'Local folder', exact: true}).fill(memoryHost.projectPath);
  await connection.getByRole('button', {name: 'Connect project', exact: true}).click();
  await expect(connection).toHaveCount(0);
  await openProjectOverview(page);
  await expect(open).toBeEnabled();
  await open.press('Enter');
  await expect(review(page)).toBeVisible();
  await expect(review(page).getByRole('tab', {name: 'Accepted', exact: true})).toBeVisible();
});

test('R10-M05 empty review tabs, composition guard and composer draft use the actual App surface', async ({page, memoryHost}, info) => {
  const thread = await connectMemoryProject(page, memoryHost);
  await openProjectOverview(page);
  const open = page.getByRole('button', {name: 'Project memory', exact: true});
  await expect(open).toBeEnabled(); await open.press('Enter');
  await expect(review(page)).toBeVisible();
  await expect(review(page)).toContainText('Not enabled for this project');
  await expect(review(page).getByRole('button', {name: 'Enable for this project', exact: true})).toBeDisabled();
  expect((await memoryHost.memory(thread.id)).sourceThreadIds).toEqual([]);
  await expect(review(page).locator('fieldset', {hasText: 'Choose source conversations'}).getByRole('checkbox')).toHaveCount(1);
  await expect(review(page).locator('fieldset', {hasText: 'Choose source conversations'}).getByRole('checkbox').first()).not.toBeChecked();

  const tab = (name: 'Accepted' | 'Proposals' | 'Conflicts' | 'Deleted history') => review(page).getByRole('tab', {name, exact: true});
  const expectTab = async (name: 'Accepted' | 'Proposals' | 'Conflicts' | 'Deleted history', empty: string) => {
    await expect(tab(name)).toHaveAttribute('aria-selected', 'true');
    await expect(tab(name)).toBeFocused();
    await expect(review(page).getByRole('tabpanel')).toContainText(empty);
  };
  await tab('Accepted').focus();
  await expectTab('Accepted', 'No accepted memories.');
  await page.keyboard.press('ArrowRight'); await expectTab('Proposals', 'No proposals memories.');
  await page.keyboard.press('End'); await expectTab('Deleted history', 'No deleted memories.');
  await page.keyboard.press('ArrowLeft'); await expectTab('Conflicts', 'No conflicts memories.');
  await page.keyboard.press('Home'); await expectTab('Accepted', 'No accepted memories.');

  await page.evaluate(() => {
    const element = document.activeElement;
    if (!element) throw new Error('The memory tab lost focus before composition.');
    element.dispatchEvent(new CompositionEvent('compositionstart', {data: 'あ', bubbles: true, cancelable: true}));
    element.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', isComposing: true, bubbles: true, cancelable: true}));
  });
  await expectTab('Accepted', 'No accepted memories.');
  await page.evaluate(() => document.activeElement?.dispatchEvent(new CompositionEvent('compositionend', {data: 'あ', bubbles: true, cancelable: true})));
  await page.keyboard.press('ArrowRight'); await expectTab('Proposals', 'No proposals memories.');

  await review(page).getByRole('button', {name: 'Close dialog', exact: true}).click();
  const draft = 'メモリ 保存ドラフト';
  await writeDraft(page, draft);
  await openReview(page);
  await expect(tab('Accepted')).toHaveAttribute('aria-selected', 'true');
  await review(page).getByRole('button', {name: 'Close dialog', exact: true}).click();
  await expect(composer(page)).toHaveValue(draft);
  const image = info.outputPath('memory-r10-empty-keyboard-composition.png');
  await page.screenshot({path: image, fullPage: true});
  await info.attach('memory-r10-empty-keyboard-composition-receipt', {body: Buffer.from(JSON.stringify({
    cases: ['R10-M05-02 partial', 'R10-M05-08 partial', 'R10-M05-09 partial'],
    threadId: thread.id,
    observed: ['all four empty memory tab states', 'empty authorized source conversation set with no fabricated selection or action', 'roving tab aria-selected and focus together', 'composition keydown did not navigate', 'ordinary composer draft survived review open/close'],
    scope: 'Actual browser App through the real memory host fixture. This receipt does not close the complete R10 rows and does not claim installed Windows coverage.'
  }, null, 2)), contentType: 'application/json'});
});

test('R10-M05 denied mutation preserves a dirty source-selection draft without mutation', async ({page, memoryHost}, info) => {
  const {thread, proposed} = await createMemoryProject(page, memoryHost);
  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  await review(page).locator('summary', {hasText: 'Source conversations'}).click();
  const source = review(page).locator('input[type="checkbox"]').first();
  await source.uncheck();
  await expect(source).not.toBeChecked();
  const scope = (await memoryHost.memory(thread.id)).scope;
  const status = await page.evaluate(async ({projectId, scope, itemId, revision}) => {
    const response = await fetch(`/api/projects/${projectId}/memory/actions`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({commandId: crypto.randomUUID(), scope, operation: {action: 'accept', itemId, baseRevision: revision}})});
    return response.status;
  }, {projectId: thread.projectId, scope, itemId: proposed.id, revision: proposed.revision});
  expect(status).toBe(403);
  const authorizedRejection = async (body: Record<string, unknown>) => await page.evaluate(async body => {
    const launchToken = new URLSearchParams(location.hash.slice(1)).get('launch');
    const bootstrap = await (await fetch('/api/bootstrap', {credentials: 'same-origin', headers: launchToken ? {'x-harness-launch': launchToken} : undefined})).json() as {csrfToken: string};
    const response = await fetch(`/api/projects/${(body.scope as {projectId: string}).projectId}/memory/actions`, {method: 'POST', headers: {'content-type': 'application/json', 'x-harness-csrf': bootstrap.csrfToken}, body: JSON.stringify(body)});
    return response.status;
  }, body);
  const foreign = {...scope, threadId: 'foreign-thread', accountId: 'foreign-account'};
  expect(await authorizedRejection({commandId: crypto.randomUUID(), scope: foreign, operation: {action: 'accept', itemId: proposed.id, baseRevision: proposed.revision}})).toBe(403);
  const staleOperation = {action: 'accept' as const, itemId: proposed.id, baseRevision: 0};
  const staleStatuses = [await authorizedRejection({commandId: crypto.randomUUID(), scope, operation: staleOperation}), await authorizedRejection({commandId: crypto.randomUUID(), scope, operation: staleOperation})];
  expect(staleStatuses).toEqual([400, 400]);
  expect((await memoryHost.memory(thread.id)).items[0]!.item.state).toBe('PROPOSED');
  await expect(source).not.toBeChecked();
  await review(page).getByRole('button', {name: 'Refresh', exact: true}).click();
  await expect(memoryRow(review(page), proposed.id)).toContainText('Proposed · revision 1');
  await expect(source).not.toBeChecked();
  expect(memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions') && request.status === 200 && (request.body as {operation?: {action?: string}})?.operation?.action === 'accept')).toHaveLength(0);
  await info.attach('memory-r10-denied-source-draft-receipt', {body: Buffer.from(JSON.stringify({cases:['R10-M05-03 partial'],itemId:proposed.id,observed:['real unauthenticated mutation rejected with 403','foreign-scope mutation rejected with 403','stale revision retry rejected twice with HTTP 400 without silent approval','zero unauthorized Store mutation','same-owner dirty source-selection draft retained through denial and refresh'],unexecuted:['installed Windows row'],scope:'Actual browser App and real host HTTP/CSRF boundary with scripted runtime. No installed claim.'},null,2)),contentType:'application/json'});
});

test('R10-M05 loading refresh keeps controls honest and invalidates the earlier read', async ({page, memoryHost}, info) => {
  const {proposed} = await createMemoryProject(page, memoryHost);
  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  const row = memoryRow(review(page), proposed.id);
  await expect(row).toContainText('Proposed · revision 1');
  const release = memoryHost.holdMemoryReads();
  try {
    await review(page).getByRole('button', {name: 'Refresh', exact: true}).click();
    await expect(review(page)).toContainText('Refreshing project memory…');
    await expect(review(page).getByRole('button', {name: 'Export redacted JSON', exact: true})).toBeDisabled();
    await expect(row.getByRole('button', {name: memoryAction('Accept'), exact: true})).toBeDisabled();
    await expect(review(page).getByRole('button', {name: 'Disable for this project', exact: true})).toBeDisabled();
    await review(page).getByRole('tab', {name: 'Proposals', exact: true}).focus();
    await page.keyboard.press('End');
    await expect(review(page).getByRole('tab', {name: 'Deleted history', exact: true})).toBeFocused();
    await expect(review(page).getByRole('tab', {name: 'Deleted history', exact: true})).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Home');
    await expect(review(page).getByRole('tab', {name: 'Accepted', exact: true})).toBeFocused();
    await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
    await review(page).getByRole('button', {name: 'Refresh', exact: true}).click();
    await expect(review(page)).toContainText('Refreshing project memory…');
  } finally {
    release();
  }
  await expect(row).toContainText('Proposed · revision 1');
  await expect(review(page)).not.toContainText('Refreshing project memory…');
  await expect(review(page)).not.toContainText('Project memory changed owner');
  expect(memoryHost.memoryReadHoldEntered).toBe(2);
  expect(memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length).toBe(1);
  await info.attach('memory-r10-loading-refresh-receipt', {body: Buffer.from(JSON.stringify({cases:['R10-M05-01 partial'],observed:['held actual current-owner refresh response','loading status visible','mutation/export/source controls disabled','keyboard tab traversal remained available','the second explicit refresh was admitted while mutation/export controls stayed disabled; the superseding read used the generation/abort guard','only admitted same-owner rows rendered after release'],unexecuted:['foreign-owner/binding-change late response','installed Windows row'],scope:'Actual browser App with memory GET responses held inside the owned host fixture. Scripted runtime; no installed claim.'},null,2)),contentType:'application/json'});
});

test('R10-M05 closing during a held source detail cannot publish the late response', async ({page, memoryHost}, info) => {
  const {proposed} = await createMemoryProject(page, memoryHost);
  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  const row = memoryRow(review(page), proposed.id);
  const writeCount = memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length;
  const release = memoryHost.holdMemoryReads();
  try {
    await row.getByRole('button', {name: memorySource(), exact: true}).click();
    await expect(review(page)).toContainText('Loading the pinned revision…');
    await review(page).getByRole('button', {name: 'Close dialog', exact: true}).click();
    await expect(review(page)).toHaveCount(0);
  } finally {
    release();
  }
  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  await expect(review(page).getByRole('region', {name: 'Supporting source', exact: true})).toHaveCount(0);
  expect(memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length).toBe(writeCount);
  await info.attach('memory-r10-held-detail-cancel-receipt', {body: Buffer.from(JSON.stringify({cases:['R10-M05-01 partial','R10-M05-06 partial'],itemId:proposed.id,observed:['actual pinned-source detail response was held in the owned host','closing the review during the pending read prevented late detail publication','reopening showed no source detail and zero memory mutation'],unexecuted:['cancelled native export','installed Windows row'],scope:'Actual browser App and real host HTTP read path with scripted runtime. No installed claim.'},null,2)),contentType:'application/json'});
});

test('R10-M05 IME editor input and same-owner draft survive review navigation', async ({page, memoryHost}, info) => {
  const {proposed} = await createMemoryProject(page, memoryHost);
  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  const row = memoryRow(review(page), proposed.id);
  await row.getByRole('button', {name: memoryAction('Edit and accept'), exact: true}).click();
  const editor = review(page).getByRole('textbox', {name: 'Memory text', exact: true});
  const text = 'プロジェクト記憶ドラフト';
  await editor.fill(text);
  await expect(editor).toHaveValue(text);
  await expect(review(page)).toContainText('36 of 2048 UTF-8 bytes');
  const writesBefore = memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length;
  for (const key of ['ArrowRight', 'Enter', 'Escape']) {
    await editor.evaluate((element, key) => {
      element.dispatchEvent(new CompositionEvent('compositionstart', {data: 'プ', bubbles: true, cancelable: true}));
      element.dispatchEvent(new KeyboardEvent('keydown', {key, isComposing: true, bubbles: true, cancelable: true}));
    }, key);
    await expect(editor).toHaveValue(text);
    await expect(review(page)).toBeVisible();
  }
  await editor.evaluate(element => element.dispatchEvent(new CompositionEvent('compositionend', {data: 'プ', bubbles: true, cancelable: true})));
  expect(memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length).toBe(writesBefore);

  await review(page).getByRole('tab', {name: 'Conflicts', exact: true}).click();
  await expect(editor).toHaveValue(text);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  await row.getByRole('button', {name: memorySource(), exact: true}).click();
  await expect(review(page).getByRole('region', {name: 'Supporting source', exact: true})).toContainText(MEMORY_SOURCE);
  await expect(editor).toHaveValue(text);
  await review(page).getByRole('button', {name: 'Close source', exact: true}).click();
  await review(page).getByRole('button', {name: 'Close dialog', exact: true}).click();
  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  await row.getByRole('button', {name: memoryAction('Edit and accept'), exact: true}).click();
  await expect(review(page).getByRole('textbox', {name: 'Memory text', exact: true})).toHaveValue(text);
  expect(memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length).toBe(writesBefore);
  await review(page).getByRole('button', {name: 'Close dialog', exact: true}).click();
  const composerText = 'プロジェクト作曲ドラフト';
  await writeDraft(page, composerText);
  const deliveriesBefore = memoryHost.runtime.deliveries.length;
  for (const key of ['ArrowRight', 'Enter', 'Escape']) {
    await composer(page).evaluate((element, key) => {
      element.dispatchEvent(new CompositionEvent('compositionstart', {data: 'プ', bubbles: true, cancelable: true}));
      element.dispatchEvent(new KeyboardEvent('keydown', {key, isComposing: true, bubbles: true, cancelable: true}));
    }, key);
    await expect(composer(page)).toHaveValue(composerText);
    await expect(composer(page)).toBeFocused();
    expect(memoryHost.runtime.deliveries.length).toBe(deliveriesBefore);
  }
  await composer(page).evaluate(element => element.dispatchEvent(new CompositionEvent('compositionend', {data: 'プ', bubbles: true, cancelable: true})));
  await info.attach('memory-r10-ime-draft-receipt', {body: Buffer.from(JSON.stringify({cases:['R10-M05-08 partial','R10-M05-06 partial'],itemId:proposed.id,observed:['non-Latin composition keydowns did not navigate accept forget send or discard','exact UTF-8 byte count rendered','unsent same-owner editor text survived tab change source inspection close/reopen'],unexecuted:['installed Windows row'],scope:'Actual browser App through real memory host fixture. Synthetic composition events drive the production isComposing guard; no installed claim.'},null,2)),contentType:'application/json'});
});

test('R10-M05 offline retry preserves a same-owner unsent correction through the real host boundary', async ({page, memoryHost}, info) => {
  const {thread, proposed} = await createMemoryProject(page, memoryHost);
  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  const row = memoryRow(review(page), proposed.id);
  await row.getByRole('button', {name: memoryAction('Accept'), exact: true}).click();
  await review(page).getByRole('tab', {name: 'Accepted', exact: true}).click();
  await expect(row).toContainText('Accepted · revision 2');
  await row.getByRole('button', {name: memoryAction('Edit'), exact: true}).click();
  const unsent = 'Offline retry must preserve this unsent correction.';
  await review(page).getByRole('textbox', {name: 'Memory text', exact: true}).fill(unsent);
  await expect(review(page).getByRole('textbox', {name: 'Memory text', exact: true})).toHaveValue(unsent);
  await expect(review(page)).toContainText('51 of 2048 UTF-8 bytes');
  await review(page).locator('summary', {hasText: 'Source conversations'}).click();
  const sourceChoice = review(page).locator('fieldset', {hasText: 'Choose source conversations'}).getByRole('checkbox').first();
  await expect(sourceChoice).toBeChecked();
  await sourceChoice.uncheck();
  await expect(sourceChoice).not.toBeChecked();
  const before = (await memoryHost.memory(thread.id)).items.find(value => value.item.id === proposed.id)!.item;
  const writeCount = memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length;

  await memoryHost.close();
  await review(page).getByRole('button', {name: 'Refresh', exact: true}).click();
  await expect(review(page)).toContainText('Failed to fetch', {timeout: memoryResponseTimeout});
  await expect(review(page).getByRole('textbox', {name: 'Memory text', exact: true})).toHaveValue(unsent);
  await memoryHost.start();
  await review(page).getByRole('button', {name: 'Refresh', exact: true}).click();
  await expect(row).toContainText('Accepted · revision 2');
  await expect(review(page).getByRole('textbox', {name: 'Memory text', exact: true})).toHaveValue(unsent);
  await expect(sourceChoice).not.toBeChecked();
  const after = (await memoryHost.memory(thread.id)).items.find(value => value.item.id === proposed.id)!.item;
  expect(after).toEqual(before);
  expect(memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length).toBe(writeCount);
  const accepted = memoryHost.requests.find(request => request.method === 'POST' && request.url.endsWith('/memory/actions') && request.status === 200 && (request.body as {operation?: {action?: string}})?.operation?.action === 'accept');
  expect(accepted).toBeDefined();
  const replay = await page.evaluate(async bodyParameter => {
    const body = bodyParameter as {scope: {projectId: string}};
    const launchToken = new URLSearchParams(location.hash.slice(1)).get('launch');
    const bootstrap = await (await fetch('/api/bootstrap', {credentials: 'same-origin', headers: launchToken ? {'x-harness-launch': launchToken} : undefined})).json() as {csrfToken: string};
    const send = async () => {
      const response = await fetch((body.scope as {projectId: string}).projectId ? `/api/projects/${(body.scope as {projectId: string}).projectId}/memory/actions` : '', {method: 'POST', headers: {'content-type': 'application/json', 'x-harness-csrf': bootstrap.csrfToken}, body: JSON.stringify(body)});
      return {status: response.status, body: await response.json()};
    };
    return [await send(), await send()];
  }, accepted!.body);
  expect(replay.map(value => value.status)).toEqual([200, 200]);
  expect(replay[0]!.body).toEqual(replay[1]!.body);
  expect(replay[0]!.body).toMatchObject({commandId: (accepted!.body as {commandId?: string}).commandId, result: {itemId: proposed.id, revision: 2}});
  expect((await memoryHost.memory(thread.id)).items.find(value => value.item.id === proposed.id)!.item.revision).toBe(2);
  expect(memoryHost.store.all<{item: {id: string; revision: number}}>('projectMemoryRevision').filter(value => value.item.id === proposed.id && value.item.revision > 2)).toEqual([]);
  await info.attach('memory-r10-offline-retry-receipt', {body: Buffer.from(JSON.stringify({cases:['R10-M05-07 partial','R10-M05-07 idempotency partial'],itemId:proposed.id,observed:['owned host transport stop surfaced error and refresh retry','same-owner unsent correction survived reconnect','dirty source-selection draft survived reconnect','zero mutation during failed refresh'],unexecuted:['installed Windows row'],scope:'Actual browser App and real memory host boundary. No provider fallback or installed claim.'},null,2)),contentType:'application/json'});
});

test('R10-M05 cancel controls do not mutate memory or discard the composer draft', async ({page, memoryHost}, info) => {
  const {thread, proposed} = await createMemoryProject(page, memoryHost);
  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  const initialWriteCount = memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length;
  const row = memoryRow(review(page), proposed.id);
  await row.getByRole('button', {name: memorySource(), exact: true}).click();
  await expect(review(page).getByRole('region', {name: 'Supporting source', exact: true})).toContainText(MEMORY_SOURCE);
  await review(page).getByRole('button', {name: 'Close source', exact: true}).click();
  await expect(review(page).getByRole('region', {name: 'Supporting source', exact: true})).toHaveCount(0);

  await row.getByRole('button', {name: memoryAction('Edit and accept'), exact: true}).click();
  const cancelledEdit = 'This cancelled edit must never be saved.';
  await review(page).getByRole('textbox', {name: 'Memory text', exact: true}).fill(cancelledEdit);
  await review(page).getByRole('button', {name: 'Cancel edit', exact: true}).click();
  await expect(review(page).getByRole('textbox', {name: 'Memory text', exact: true})).toHaveCount(0);
  expect((await memoryHost.memory(thread.id)).items[0]!.item.text).toBe(MEMORY_CLAIM);

  await row.getByRole('button', {name: memoryAction('Forget'), exact: true}).click();
  await expect(review(page).getByRole('region', {name: 'Forget preview', exact: true})).toBeVisible();
  await review(page).getByRole('button', {name: 'Cancel', exact: true}).click();
  await expect(review(page).getByRole('region', {name: 'Forget preview', exact: true})).toHaveCount(0);
  expect((await memoryHost.memory(thread.id)).tombstones).toEqual([]);
  expect(memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length).toBe(initialWriteCount);

  await review(page).getByRole('button', {name: 'Export redacted JSON', exact: true}).click();
  await expect(review(page)).toContainText('Redacted export download started.');
  await expect(review(page).locator('[data-memory-export-status]')).toHaveCount(0);
  await expect(review(page)).not.toContainText('Redacted export downloaded.');

  await review(page).getByRole('button', {name: 'Close dialog', exact: true}).click();
  const draft = 'Composer text survives memory cancellation.';
  await writeDraft(page, draft);
  await openReview(page);
  await review(page).getByRole('button', {name: 'Close dialog', exact: true}).click();
  await expect(page.getByRole('button', {name: 'Project memory', exact: true})).toBeFocused();
  const picker = page.getByRole('dialog', {name: 'Select project', exact: true});
  if (await picker.isVisible()) { await page.keyboard.press('Escape'); await expect(picker).toHaveCount(0); }
  await composer(page).click();
  await expect(composer(page)).toHaveValue(draft);
  await expect(composer(page)).toBeFocused();
  const image = info.outputPath('memory-r10-cancel-controls.png');
  await page.screenshot({path: image, fullPage: true});
  await info.attach('memory-r10-cancel-controls-receipt', {body: Buffer.from(JSON.stringify({
    cases: ['R10-M05-06 partial'],
    itemId: proposed.id,
    observed: ['source close cancelled detail display', 'cancelled edit made zero mutation', 'cancelled forget preview made zero tombstone', 'browser fallback export is download-started/admitted=false rather than a cancellable or download-success claim', 'ordinary composer draft survived review close/reopen'],
    unexecuted: ['held late detail after dialog close', 'cancelled native export', 'installed Windows row'],
    scope: 'Actual browser App and real memory host fixture with scripted runtime. No installed/native export cancellation claim.'
  }, null, 2)), contentType: 'application/json'});
});

test.describe('R10-M05 unavailable capability', () => {
  test.use({memoryCapability: false});
  test('default-off review keeps the disabled reason and permitted actions keyboard reachable', async ({page, memoryHost}, info) => {
    await connectMemoryProject(page, memoryHost);
    await openReview(page);
    await expect(review(page)).toContainText('Project memory is disabled by this host. Existing records remain reviewable.');
    const enable = review(page).getByRole('button', {name: 'Enable for this project', exact: true});
    await expect(enable).toBeDisabled();
    await expect(review(page).getByRole('button', {name: 'Export redacted JSON', exact: true})).toBeEnabled();
    await review(page).getByRole('tab', {name: 'Accepted', exact: true}).focus();
    await page.keyboard.press('End');
    await expect(review(page).getByRole('tab', {name: 'Deleted history', exact: true})).toBeFocused();
    await expect(review(page).getByRole('tabpanel')).toContainText('No deleted memories.');
    await page.keyboard.press('Home');
    await expect(review(page).getByRole('tab', {name: 'Accepted', exact: true})).toBeFocused();
    await expect(review(page).getByRole('tabpanel')).toContainText('No accepted memories.');
    expect(memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length).toBe(0);
    await info.attach('memory-r10-unavailable-receipt', {body: Buffer.from(JSON.stringify({cases:['R10-M05-05 partial'],observed:['actual App default-off capability state','visible disabled reason','enable/injection control disabled','keyboard focus reached tabs and permitted export/review surface','zero mutation'],unexecuted:['missing pinned source unavailable evidence','accepted record/deletion fence populated fixture','installed Windows row'],scope:'Actual browser App with memory.projectV1 off in the owned host fixture. No installed claim.'},null,2)),contentType:'application/json'});
  });
});

test('keeps the project defaults catalog across same-thread snapshot updates', async ({page, memoryHost}) => {
  const thread = await connectMemoryProject(page, memoryHost);
  const scopedModelPath = `/api/models?threadId=${encodeURIComponent(thread.id)}`;
  const hostReads = () => memoryHost.requests.filter(request => request.method === 'GET' && request.url === scopedModelPath).length;
  const overview = await openProjectOverview(page);
  const defaults = overview.getByRole('button', {name: /^New thread defaults/});
  await defaults.evaluate(node => { if (node.getAttribute('aria-expanded') !== 'true') (node as HTMLElement).click(); });
  await expect(defaults).toHaveAttribute('aria-expanded', 'true');
  const model = overview.getByRole('combobox', {name: 'Project default model', exact: true});
  await model.click();
  await expect(page.getByRole('option', {name: MEMORY_FIXTURE_LABEL, exact: true})).toBeVisible();
  await page.keyboard.press('Escape');

  const readsBefore = hostReads();
  expect(readsBefore).toBeGreaterThan(0);
  const pageReads: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname === '/api/models' && url.searchParams.get('threadId') === thread.id)
      pageReads.push(url.search);
  });
  for (const nextTitle of ['Draft notes', 'Review notes', 'Final notes']) {
    await memoryHost.service.command({
      id: `project-memory-${thread.id}-${nextTitle}`,
      type: 'thread.rename',
      threadId: thread.id,
      payload: {title: nextTitle},
    });
    await expect(page.getByRole('button', {name: `Options for ${nextTitle}`, exact: true})).toHaveCount(1);
  }
  await expect(defaults).toHaveAttribute('aria-expanded', 'true');
  await model.click();
  await expect(page.getByRole('option', {name: MEMORY_FIXTURE_LABEL, exact: true})).toBeVisible();
  expect(pageReads).toHaveLength(0);
  expect(hostReads()).toBe(readsBefore);
});

for (const compilerObservation of [true, false]) test.describe(`manual compaction through the real App and host with compiler observation ${compilerObservation ? 'on' : 'off'}`, () => {
  test.use({memoryCompaction: true, memoryCompilerObservation: compilerObservation});
  test('retains the applied compaction panel after the admitted maintenance epoch and inspector reopen', async ({page, memoryHost}, info) => {
    const {thread} = await createMemoryProject(page, memoryHost);
    for (const prompt of [COMPACTION_HISTORY_PROMPT, COMPACTION_TAIL_PROMPT]) {
      const deliveries = memoryHost.runtime.deliveries.length;
      await writeDraft(page, prompt);
      await page.getByRole('button', {name: 'Send message', exact: true}).click();
      await expect.poll(() => memoryHost.runtime.deliveries.length).toBe(deliveries + 1);
      await expect.poll(() => memoryHost.service.thread(thread.id).runId).toBeNull();
      await expect(composer(page)).toHaveValue('');
    }
    const before = memoryHost.service.thread(thread.id);
    const priorRequest = memoryHost.store.snapshot().usage[thread.id].lastRequest;
    if (compilerObservation) expect(priorRequest?.epoch).toBe(before.epoch);
    else expect(priorRequest).toBeUndefined();
    await page.getByRole('button', {name: 'Inspect context usage', exact: true}).click();
    if (compilerObservation) await inspector(page).getByRole('tab', {name: 'Compaction', exact: true}).click();
    const response = page.waitForResponse(value => value.url().endsWith('/api/commands') &&
      value.request().method() === 'POST' && value.request().postDataJSON()?.type === 'run.compact');
    await inspector(page).getByRole('button', {name: 'Compact now', exact: true}).click();
    expect((await response).status()).toBe(200);
    expect(memoryHost.runtime.compactions).toHaveLength(1);
    const observed = memoryHost.runtime.compactions[0]!;
    expect(observed.ctx).toMatchObject({threadId: thread.id, epoch: before.epoch + 1});
    expect(observed.envelope.plan.owner).toMatchObject({...observed.ctx});
    expect(observed.checkpoint.persisted).toBe(true);
    expect(observed.admission).toEqual({version: 1, accepted: true, planDigest: observed.envelope.planDigest});
    expect(memoryHost.service.thread(thread.id)).toMatchObject({epoch: before.epoch + 1, runId: null, status: 'ready'});
    expect(memoryHost.store.get<{nativeReceipt: unknown}>('compactionUsage', observed.receipt.candidateId)?.nativeReceipt).toEqual(observed.receipt);
    expect(memoryHost.store.snapshot().usage[thread.id].lastRequest).toEqual(priorRequest);
    expect(memoryHost.store.snapshot().usage[thread.id].compaction?.candidates).toEqual([
      expect.objectContaining({status: 'APPLIED', verdict: 'APPLIED', measuredBeforeBytes: observed.receipt.beforeBytes, measuredAfterBytes: observed.receipt.afterBytes}),
    ]);
    const retainedPanel = async () => {
      const tab = inspector(page).getByRole('tab', {name: 'Compaction', exact: true});
      await expect(tab).toBeVisible(); await tab.click();
      const candidates = inspector(page).getByRole('list', {name: 'Compaction candidates', exact: true});
      await expect(candidates).toContainText(`candidate ${observed.receipt.candidateId.slice(0, 8)} · applied`);
      const displayedBytes = await page.evaluate(values => {
        const format = new Intl.NumberFormat(undefined, {notation: 'compact', maximumFractionDigits: 1});
        return values.map(value => format.format(value));
      }, [observed.receipt.beforeBytes, observed.receipt.afterBytes!]);
      await expect(candidates).toContainText(`Measured source: ${displayedBytes[0]} bytes; measured result: ${displayedBytes[1]} bytes.`);
      await inspector(page).getByRole('tab', {name: 'Last request', exact: true}).click();
      await expect(inspector(page)).toContainText('Current request observation unavailable.');
      await expect(inspector(page)).not.toContainText('observed prompt bytes.');
      await tab.click();
    };
    await retainedPanel();
    await page.keyboard.press('Escape'); await expect(inspector(page)).toHaveCount(0);
    await page.getByRole('button', {name: 'Inspect context usage', exact: true}).click();
    await retainedPanel();
    expect(memoryHost.runtime.compactions).toHaveLength(1);
    expect(memoryHost.requests.filter(value => value.method === 'POST' && value.url === '/api/commands' &&
      (value.body as {type?: string} | null)?.type === 'run.compact')).toEqual([expect.objectContaining({status: 200, csrf: true})]);
    await page.screenshot({path: info.outputPath('manual-compaction-retained-panel.png'), fullPage: true});
  });
});

test.describe('compaction cancellation through the real App and host', () => {
  test.use({memoryCompaction: true, memoryCompilerObservation: true});
  test('pending activation is single-owner, stop prevents native commit and the composer draft survives', async ({page, memoryHost}) => {
    const {thread} = await createMemoryProject(page, memoryHost);
    for (const prompt of [COMPACTION_HISTORY_PROMPT, COMPACTION_TAIL_PROMPT]) {
      const deliveries = memoryHost.runtime.deliveries.length;
      await writeDraft(page, prompt);
      await page.getByRole('button', {name: 'Send message', exact: true}).click();
      await expect.poll(() => memoryHost.runtime.deliveries.length).toBe(deliveries + 1);
      await expect.poll(() => memoryHost.service.thread(thread.id).runId).toBeNull();
    }
    const before = memoryHost.service.thread(thread.id), sourceOwner = memoryHost.runtime.deliveries.at(-1)!;
    const sourceBefore = await memoryHost.runtime.nativeHistoryDigest(sourceOwner, before.sessionPath!);
    const delivered = memoryHost.runtime.deliveries.length, draft = String.fromCharCode(0x3053, 0x308c, 0x306f, 0x672a, 0x9001, 0x4fe1, 0x306e, 0x30e1, 0x30e2, 0x3067, 0x3059) + ' ✍️';
    await writeDraft(page, draft);
    await composer(page).dispatchEvent('compositionstart');
    await composer(page).dispatchEvent('keydown', {key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true});
    expect(memoryHost.runtime.deliveries).toHaveLength(delivered);
    await composer(page).dispatchEvent('compositionend');
    await expect(composer(page)).toHaveValue(draft);

    const opener = page.getByRole('button', {name: 'Inspect context usage', exact: true});
    await opener.click();
    const compact = inspector(page).getByRole('button', {name: 'Compact now', exact: true});
    await expect(compact).toBeEnabled();
    await compact.focus();
    await expect(compact).toBeFocused();
    let release!: () => void;
    memoryHost.holdCompaction = new Promise(resolve => {
      const timeout = setTimeout(resolve, 10_000);
      release = () => { clearTimeout(timeout); resolve(); };
    });
    const compactCommands: unknown[] = [];
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/commands' && request.postDataJSON()?.type === 'run.compact') compactCommands.push(request.postDataJSON());
    });
    const response = page.waitForResponse(value => value.url().endsWith('/api/commands') &&
      value.request().method() === 'POST' && value.request().postDataJSON()?.type === 'run.compact');
    await compact.click();
    const pending = inspector(page).getByRole('button', {name: 'Compacting…', exact: true});
    await expect(pending).toBeDisabled();
    await expect(inspector(page).getByRole('status')).toContainText('Compacting');
    await expect.poll(() => memoryHost.runtime.compactionApplyStarts.length).toBe(1);
    await pending.dispatchEvent('click');
    expect(compactCommands).toHaveLength(1);
    await expect.poll(() => page.evaluate(() => {
      const active = document.activeElement;
      return Boolean(active && active.closest('[aria-label="Context inspector"]'));
    })).toBe(true);

    await page.keyboard.press('Escape'); await expect(inspector(page)).toHaveCount(0);
    await expect(composer(page)).toHaveValue(draft);
    const stop = page.getByRole('button', {name: 'Stop agent', exact: true});
    await expect(stop).toBeVisible();
    await stop.click();
    await expect.poll(() => memoryHost.service.thread(thread.id).status).toBe('stopped');
    release(); memoryHost.holdCompaction = null;
    const failed = await response;
    expect(failed.status()).toBe(400);
    expect((await failed.json()).error.code).toBe('COMPACTION_FAILED');
    expect(memoryHost.runtime.compactions).toEqual([]);
    expect(memoryHost.runtime.compactionApplyStarts).toHaveLength(1);
    expect(compactCommands).toHaveLength(1);
    expect(await memoryHost.runtime.nativeHistoryDigest(sourceOwner, before.sessionPath!)).toEqual(sourceBefore);
    await expect(composer(page)).toHaveValue(draft);

    await opener.click();
    await inspector(page).getByRole('tab', {name: 'Compaction', exact: true}).click();
    const candidates = inspector(page).getByRole('list', {name: 'Compaction candidates', exact: true});
    await expect(candidates).toBeVisible();
    await expect(candidates).not.toContainText('· applied');
    await page.keyboard.press('Escape'); await expect(inspector(page)).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(composer(page)).toHaveValue(draft);
  });
});

test.describe('compaction request costs through the real App and host', () => {
  test.use({memoryCompaction: true, memoryCompilerObservation: true, memoryCompactionModelCosts: true});
  test('retains failed, zero and unavailable costs by candidate after retry and SQLite restart', async ({page, memoryHost}, info) => {
    const {thread} = await createMemoryProject(page, memoryHost);
    for (const prompt of [COMPACTION_HISTORY_PROMPT, COMPACTION_TAIL_PROMPT]) {
      const deliveries = memoryHost.runtime.deliveries.length;
      await writeDraft(page, prompt); await page.getByRole('button', {name: 'Send message', exact: true}).click();
      await expect.poll(() => memoryHost.runtime.deliveries.length).toBe(deliveries + 1);
      await expect.poll(() => memoryHost.service.thread(thread.id).runId).toBeNull();
      await expect(composer(page)).toHaveValue('');
    }
    const before = memoryHost.service.thread(thread.id), sourceOwner = memoryHost.runtime.deliveries.at(-1)!;
    const sourceBefore = await memoryHost.runtime.nativeHistoryDigest(sourceOwner, before.sessionPath!);
    const generationBefore = memoryHost.store.get('requestContextGeneration', thread.id);
    await page.getByRole('button', {name: 'Inspect context usage', exact: true}).click();
    await inspector(page).getByRole('tab', {name: 'Compaction', exact: true}).click();
    const compactionResponse = () => page.waitForResponse(value => value.url().endsWith('/api/commands') &&
      value.request().method() === 'POST' && value.request().postDataJSON()?.type === 'run.compact');
    const failureResponse = compactionResponse();
    await inspector(page).getByRole('button', {name: 'Compact now', exact: true}).click();
    const failed = await failureResponse;
    expect(failed.status()).toBe(400);
    expect(await failed.json()).toEqual({error: {code: 'COMPACTION_FAILED', message: COMPACTION_COST_FAILURE}});
    expect(memoryHost.runtime.compactions).toEqual([]);
    expect(await memoryHost.runtime.nativeHistoryDigest(sourceOwner, before.sessionPath!)).toEqual(sourceBefore);
    expect(memoryHost.store.get('requestContextGeneration', thread.id)).toEqual(generationBefore);
    expect(memoryHost.runtime.compactionModelRequests).toHaveLength(1);
    const failedCandidateId = memoryHost.runtime.compactionModelRequests[0]!.candidateId;
    expect(memoryHost.store.get('compactionAttempt', failedCandidateId)).toMatchObject({
      candidate: {status: 'FAILED'}, metadata: {usageObservationRef: null}, verdict: 'FAILED'});
    await expect.poll(() => memoryHost.service.thread(thread.id).runId).toBeNull();
    await page.keyboard.press('Escape'); await expect(inspector(page)).toHaveCount(0);
    await page.getByRole('button', {name: 'Inspect context usage', exact: true}).click();
    await inspector(page).getByRole('tab', {name: 'Compaction', exact: true}).click();
    await expect(inspector(page).getByRole('list', {name: 'Compaction candidates', exact: true})).toContainText(`candidate ${failedCandidateId.slice(0, 8)} · failed`);
    const retryResponse = compactionResponse();
    await inspector(page).getByRole('button', {name: 'Compact now', exact: true}).click();
    expect((await retryResponse).status()).toBe(200);
    expect(memoryHost.runtime.compactions).toHaveLength(1);
    const applied = memoryHost.runtime.compactions[0]!, appliedCandidateId = applied.receipt.candidateId;
    expect(appliedCandidateId).not.toBe(failedCandidateId);
    expect(applied.checkpoint.persisted).toBe(true); expect(applied.admission.accepted).toBe(true);
    expect(memoryHost.store.get('compactionAttempt', appliedCandidateId)).toMatchObject({
      candidate: {status: 'APPLIED'}, metadata: {usageObservationRef: `compactionUsage:${appliedCandidateId}`}, verdict: 'APPLIED'});
    expect(memoryHost.service.thread(thread.id)).toMatchObject({epoch: before.epoch + 2, runId: null, status: 'ready'});
    const recorded = memoryHost.store.all<{candidateId: string; value: ModelRequestObservationV1}>('compactionModelRequest', thread.id);
    expect(recorded.map(row => ({candidateId: row.candidateId, observation: row.value}))).toEqual(memoryHost.runtime.compactionModelRequests);
    expect(recorded.map(row => row.value.usage.cost)).toEqual([0.125, 0, null]);
    expect(recorded.map(row => row.value.outcome)).toEqual(['failed', 'completed', 'failed']);
    for (const row of recorded) expect(row.value.owner).toMatchObject({threadId: thread.id, runId: `compaction:${row.candidateId}`});
    const httpReceipts: {candidateId: string; observations: ModelRequestObservationV1[]}[] = [];
    const showCosts = async (candidateId: string, capturePrefix?: string) => {
      await inspector(page).getByRole('tab', {name: 'Compaction', exact: true}).click();
      const candidate = inspector(page).locator(`[data-compaction-candidate="${candidateId}"]`);
      const path = `/api/threads/${encodeURIComponent(thread.id)}/compaction/${encodeURIComponent(candidateId)}/model-requests`;
      const observedBefore = memoryHost.compactionCostResponses.length;
      const response = page.waitForResponse(value => value.url() === new URL(path, MEMORY_HOST_URL).href && value.request().method() === 'GET');
      await candidate.getByRole('button', {name: 'Load model request costs', exact: true}).click();
      const received = await response; expect(received.status()).toBe(200);
      expect(memoryHost.compactionCostResponseCaptureError).toBeNull();
      const captures = memoryHost.compactionCostResponses.slice(observedBefore).filter(value => value.url === path);
      expect(captures).toHaveLength(1);
      expect(captures[0]).toMatchObject({ status: received.status(), captureError: null });
      const observations = modelRequestObservationV1Schema.array().parse(captures[0]!.response);
      expect(observations).toEqual(recorded.filter(row => row.candidateId === candidateId).map(row => row.value).reverse());
      httpReceipts.push({candidateId, observations});
      await expect(candidate).toContainText('Retained request observations may omit unreported or interrupted requests. Complete spend is unavailable.');
      for (const observation of observations) {
        const card = candidate.getByRole('region', {name: `Model request ${observation.owner.sequence}`, exact: true});
        await expect(card).toContainText(observation.outcome);
        const cost = card.locator('.usage-request-metrics > li').filter({has: page.locator('.usage-request-chip-label', {hasText: /^Cost$/})}).locator('.usage-request-chip-value');
        const amount = observation.usage.cost === null ? null : await page.evaluate(value =>
          new Intl.NumberFormat(undefined, {maximumSignificantDigits: 12}).format(value), observation.usage.cost);
        await expect(cost).toHaveText(amount === null ? '\u2014' : `${amount} (currency not reported)`);
        if (capturePrefix) {
          await cost.scrollIntoViewIfNeeded();
          await expect(cost).toBeVisible();
          await expect(cost).toBeInViewport();
          await page.screenshot({path: info.outputPath(`${capturePrefix}-${observation.owner.sequence}.png`), fullPage: true});
        }
      }
      return candidate;
    };
    await showCosts(failedCandidateId, 'compaction-failed-request-cost');
    await showCosts(appliedCandidateId);
    const endpoint = `/api/threads/${encodeURIComponent(thread.id)}/compaction/${encodeURIComponent(appliedCandidateId)}/model-requests`;
    expect(await page.evaluate(async path => (await fetch(path, {credentials: 'omit'})).status, endpoint)).toBe(401);
    await page.keyboard.press('Escape'); await expect(inspector(page)).toHaveCount(0);
    await memoryHost.restart(); await page.reload(); await expect(composer(page)).toBeVisible();
    expect(memoryHost.store.all('compactionModelRequest', thread.id)).toEqual(recorded);
    expect(memoryHost.runtime.deliveries).toEqual([]); expect(memoryHost.runtime.compactions).toEqual([]);
    await page.getByRole('button', {name: 'Inspect context usage', exact: true}).click();
    await showCosts(failedCandidateId);
    await showCosts(appliedCandidateId, 'compaction-retained-request-costs-restart');
    expect(memoryHost.requests.filter(value => value.method === 'POST' && value.url === '/api/commands' &&
      (value.body as {type?: string} | null)?.type === 'run.compact').map(value => ({status: value.status, csrf: value.csrf}))).toEqual([
      {status: 400, csrf: true}, {status: 200, csrf: true}]);
    await info.attach('compaction-model-cost-http-receipts', {body: Buffer.from(JSON.stringify({httpReceipts,
      scope: 'Actual App, authenticated HTTP, Service, SQLite and restart with injected M11 observations. No provider, native compressor, installed build, measured spend total or observation completeness proof.'}, null, 2)), contentType: 'application/json'});
  });
});

test('enabled project memory uses real HTTP through proposal, recall, request exclusion, Forget and Store restart', async ({ page, memoryHost }, info) => {
  // No page.route(), injected fetch/EventSource or seeded memory records.
  // The only fixture substitution is the explicitly scripted RuntimeAdapter.
  const { thread, proposed } = await createMemoryProject(page, memoryHost);

  await openReview(page);
  await review(page).getByRole('tab', { name: 'Proposals', exact: true }).click();
  const row = memoryRow(review(page), proposed.id);
  await row.getByRole('button', { name: memorySource(), exact: true }).click();
  await expect(review(page).getByRole('region', { name: 'Supporting source', exact: true })).toContainText(MEMORY_SOURCE);
  await review(page).getByRole('button', { name: 'Close source', exact: true }).click();
  const noCsrf = await page.evaluate(async ({ projectId, scope, itemId, revision }) => {
    const response = await fetch(`/api/projects/${projectId}/memory/actions`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ commandId: crypto.randomUUID(), scope, operation: { action: 'accept', itemId, baseRevision: revision } }) });
    return response.status;
  }, { projectId: thread.projectId, scope: (await memoryHost.memory(thread.id)).scope, itemId: proposed.id, revision: proposed.revision });
  expect(noCsrf).toBe(403);
  expect((await memoryHost.memory(thread.id)).items[0]!.item.state).toBe('PROPOSED');
  await row.getByRole('button', { name: memoryAction('Accept'), exact: true }).click();
  await review(page).getByRole('tab', { name: 'Accepted', exact: true }).click();
  await expect(row).toContainText('Accepted · revision 2');
  await row.getByRole('button', { name: memorySource(), exact: true }).click();
  await expect(review(page).getByRole('region', { name: 'Supporting source', exact: true })).toContainText(MEMORY_SOURCE);
  await review(page).getByRole('button', { name: 'Close dialog', exact: true }).click();

  const draft = 'Explain SQLite persistence for this project.';
  const prepared = await preview(page, memoryHost, thread.id, draft);
  expect(prepared.items.map(item => item.id)).toEqual([proposed.id]);
  expect(prepared.injectedBytes).toBeGreaterThan(0); expect(prepared.injectedBytes).toBeLessThanOrEqual(4096);
  const exclusion = page.waitForResponse(value => value.url().endsWith(`/memory/requests/${encodeURIComponent(prepared.requestId)}/exclude`), { timeout: memoryResponseTimeout });
  await inspector(page).getByRole('button', { name: 'Exclude from this request', exact: true }).click();
  expect((await exclusion).status()).toBe(200);
  await expect(inspector(page)).toContainText('No memory was selected for this request.');
  const preparations = memoryHost.requests.filter(request => request.url.endsWith('/memory/requests/prepare')).length;
  await page.keyboard.press('Escape'); await expect(inspector(page)).toHaveCount(0);
  await expect(composer(page)).toHaveValue(draft);
  const inspectAgain = page.getByRole('button', { name: 'Inspect context usage', exact: true });
  await expect(inspectAgain).toBeFocused();
  await inspectAgain.click();
  await expect(inspector(page)).toContainText(`Request ${prepared.requestId}`);
  await expect(inspector(page)).toContainText('No memory was selected for this request.');
  await expect(composer(page)).toHaveValue(draft);
  expect(memoryHost.requests.filter(request => request.url.endsWith('/memory/requests/prepare'))).toHaveLength(preparations);
  await page.keyboard.press('Escape');
  await expect(composer(page)).toHaveValue(draft);
  await expect(inspectAgain).toBeFocused();
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => memoryHost.runtime.deliveries.length).toBe(2);
  expect(memoryHost.runtime.deliveries[1]!.requestContext?.requestId).toBe(prepared.requestId);
  expect(memoryHost.runtime.deliveries[1]!.prompt).not.toContain(MEMORY_CLAIM);
  await expect.poll(() => memoryHost.service.thread(thread.id).runId).toBeNull();
  expect(memoryHost.service.thread(thread.id).status).toBe('ready');

  // Exclusion is request-local: a different draft recalls the accepted revision.
  const next = await preview(page, memoryHost, thread.id, 'Explain SQLite persistence for the next project task.');
  expect(next.requestId).not.toBe(prepared.requestId);
  expect(next.items.map(item => item.id)).toEqual([proposed.id]);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => memoryHost.runtime.deliveries.length).toBe(3);
  expect(memoryHost.runtime.deliveries[2]!.requestContext?.requestId).toBe(next.requestId);
  expect(memoryHost.runtime.deliveries[2]!.prompt).toContain(MEMORY_CLAIM);
  await expect.poll(() => memoryHost.service.thread(thread.id).runId).toBeNull();
  expect(memoryHost.service.thread(thread.id).status).toBe('ready');

  await openReview(page);
  await row.getByRole('button', { name: memoryAction('Forget'), exact: true }).click();
  const forget = review(page).getByRole('region', { name: 'Forget preview', exact: true });
  await expect(forget).toContainText('immediately excludes');
  await expect(forget).toContainText('Physical purge is pending');
  await forget.getByRole('button', { name: 'Confirm forget', exact: true }).click();
  await review(page).getByRole('tab', { name: 'Deleted history', exact: true }).click();
  await expect(review(page)).toContainText(proposed.id);
  await expect(review(page)).toContainText('Physical purge pending');
  const beforeRestart = await memoryHost.memory(thread.id), tombstone = beforeRestart.tombstones[0]!;
  expect(tombstone.itemId).toBe(proposed.id); expect(tombstone.affectedDerivedArtifacts.length).toBeGreaterThan(0);
  await review(page).getByRole('button', { name: 'Close dialog', exact: true }).click();
  expect((await preview(page, memoryHost, thread.id, 'Check SQLite persistence after forgetting.')).items).toEqual([]);
  await page.keyboard.press('Escape');

  // Close both HTTP servers and Service, close SQLite, then reopen the same profile.
  await memoryHost.restart(); await page.reload(); await expect(composer(page)).toBeVisible();
  await openReview(page);
  await review(page).getByRole('tab', { name: 'Deleted history', exact: true }).click();
  await expect(review(page)).toContainText(proposed.id);
  const restored = await memoryHost.memory(thread.id);
  expect(restored.scope).toEqual(beforeRestart.scope); expect(restored.items).toEqual([]);
  expect(restored.tombstones[0]).toEqual(tombstone);
  expect(memoryHost.store.get<{ tombstone: MemoryTombstoneV1 }>('projectMemoryTombstone', proposed.id)?.tombstone).toEqual(tombstone);
  await review(page).getByRole('button', { name: 'Close dialog', exact: true }).click();
  expect((await preview(page, memoryHost, thread.id, 'Check SQLite persistence after the host restart.')).items).toEqual([]);
  const memoryWrites = memoryHost.requests.filter(request => request.method === 'POST' && request.url.includes('/memory/') && request.status === 200);
  expect(memoryWrites.length).toBeGreaterThan(5); expect(memoryWrites.every(request => request.csrf)).toBe(true);
  const image = info.outputPath('memory-host-forget-restart.png');
  await page.screenshot({ path: image, fullPage: true });
  await info.attach('memory-host-forget-restart', { path: image, contentType: 'image/png' });
});

test('real concurrent user corrections stay out of recall until explicitly resolved and expire immediately', async ({ page, memoryHost }, info) => {
  const { thread, proposed } = await createMemoryProject(page, memoryHost);
  const row = (target: Page) => memoryRow(review(target), proposed.id);
  await openReview(page); await review(page).getByRole('tab', { name: 'Proposals', exact: true }).click();
  await row(page).getByRole('button', { name: memoryAction('Accept'), exact: true }).click();
  await review(page).getByRole('tab', { name: 'Accepted', exact: true }).click();
  await expect(row(page)).toContainText('Accepted · revision 2');
  const concurrent = await page.context().newPage();
  try {
    await concurrent.goto(MEMORY_HOST_PAGE_URL); await expect(composer(concurrent)).toBeVisible(); await openReview(concurrent);
    // Both actual editors capture revision 2. Neither tab has an intercepted API.
    await row(page).getByRole('button', { name: memoryAction('Edit'), exact: true }).click();
    await row(concurrent).getByRole('button', { name: memoryAction('Edit'), exact: true }).click();
    const corrected = 'Use PostgreSQL for project persistence.', competing = 'Use MySQL for project persistence.';
    await review(page).getByRole('textbox', { name: 'Memory text', exact: true }).fill(corrected);
    await review(page).getByRole('button', { name: 'Save correction', exact: true }).click();
    await expect(row(page)).toContainText('Accepted · revision 3');
    await review(page).getByRole('button', { name: 'Close dialog', exact: true }).click();
    const correction = await preview(page, memoryHost, thread.id, 'Explain PostgreSQL persistence for this project.');
    expect(correction.items).toEqual([expect.objectContaining({ id: proposed.id, revision: 3, text: corrected })]);
    await page.keyboard.press('Escape'); await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect.poll(() => memoryHost.runtime.deliveries.length).toBe(2);
    expect(memoryHost.runtime.deliveries[1]!.prompt).toContain(corrected);
    expect(memoryHost.runtime.deliveries[1]!.prompt).not.toContain(MEMORY_CLAIM);
    await expect.poll(() => memoryHost.service.thread(thread.id).runId).toBeNull();

    await review(concurrent).getByRole('textbox', { name: 'Memory text', exact: true }).fill(competing);
    const denied = concurrent.waitForResponse(value => value.url().endsWith('/memory/actions') && value.request().method() === 'POST');
    await review(concurrent).getByRole('button', { name: 'Save correction', exact: true }).click();
    expect((await denied).status()).toBe(403);
    await expect(review(concurrent)).toContainText('The reviewed project, account or conversation changed.');
    await expect(review(concurrent).getByRole('textbox', { name: 'Memory text', exact: true })).toHaveValue(competing);
    // A foreground send changed the run owner. Refresh the owner fence while
    // preserving the user's captured revision 2 and unsaved correction text.
    await review(concurrent).getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(review(concurrent).getByRole('button', { name: 'Save correction', exact: true })).toBeEnabled();
    await review(concurrent).getByRole('button', { name: 'Save correction', exact: true }).click();
    await expect(review(concurrent).getByRole('tab', { name: 'Conflicts', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(row(concurrent)).toContainText('Conflict · revision 4');
    await expect(row(concurrent)).toContainText(corrected); await expect(row(concurrent)).toContainText(competing);
    expect((await preview(page, memoryHost, thread.id, 'Compare PostgreSQL and MySQL project persistence.')).items).toEqual([]);
    await page.keyboard.press('Escape');
    const conflictImage = info.outputPath('memory-host-concurrent-conflict.png'); await concurrent.screenshot({ path: conflictImage, fullPage: true });
    await info.attach('memory-host-concurrent-conflict', { path: conflictImage, contentType: 'image/png' });
    await row(concurrent).getByRole('checkbox', { name: 'Keep revision 3', exact: true }).check();
    await row(concurrent).getByRole('textbox', { name: 'Resolution note', exact: true }).fill('Keep the reviewed PostgreSQL persistence decision.');
    await row(concurrent).getByRole('button', { name: 'Resolve conflict', exact: true }).click();
    await review(concurrent).getByRole('tab', { name: 'Accepted', exact: true }).click();
    await expect(row(concurrent)).toContainText('Accepted · revision 5');
    const resolved = await preview(page, memoryHost, thread.id, 'Use the resolved PostgreSQL project persistence decision.');
    expect(resolved.items).toEqual([expect.objectContaining({ id: proposed.id, revision: 5, text: corrected })]);
    await page.keyboard.press('Escape'); await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect.poll(() => memoryHost.runtime.deliveries.length).toBe(3);
    expect(memoryHost.runtime.deliveries[2]!.prompt).toContain(corrected);
    expect(memoryHost.runtime.deliveries[2]!.prompt).not.toContain(competing);
    await expect.poll(() => memoryHost.service.thread(thread.id).runId).toBeNull();

    await review(concurrent).getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(row(concurrent).getByRole('button', { name: memoryAction('Expire', corrected), exact: true })).toBeEnabled();
    await row(concurrent).getByRole('button', { name: memoryAction('Expire', corrected), exact: true }).click();
    await expect(row(concurrent)).toContainText('Expired · revision 6');
    expect((await preview(page, memoryHost, thread.id, 'Recall PostgreSQL project persistence after expiry.')).items).toEqual([]);
    await page.keyboard.press('Escape');
    await row(concurrent).getByRole('button', { name: memorySource(1, corrected), exact: true }).click();
    await expect(review(concurrent).getByRole('region', { name: 'Supporting source', exact: true })).toContainText(MEMORY_SOURCE);
    const expiryImage = info.outputPath('memory-host-expired-source.png'); await concurrent.screenshot({ path: expiryImage, fullPage: true });
    await info.attach('memory-host-expired-source', { path: expiryImage, contentType: 'image/png' });
    expect((await memoryHost.memory(thread.id)).items[0]!.item).toMatchObject({ revision: 6, state: 'EXPIRED', text: corrected });
  } finally { await concurrent.close(); }
});

test('rejected proposals remain excluded from real submissions and survive host restart with their source intact', async ({ page, memoryHost }, info) => {
  const { thread, proposed } = await createMemoryProject(page, memoryHost);
  const row = () => memoryRow(review(page), proposed.id);
  await openReview(page);
  await review(page).getByRole('tab', { name: 'Proposals', exact: true }).click();
  await row().getByRole('button', { name: memorySource(), exact: true }).click();
  await expect(review(page).getByRole('region', { name: 'Supporting source', exact: true }).locator('pre')).toHaveJSProperty('textContent', MEMORY_SOURCE);
  await review(page).getByRole('button', { name: 'Close source', exact: true }).click();

  const rejectedResponse = page.waitForResponse(response => {
    if (!response.url().endsWith('/memory/actions') || response.request().method() !== 'POST') return false;
    const body = response.request().postDataJSON() as { operation?: { action?: string; itemId?: string; baseRevision?: number } };
    return body.operation?.action === 'reject' && body.operation.itemId === proposed.id && body.operation.baseRevision === proposed.revision;
  });
  const reject = row().getByRole('button', { name: memoryAction('Reject'), exact: true });
  await reject.focus(); await expect(reject).toBeFocused(); await reject.press('Enter');
  expect((await rejectedResponse).status()).toBe(200);
  await expect(row()).toContainText('Rejected · revision 2');
  await expect(row().getByRole('button', { name: memoryAction('Accept'), exact: true })).toHaveCount(0);
  const rejected = (await memoryHost.memory(thread.id)).items.find(value => value.item.id === proposed.id)!.item;
  expect(rejected).toMatchObject({ id: proposed.id, revision: 2, state: 'EXPIRED', text: MEMORY_CLAIM,
    sourceRefs: proposed.sourceRefs, supersedes: [{ itemId: proposed.id, revision: 1 }], reviewDecision: { action: 'REJECT' } });
  expect(Date.parse(rejected.expiresAt!)).toBeLessThanOrEqual(Date.now());
  expect(memoryHost.store.get<{ item: typeof proposed }>('projectMemoryRevision', proposed.id + '@1')?.item).toEqual(proposed);
  expect((await memoryHost.memory(thread.id)).tombstones).toEqual([]);
  const writes = memoryHost.requests.filter(request => request.url.endsWith('/memory/actions') &&
    (request.body as { operation?: { action?: string; itemId?: string } })?.operation?.action === 'reject');
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ method: 'POST', status: 200, csrf: true,
    body: { operation: { action: 'reject', itemId: proposed.id, baseRevision: 1 } } });
  await review(page).getByRole('tab', { name: 'Accepted', exact: true }).click();
  await expect(row()).toHaveCount(0);
  await review(page).getByRole('tab', { name: 'Proposals', exact: true }).click();
  await expect(row()).toContainText('Rejected · revision 2');
  await review(page).getByRole('button', { name: 'Close dialog', exact: true }).click();

  const prepared = await preview(page, memoryHost, thread.id, 'Explain SQLite persistence for this project.');
  expect(prepared.items).toEqual([]); expect(prepared.injectedBytes).toBe(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => memoryHost.runtime.deliveries.length).toBe(2);
  expect(memoryHost.runtime.deliveries[1]!.requestContext?.requestId).toBe(prepared.requestId);
  expect(memoryHost.runtime.deliveries[1]!.prompt).not.toContain(MEMORY_CLAIM);
  await expect.poll(() => memoryHost.service.thread(thread.id).runId).toBeNull();

  await memoryHost.restart(); await page.reload(); await expect(composer(page)).toBeVisible();
  await openReview(page);
  await expect(row()).toHaveCount(0);
  await review(page).getByRole('tab', { name: 'Proposals', exact: true }).click();
  await expect(row()).toContainText('Rejected · revision 2');
  expect((await memoryHost.memory(thread.id)).items.find(value => value.item.id === proposed.id)?.item).toEqual(rejected);
  await row().getByRole('button', { name: memorySource(), exact: true }).click();
  await expect(review(page).getByRole('region', { name: 'Supporting source', exact: true }).locator('pre')).toHaveJSProperty('textContent', MEMORY_SOURCE);
  await page.screenshot({ path: info.outputPath('memory-host-rejected-restart.png'), fullPage: true });
  await review(page).getByRole('button', { name: 'Close dialog', exact: true }).click();
  const restored = await preview(page, memoryHost, thread.id, 'Check SQLite persistence after rejecting and restarting.');
  expect(restored.items).toEqual([]); expect(restored.injectedBytes).toBe(0);
  expect(restored.requestId).not.toBe(prepared.requestId);
  await info.attach('rejected-memory-receipt', { body: Buffer.from(JSON.stringify({ rejected, preparedRequestId: prepared.requestId,
    restoredRequestId: restored.requestId, rejectedWrites: writes.length,
    scope: 'Actual App, HTTP/CSRF, Service, SQLite and host restart with scripted foreground/extraction adapters. No live-provider or installed-desktop claim.' }, null, 2)), contentType: 'application/json' });
});

test('the repeated-task runner preserves control custody and unknown spend through the real host protocol', async ({ page, memoryHost }, info) => {
  // This verifies the actual HTTP runner contract, not model quality. The
  // scripted runtime deliberately returns non-JSON text and reports no spend.
  const { thread, proposed } = await createMemoryProject(page, memoryHost);
  await openReview(page); await review(page).getByRole('tab', { name: 'Proposals', exact: true }).click();
  const row = memoryRow(review(page), proposed.id);
  await row.getByRole('button', { name: memoryAction('Edit and accept'), exact: true }).click();
  await review(page).getByRole('textbox', { name: 'Memory text', exact: true }).fill(MEMORY_STUDY_POLICY);
  await review(page).getByRole('button', { name: 'Accept edited memory', exact: true }).click();
  await review(page).getByRole('tab', { name: 'Accepted', exact: true }).click();
  await expect(row).toContainText('Accepted · revision 2');
  const directory = info.outputPath('scripted-study-protocol');
  const report = await runMemoryStudy({ destination: directory, host: MEMORY_HOST_URL, launchToken: MEMORY_LAUNCH_TOKEN, modelId: 'fixture/project-memory', projectId: thread.projectId!, sourceThreadId: thread.id, timeoutMs: 15_000 });
  await info.attach('scripted-study-protocol', { path: join(directory, 'results.json'), contentType: 'application/json' });
  await info.attach('scripted-study-scope', { body: Buffer.from('Production host HTTP/CSRF, Service, Store and study protocol with scripted foreground/extraction adapters. No model inference, native provider, live quality or measured provider charge.'), contentType: 'text/plain' });
  expect(report.status).toBe('INCOMPLETE_COST');
  expect(report.runs).toHaveLength(6); expect(report.warmups).toHaveLength(6);
  expect(report.execution).toMatchObject({ providerId: 'fixture', providerCalls: null, foregroundSubmissions: 12 });
  expect(report.summary).toMatchObject({ controlCorrectness: 0, treatmentCorrectness: 0, recallUsefulness: 0, totalAuxiliaryCost: null });
  expect(report.auxiliaryAfter?.extraction).toMatchObject({ modelCalls: 1, cost: null, pending: 0 });
  expect(report.runs.every(run => run.foregroundCost === null)).toBe(true);
  for (const run of report.runs) {
    const delivery = memoryHost.runtime.deliveries.find(input => input.threadId === run.threadId && input.requestContext?.requestId === run.requestId)!;
    expect(delivery).toBeDefined();
    if (run.arm === 'thread-note-only') {
      expect(run.injectedBytes).toBe(0); expect(run.selectedRevisions).toEqual([]);
      expect(delivery.memory).toContain(MEMORY_STUDY_POLICY); expect(delivery.prompt).not.toContain(MEMORY_STUDY_POLICY);
    } else {
      expect(run.injectedBytes).toBeGreaterThan(0); expect(run.selectedRevisions).toEqual([{ itemId: proposed.id, revision: 2 }]);
      expect(delivery.memory).toBeUndefined(); expect(delivery.prompt).toContain(MEMORY_STUDY_POLICY);
    }
  }
});

test('R10-M05 focus identity survives list updates and deleted actions use an owned fallback', async ({page, memoryHost}, info) => {
  const {thread, proposed} = await createMemoryProject(page, memoryHost);
  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  const row = memoryRow(review(page), proposed.id);
  const proposalsTab = review(page).getByRole('tab', {name: 'Proposals', exact: true});
  const acceptedTab = review(page).getByRole('tab', {name: 'Accepted', exact: true});
  const accept = row.getByRole('button', {name: memoryAction('Accept'), exact: true});
  await expect(accept).toBeEnabled();
  await accept.focus();
  await expect(accept).toBeFocused();
  await accept.press('Enter');
  await expect(row).toHaveCount(0);
  await expect(proposalsTab).toBeFocused();
  await expect(proposalsTab).toHaveAttribute('aria-selected', 'true');
  await acceptedTab.click();
  await expect(row).toContainText('Accepted · revision 2');
  await expect(acceptedTab).toHaveAttribute('aria-selected', 'true');

  const edit = row.getByRole('button', {name: memoryAction('Edit'), exact: true});
  await edit.focus();
  await expect(edit).toBeFocused();
  const refreshed = page.waitForResponse(response => response.request().method() === 'GET' && response.url().includes(`/api/projects/${thread.projectId}/memory?`));
  await review(page).getByRole('button', {name: 'Refresh', exact: true}).evaluate((button: HTMLButtonElement) => button.click());
  await refreshed;
  await expect(edit).toBeFocused();
  await expect(row).toContainText('Accepted · revision 2');

  await edit.press('Enter');
  const correction = `${MEMORY_CLAIM} Corrected through keyboard focus.`;
  await review(page).getByRole('textbox', {name: 'Memory text', exact: true}).fill(correction);
  await review(page).getByRole('button', {name: 'Save correction', exact: true}).press('Enter');
  await expect(row).toContainText('Accepted · revision 3');
  await expect(row).toContainText(correction);
  await expect(row.getByRole('button', {name: memoryAction('Edit', correction), exact: true})).toBeFocused();

  const forget = row.getByRole('button', {name: memoryAction('Forget', correction), exact: true});
  await forget.focus();
  await forget.press('Enter');
  const confirm = review(page).getByRole('button', {name: 'Confirm forget', exact: true});
  await expect(confirm).toBeVisible();
  await confirm.focus();
  await confirm.press('Enter');
  await expect(review(page).getByRole('tabpanel')).toContainText('No accepted memories.');
  await expect(acceptedTab).toBeFocused();
  expect((await memoryHost.memory(thread.id)).tombstones.map(value => value.itemId)).toEqual([proposed.id]);
  await review(page).getByRole('button', {name: 'Close dialog', exact: true}).click();
  await expect(review(page)).toHaveCount(0);
  const inspectorPrompt = 'Recall the forgotten project memory revision.';
  const inspectorPrepared = await preview(page, memoryHost, thread.id, inspectorPrompt);
  expect(inspectorPrepared.items).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(inspector(page)).toHaveCount(0);
  await expect(page.getByRole('button', {name: 'Inspect context usage', exact: true})).toBeFocused();
  await composer(page).click();
  await expect(composer(page)).toHaveValue(inspectorPrompt);
  await expect(composer(page)).toBeFocused();
  await info.attach('memory-r10-focus-identity-receipt', {body: Buffer.from(JSON.stringify({cases:['R10-M05-09 partial'],itemId:proposed.id,observed:['keyboard open remains covered by empty-state test','logical edit action retained through refresh and revision replacement','accepted mutation and deleted action use the selected owned tab as fallback','no index-based focus transfer','ContextInspector exclusion closed without losing composer text/focus'],unexecuted:['read-only source viewing surface','installed Windows row'],scope:'Actual browser App and real memory host. Focus was placed with keyboard before mutations; refresh activation was DOM-clicked after keyboard focus placement.'},null,2)),contentType:'application/json'});
});

test('R10-M05 stale revision refresh preserves the draft and admits a conflict without overwrite', async ({page, memoryHost}, info) => {
  const {thread, proposed} = await createMemoryProject(page, memoryHost);
  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  await review(page).getByRole('button', {name: memoryAction('Accept'), exact: true}).click();
  await review(page).getByRole('tab', {name: 'Accepted', exact: true}).click();
  const row = memoryRow(review(page), proposed.id);
  await expect(row).toContainText('Accepted · revision 2');
  await row.getByRole('button', {name: memoryAction('Edit'), exact: true}).click();
  const unsent = 'Same-owner correction typed while another revision landed.';
  const editor = review(page).getByRole('textbox', {name: 'Memory text', exact: true});
  await editor.fill(unsent);

  const view = await memoryHost.memory(thread.id), externalText = 'External same-owner host correction.';
  const external = await page.evaluate(async ({scope, itemId, text}) => {
    const launchToken = new URLSearchParams(location.hash.slice(1)).get('launch');
    const bootstrap = await (await fetch('/api/bootstrap', {credentials: 'same-origin', headers: launchToken ? {'x-harness-launch': launchToken} : undefined})).json() as {csrfToken: string};
    const response = await fetch(`/api/projects/${scope.projectId}/memory/actions`, {method: 'POST', headers: {'content-type': 'application/json', 'x-harness-csrf': bootstrap.csrfToken}, body: JSON.stringify({commandId: crypto.randomUUID(), scope, operation: {action: 'edit', itemId, baseRevision: 2, text, expiresAt: null}})});
    return {status: response.status, body: await response.json()};
  }, {scope: view.scope, itemId: proposed.id, text: externalText});
  expect(external.status).toBe(200);
  expect(external.body).toMatchObject({result: {itemId: proposed.id, revision: 3}});

  let current = (await memoryHost.memory(thread.id)).items.find(value => value.item.id === proposed.id)!.item;
  expect(current).toMatchObject({revision: 3, text: externalText});

  await review(page).getByRole('button', {name: 'Refresh', exact: true}).click();
  await expect(row).toContainText('Accepted · revision 3');
  await expect(row).toContainText(externalText);
  await expect(editor).toHaveValue(unsent);
  await review(page).getByRole('button', {name: 'Save correction', exact: true}).click();
  await expect(review(page).getByRole('tab', {name: 'Conflicts', exact: true})).toHaveAttribute('aria-selected', 'true');
  await expect(row).toContainText('Conflict · revision 4');
  await expect(row).toContainText(externalText);
  await expect(row).toContainText(unsent);
  current = (await memoryHost.memory(thread.id)).items.find(value => value.item.id === proposed.id)!.item;
  expect(current).toMatchObject({revision: 4, state: 'CONFLICT', text: unsent});
  expect(memoryHost.store.all<{item: {id: string; revision: number}}>('projectMemoryRevision').filter(value => value.item.id === proposed.id && value.item.revision > 4)).toEqual([]);
  await info.attach('memory-r10-stale-revision-receipt', {body: Buffer.from(JSON.stringify({cases:['R10-M05-04 partial'],itemId:proposed.id,observed:['external same-owner revision advanced while editor was pending','pending editor was not submitted against the stale revision','unsent correction retained','same-owner refresh preserved the open captured-revision editor without losing text','retry admitted exactly one conflict revision 4 rather than overwriting revision 3'],unexecuted:['owner-change draft non-transfer','late list/detail/export response matrix','installed Windows row'],scope:'Actual browser App and real memory host boundary. External mutation used the same authorized owner and CSRF boundary.'},null,2)),contentType:'application/json'});
});

test('R10-M05 missing pinned source blocks mutation but preserves review, draft and deletion fence access', async ({page, memoryHost}, info) => {
  const {thread, proposed} = await createMemoryProject(page, memoryHost);
  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  await review(page).getByRole('button', {name: memoryAction('Accept'), exact: true}).click();
  await review(page).getByRole('tab', {name: 'Accepted', exact: true}).click();
  const row = memoryRow(review(page), proposed.id);
  await expect(row).toContainText('Accepted · revision 2');

  memoryHost.store.internal('test.m05.missing-pinned-source', thread.id, () => {
    const row = memoryHost.store.db.prepare("SELECT id FROM entities WHERE kind='projectMemorySource' AND json_extract(body,'$.ref.sourceId')=?").get(proposed.sourceRefs[0]!.sourceId) as {id: string};
    memoryHost.store.remove('projectMemorySource', row.id);
    return {removedPinnedSource: row.id};
  });
  await review(page).getByRole('button', {name: 'Refresh', exact: true}).click();
  await expect(row).toContainText('Accepted · revision 2');
  await row.getByRole('button', {name: memorySource(), exact: true}).click();
  await expect(review(page)).toContainText('The exact supporting source revision is unavailable.');
  await expect(review(page).getByRole('region', {name: 'Supporting source', exact: true})).toHaveCount(0);

  const unsent = 'Correction attempted after the pinned source disappeared.';
  await row.getByRole('button', {name: memoryAction('Edit'), exact: true}).click();
  const editor = review(page).getByRole('textbox', {name: 'Memory text', exact: true});
  await editor.fill(unsent);
  const writesBefore = memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length;
  await review(page).getByRole('button', {name: 'Save correction', exact: true}).click();
  await expect(review(page)).toContainText('The supporting source is unavailable.');
  await expect(editor).toHaveValue(unsent);
  expect((await memoryHost.memory(thread.id)).items.find(value => value.item.id === proposed.id)!.item).toMatchObject({revision: 2, state: 'ACCEPTED', text: MEMORY_CLAIM});
  expect(memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions') && request.status === 200)).toHaveLength(2);

  await review(page).getByRole('button', {name: 'Cancel edit', exact: true}).click();
  await row.getByRole('button', {name: memoryAction('Forget'), exact: true}).click();
  await expect(review(page).getByRole('region', {name: 'Forget preview', exact: true})).toBeVisible();
  await review(page).getByRole('button', {name: 'Cancel', exact: true}).click();
  expect((await memoryHost.memory(thread.id)).items.find(value => value.item.id === proposed.id)!.item.revision).toBe(2);
  expect((await memoryHost.memory(thread.id)).tombstones).toEqual([]);
  expect(memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length).toBeGreaterThanOrEqual(writesBefore);
  await info.attach('memory-r10-missing-source-receipt', {body: Buffer.from(JSON.stringify({cases:['R10-M05-05 partial'],itemId:proposed.id,observed:['harness-induced pinned-source snapshot loss made the exact pinned revision unavailable','source detail showed unavailable evidence rather than stale bytes','edit mutation rejected and revision/text remained unchanged','unsent correction retained until explicit cancel','Forget preview remained a permitted cancellation path','deletion fence empty after cancel'],unexecuted:['capability default-off combined matrix','installed Windows row'],scope:'Actual browser App and real memory host. Pinned-source loss is a fixture-level Store removal because the product intentionally retains exact source bytes after the originating message changes.'},null,2)),contentType:'application/json'});
});

test('R10-M05 uncertain admitted mutation retries the exact command receipt once', async ({page, memoryHost}, info) => {
  const {thread, proposed} = await createMemoryProject(page, memoryHost);
  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  const row = memoryRow(review(page), proposed.id);
  const revisionWrites = () => memoryHost.store.all<{item: {id: string; revision: number}}>('projectMemoryRevision').filter(value => value.item.id === proposed.id).map(value => value.item.revision);
  const before = revisionWrites();
  memoryHost.dropNextMemoryActionResponse = true;
  await row.getByRole('button', {name: memoryAction('Accept'), exact: true}).click();
  await review(page).getByRole('tab', {name: 'Accepted', exact: true}).click();
  await expect(row).toContainText('Accepted · revision 2');
  expect(memoryHost.droppedMemoryActionResponses).toBe(1);
  expect(revisionWrites()).toEqual([...before, 2]);
  expect((await memoryHost.memory(thread.id)).items.find(value => value.item.id === proposed.id)!.item).toMatchObject({revision: 2, state: 'ACCEPTED'});
  const successful = memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions') && request.status === 200 && (request.body as {operation?: {action?: string}})?.operation?.action === 'accept');
  expect(successful).toHaveLength(1);
  const replayedBody = successful[0]!.body as {commandId?: string};
  expect(typeof replayedBody.commandId).toBe('string');
  await info.attach('memory-r10-uncertain-idempotency-receipt', {body: Buffer.from(JSON.stringify({cases:['R10-M05-07 partial'],itemId:proposed.id,observed:['host processed the first accept then destroyed its response socket before bytes reached the browser','the actual App transport retry reused the immutable command envelope','the host returned the exact stored receipt and admitted revision 2 at most once'],unexecuted:['installed Windows row','offline source-choice preservation matrix'],scope:'Actual browser App and real memory host. Fault injection is host-owned response loss after route execution; it is not a mock mutation.'},null,2)),contentType:'application/json'});
});

test.describe('R10-M05 read-only workbench memory review', () => {
  test.use({memorySourceWorkbench: true});
  test('read-only review exposes source viewing without mutation controls', async ({page, memoryHost}, info) => {
    const {thread, proposed} = await createMemoryProject(page, memoryHost);
    const opener = page.getByRole('button', {name: 'Sources and evidence', exact: true});
    await expect(opener).toBeVisible();
    await opener.click();
    const workbench = page.getByRole('dialog', {name: 'Sources and evidence', exact: true});
    await workbench.getByRole('tab', {name: 'Evidence', exact: true}).click();
    await expect(workbench).toContainText('M05: Memory review');
    await workbench.getByRole('button', {name: 'Open memory review', exact: true}).click();
    const memory = review(page);
    await expect(memory).toContainText('Read-only review. Manage memory from the project overview.');
    await memory.getByRole('tab', {name: 'Proposals', exact: true}).click();
    const row = memoryRow(memory, proposed.id);
    await expect(row.getByRole('button', {name: memoryAction('Accept'), exact: true})).toBeDisabled();
    await expect(row.getByRole('button', {name: memoryAction('Reject'), exact: true})).toBeDisabled();
    await expect(row.getByRole('button', {name: memoryAction('Edit and accept'), exact: true})).toBeDisabled();
    await row.getByRole('button', {name: memorySource(), exact: true}).click();
    await expect(memory.getByRole('region', {name: 'Supporting source', exact: true})).toContainText(MEMORY_SOURCE);
    const writes = memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length;
    expect((await memoryHost.memory(thread.id)).items.find(value => value.item.id === proposed.id)!.item.revision).toBe(1);
    expect(memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length).toBe(writes);
    await memory.getByRole('button', {name: 'Close dialog', exact: true}).click();
    await expect(memory).toHaveCount(0);
    await expect(workbench).toBeVisible();
    await info.attach('memory-r10-readonly-receipt', {body: Buffer.from(JSON.stringify({cases:['R10-M05-09 partial'],itemId:proposed.id,observed:['actual SourceWorkbench evidence module opened the typed read-only memory review','read-only caption was visible','mutation controls disabled','pinned source viewing remained available without mutation','closing nested review returned to the workbench'],unexecuted:['full keyboard-only installed mutation/focus fallback receipt'],scope:'Actual browser App and real memory host with ui.sourceWorkbenchV1 and memory.projectV1 enabled. Runtime remains scripted; no installed claim.'},null,2)),contentType:'application/json'});
  });
});

test('R10-M05 owner changes never transfer an unsent memory correction draft', async ({page, memoryHost}, info) => {
  const {thread, proposed} = await createMemoryProject(page, memoryHost);
  await memoryHost.service.command({id: `rename-${thread.id}`, type: 'thread.rename', threadId: thread.id, payload: {title: 'Memory owner one'}});
  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  await review(page).getByRole('button', {name: memoryAction('Accept'), exact: true}).click();
  await review(page).getByRole('tab', {name: 'Accepted', exact: true}).click();
  const row = memoryRow(review(page), proposed.id);
  await row.getByRole('button', {name: memoryAction('Edit'), exact: true}).click();
  const ownerOneDraft = 'Owner one unsent correction draft.';
  await review(page).getByRole('textbox', {name: 'Memory text', exact: true}).fill(ownerOneDraft);
  await closeReviewForThreadChange(page);

  await page.getByRole('button', {name: 'New thread', exact: true}).click();
  await page.getByRole('dialog', {name: 'Select project', exact: true}).getByRole('option', {name: 'Memory lifecycle project', exact: true}).click();
  await expect.poll(() => memoryHost.store.snapshot().threads.length).toBe(2);
  const second = memoryHost.store.snapshot().threads.find(value => value.id !== thread.id)!;
  expect(second.projectId).toBe(thread.projectId);
  await memoryHost.service.command({id: `rename-${second.id}`, type: 'thread.rename', threadId: second.id, payload: {title: 'Memory owner two'}});

  await openReview(page);
  await review(page).getByRole('tab', {name: 'Accepted', exact: true}).click();
  await row.getByRole('button', {name: memoryAction('Edit'), exact: true}).click();
  const editor = review(page).getByRole('textbox', {name: 'Memory text', exact: true});
  await expect(editor).toHaveValue(MEMORY_CLAIM);
  await expect(editor).not.toHaveValue(ownerOneDraft);
  const ownerTwoDraft = 'Owner two separate unsent correction draft.';
  await editor.fill(ownerTwoDraft);
  await closeReviewForThreadChange(page);

  await page.locator(`[data-thread-id="${thread.id}"] .thread-item`).click();
  await openReview(page);
  await review(page).getByRole('tab', {name: 'Accepted', exact: true}).click();
  await row.getByRole('button', {name: memoryAction('Edit'), exact: true}).click();
  await expect(review(page).getByRole('textbox', {name: 'Memory text', exact: true})).toHaveValue(ownerOneDraft);
  await review(page).getByRole('button', {name: 'Cancel edit', exact: true}).click();
  expect((await memoryHost.memory(thread.id)).items.find(value => value.item.id === proposed.id)!.item).toMatchObject({revision: 2, text: MEMORY_CLAIM});
  expect(memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions') && (request.body as {operation?: {action?: string}})?.operation?.action === 'edit')).toHaveLength(0);
  await info.attach('memory-r10-owner-draft-receipt', {body: Buffer.from(JSON.stringify({cases:['R10-M05-04 partial'],itemId:proposed.id,ownerThreadIds:[thread.id,second.id],observed:['same-project owner/thread change did not transfer the unsent correction draft','the second owner editor opened from committed memory text','returning to the first owner restored only that owner draft','explicit cancel produced zero edit mutation'],unexecuted:['late owner-crossing list/detail/export response matrix','installed Windows row'],scope:'Actual browser App and real memory host. Owner change means a different same-project thread/account owner key; no foreign project access was admitted.'},null,2)),contentType:'application/json'});
});


test('R10-M05 a late owner response cannot populate a foreign owner review', async ({page, memoryHost}, info) => {
  const {thread, proposed} = await createMemoryProject(page, memoryHost);
  const foreignPath = `${memoryHost.projectPath}-foreign`;
  await mkdir(foreignPath);
  const canonicalForeignPath = await realpath(foreignPath);
  const physical = await lstat(canonicalForeignPath, {bigint: true});
  const project = structuredClone(memoryHost.store.get('workspaceProject', thread.projectId!)) as {id: string; name: string; [key: string]: unknown};
  const root = structuredClone(memoryHost.store.get('workspaceProjectRoot', thread.projectId!)) as {projectId: string; path: string; identity: {dev: string; ino: string}; [key: string]: unknown};
  const foreignThread = structuredClone(memoryHost.store.get('thread', thread.id)) as {id: string; projectId: string; projectName: string; title: string; [key: string]: unknown};
  expect(project).toBeTruthy(); expect(root).toBeTruthy(); expect(foreignThread).toBeTruthy();
  project.id = 'foreign-memory-project'; project.name = 'Foreign memory project';
  root.projectId = project.id; root.path = canonicalForeignPath; root.identity = {dev: String(physical.dev), ino: String(physical.ino)};
  foreignThread.id = 'foreign-memory-thread'; foreignThread.projectId = project.id; foreignThread.projectName = project.name; foreignThread.title = 'Foreign memory thread';
  memoryHost.store.internal('memory-r10.foreign-owner', null, () => {
    memoryHost.store.put('workspaceProject', project.id, null, project);
    memoryHost.store.put('workspaceProjectRoot', project.id, null, root);
    memoryHost.store.put('thread', foreignThread.id, foreignThread.id, foreignThread);
    return {};
  });
  await expect.poll(() => memoryHost.store.snapshot().threads.length).toBe(2);

  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  const row = memoryRow(review(page), proposed.id);
  await expect(row).toContainText(MEMORY_CLAIM);
  const ownerResponsesBefore = memoryHost.requests.filter(request => request.method === 'GET' && request.url.includes(`threadId=${encodeURIComponent(thread.id)}`)).length;
  const actionsBefore = memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length;
  const release = memoryHost.holdMemoryResponses(thread.id);
  try {
    await review(page).getByRole('button', {name: 'Refresh', exact: true}).click();
    await expect.poll(() => memoryHost.memoryResponseHoldEntered).toBe(1);
    await closeReviewForThreadChange(page);

    await page.locator(`[data-thread-id="${foreignThread.id}"] .thread-item`).click();
    await expect(page.getByRole('button', {name: `${project.name}, Select project`, exact: true})).toBeVisible();
    await openReview(page);
    await expect(review(page)).toContainText('Foreign memory project');
    await expect(review(page)).toContainText('Not enabled for this project');
  } finally {
    release();
  }
  await expect.poll(() => memoryHost.requests.filter(request => request.method === 'GET' && request.url.includes(`threadId=${encodeURIComponent(thread.id)}`)).length
    + memoryHost.abortedHeldReads.filter(url => new URL(url, MEMORY_HOST_PAGE_URL).searchParams.get('threadId') === thread.id).length
  ).toBeGreaterThan(ownerResponsesBefore);
  await expect(review(page)).toContainText('Foreign memory project');
  await expect(review(page)).not.toContainText(MEMORY_CLAIM);
  await expect(review(page).locator('.project-memory-row')).toHaveCount(0);
  expect(memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions'))).toHaveLength(actionsBefore);
  await info.attach('memory-r10-foreign-owner-late-response-receipt', {body: Buffer.from(JSON.stringify({cases:['R10-M05-01 partial','R10-M05-04 partial'],ownerThreadId:thread.id,foreignThreadId:foreignThread.id,observed:['actual owner memory response was held after host serialization','the owner review closed while its response was pending','a foreign project/thread review opened independently','after release the late owner response did not populate foreign rows or mutate memory'],unexecuted:['late same-owner detail/export replacement matrix','installed Windows row'],scope:'Actual browser App and real memory host. The foreign project/thread is fixture seed data; the crossing response is the real serialized host response, not a fabricated payload.'},null,2)),contentType:'application/json'});
});

test('R10-M05 a late owner export cannot complete in a foreign owner review', async ({page, memoryHost}, info) => {
  const {thread, proposed} = await createMemoryProject(page, memoryHost);
  const foreignPath = `${memoryHost.projectPath}-foreign`;
  await mkdir(foreignPath);
  const canonicalForeignPath = await realpath(foreignPath);
  const physical = await lstat(canonicalForeignPath, {bigint: true});
  const project = structuredClone(memoryHost.store.get('workspaceProject', thread.projectId!)) as {id: string; name: string; [key: string]: unknown};
  const root = structuredClone(memoryHost.store.get('workspaceProjectRoot', thread.projectId!)) as {projectId: string; path: string; identity: {dev: string; ino: string}; [key: string]: unknown};
  const foreignThread = structuredClone(memoryHost.store.get('thread', thread.id)) as {id: string; projectId: string; projectName: string; title: string; [key: string]: unknown};
  project.id = 'foreign-export-memory-project'; project.name = 'Foreign export memory project';
  root.projectId = project.id; root.path = canonicalForeignPath; root.identity = {dev: String(physical.dev), ino: String(physical.ino)};
  foreignThread.id = 'foreign-export-memory-thread'; foreignThread.projectId = project.id; foreignThread.projectName = project.name; foreignThread.title = 'Foreign export memory thread';
  memoryHost.store.internal('memory-r10.foreign-export-owner', null, () => {
    memoryHost.store.put('workspaceProject', project.id, null, project);
    memoryHost.store.put('workspaceProjectRoot', project.id, null, root);
    memoryHost.store.put('thread', foreignThread.id, foreignThread.id, foreignThread);
    return {};
  });
  await expect.poll(() => memoryHost.store.snapshot().threads.length).toBe(2);

  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  await expect(review(page)).toContainText(MEMORY_CLAIM);
  const downloads: string[] = [];
  page.on('download', download => downloads.push(download.suggestedFilename()));
  const actionsBefore = memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions')).length;
  const release = memoryHost.holdMemoryExports();
  try {
    await review(page).getByRole('button', {name: 'Export redacted JSON', exact: true}).click();
    await expect.poll(() => memoryHost.memoryExportHoldEntered).toBe(1);
    await closeReviewForThreadChange(page);
    await page.locator(`[data-thread-id="${foreignThread.id}"] .thread-item`).click();
    await expect(page.getByRole('button', {name: `${project.name}, Select project`, exact: true})).toBeVisible();
    await openReview(page);
    await expect(review(page)).toContainText('Foreign export memory project');
  } finally {
    release();
  }
  await expect.poll(() => memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/export') && request.status === 200).length).toBe(1);
  await page.waitForTimeout(250);
  expect(downloads).toEqual([]);
  await expect(review(page)).toContainText('Foreign export memory project');
  await expect(review(page)).not.toContainText('Redacted export download started.');
  await expect(review(page)).not.toContainText('Redacted export downloaded.');
  expect(memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions'))).toHaveLength(actionsBefore);
  expect((await memoryHost.memory(thread.id)).items.find(value => value.item.id === proposed.id)!.item.revision).toBe(1);
  await info.attach('memory-r10-foreign-owner-export-receipt', {body: Buffer.from(JSON.stringify({cases:['R10-M05-01 partial','R10-M05-04 partial'],ownerThreadId:thread.id,foreignThreadId:foreignThread.id,observed:['actual owner export response was held after host execution','the owner review closed while export completion was pending','a foreign project/thread review opened independently','after release the late owner export did not start a browser download, publish a success claim, or mutate memory'],unexecuted:['same-owner host-binding-change export race','installed Windows row'],scope:'Actual browser App and real memory host. The foreign project/thread is fixture seed data; the crossing export is the real host response, not a fabricated payload.'},null,2)),contentType:'application/json'});
});

test('R10-M05 a host-owned binding change during a held refresh cannot admit a stale mutation', async ({page, memoryHost}, info) => {
  const {thread, proposed} = await createMemoryProject(page, memoryHost);
  await openReview(page);
  await review(page).getByRole('tab', {name: 'Proposals', exact: true}).click();
  const row = memoryRow(review(page), proposed.id);
  await expect(row).toContainText('Proposed · revision 1');
  const release = memoryHost.holdMemoryResponses();
  try {
    await review(page).getByRole('button', {name: 'Refresh', exact: true}).click();
    await expect.poll(() => memoryHost.memoryResponseHoldEntered).toBe(1);
    await memoryHost.service.command({
      id: `binding-change-${thread.id}`,
      type: 'message.send',
      threadId: thread.id,
      payload: {content: 'Ordinary host-owned binding change while memory refresh is pending.', modelId: 'fixture/project-memory'},
    });
    expect(memoryHost.service.thread(thread.id).epoch).toBeGreaterThan(1);
  } finally {
    release();
  }
  await expect(row).toContainText('Proposed · revision 1');
  const mutationCount = memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions') && request.status === 200 && (request.body as {operation?: {action?: string}})?.operation?.action === 'accept').length;
  await row.getByRole('button', {name: memoryAction('Accept'), exact: true}).click();
  await expect(review(page)).toContainText('The reviewed project, account or conversation changed.');
  expect((await memoryHost.memory(thread.id)).items.find(value => value.item.id === proposed.id)!.item).toMatchObject({revision: 1, state: 'PROPOSED'});
  expect(memoryHost.requests.filter(request => request.method === 'POST' && request.url.endsWith('/memory/actions') && request.status === 200 && (request.body as {operation?: {action?: string}})?.operation?.action === 'accept')).toHaveLength(mutationCount);
  await review(page).getByRole('button', {name: 'Refresh', exact: true}).click();
  await expect(row).toContainText('Proposed · revision 1');
  expect((await memoryHost.memory(thread.id)).items.find(value => value.item.id === proposed.id)!.item.revision).toBe(1);
  await info.attach('memory-r10-binding-change-receipt', {body: Buffer.from(JSON.stringify({cases:['R10-M05-01 partial','R10-M05-04 partial'],itemId:proposed.id,threadId:thread.id,observed:['held response was serialized before a real host-owned foreground binding change','the late pre-change response could not authorize a stale accept','host boundary rejected the stale mutation with zero revision advance','explicit refresh reloaded the fresh binding scope'],unexecuted:['foreign-project row replacement matrix','late export owner-crossing proof','installed Windows row'],scope:'Actual browser App and real memory host. Fault timing is host-owned post-serialization response hold; the binding change is a real foreground command, not direct Store editing.'},null,2)),contentType:'application/json'});
});

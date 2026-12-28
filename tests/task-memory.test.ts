import { expect, it, vi, describe as describeUi, beforeAll as beforeAllUi, afterAll as afterAllUi } from 'vitest';
import { build as buildUi } from 'esbuild';
import { chromium as chromiumUi, expect as expectUi, type Browser as UiBrowser, type Page as UiPage } from '@playwright/test';
import { serviceTestFixture } from './fixtures/server-test-app.ts';
import { newTestPage as newUiTestPage } from './fixtures/bundled-browser.ts';
import type { RuntimeAdapter, StartRun, Thread } from '../packages/contracts';

async function fixture() {
  const starts: StartRun[] = [];
  const runtime: RuntimeAdapter = { configure() {}, models: async () => [{ id: 'test/model', provider: 'test', name: 'Test' }], start: async input => { starts.push(input); }, followUp: async input => { starts.push(input); }, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} };
  const { store, service } = serviceTestFixture('harness-memory-', { runtime, removeRoot: true });
  const command = async (type: string, payload: Record<string, unknown>, threadId?: string, id: string = crypto.randomUUID()) => service.command({ id, type, payload, threadId });
  const thread = (await command('thread.create', { title: 'Notes' })).result as Thread;
  return { store, service, starts, command, threadId: thread.id };
}
it('persists revisioned thread notes, exposes them, and restores them to the owning run', async () => {
  const x = await fixture();
  const first = await x.command('memory.save', { key: 'decision', content: 'Use UTC for exported dates.', baseRevision: 0 }, x.threadId, 'memory-retry');
  expect(await x.command('memory.save', { key: 'decision', content: 'Use UTC for exported dates.', baseRevision: 0 }, x.threadId, 'memory-retry')).toEqual(first);
  expect(x.store.snapshot().memory?.[0]).toMatchObject({ key: 'decision', content: 'Use UTC for exported dates.', revision: 1, threadId: x.threadId });
  await expect(x.command('memory.save', { key: 'decision', content: 'Wrong stale edit', baseRevision: 0 }, x.threadId)).rejects.toMatchObject({ code: 'STALE_MEMORY' });
  await x.command('message.send', { content: 'Continue', modelId: 'test/model' }, x.threadId);
  // Positive causal wait: the run start is asynchronous runtime work, so poll for it instead of guessing the scheduling latency.
  await vi.waitFor(() => expect(x.starts.length).toBeGreaterThan(0));
  expect(x.starts[0].memory).toContain('Use UTC for exported dates.');
  expect(x.starts[0].memory).not.toContain(x.store.dataDir);
  const other = (await x.command('thread.create', { title: 'Other' })).result as Thread;
  await expect(x.command('memory.delete', { key: 'decision', baseRevision: 1 }, other.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await x.command('memory.delete', { key: 'decision', baseRevision: 1 }, x.threadId);
  expect(x.store.snapshot().memory).toHaveLength(0);
});
it('bounds memory and never treats notes as effect receipts or authority', async () => {
  const x = await fixture();
  await expect(x.command('memory.save', { key: 'secret', content: 'sk-'+'0'.repeat(40), baseRevision: 0 }, x.threadId)).rejects.toMatchObject({ code: 'INVALID_MEMORY' });
  await expect(x.command('memory.save', { key: 'huge', content: 'a'.repeat(2000), baseRevision: 0 }, x.threadId)).rejects.toMatchObject({ code: 'INVALID_MEMORY' });
  await x.command('memory.save', { key: 'note', content: 'An agent note, not execution evidence.', baseRevision: 0 }, x.threadId);
  await x.command('message.send', { content: 'Continue', modelId: 'test/model' }, x.threadId);
  // Positive causal wait: the run start is asynchronous runtime work, so poll for it instead of guessing the scheduling latency.
  await vi.waitFor(() => expect(x.starts.length).toBeGreaterThan(0));
  const ctx = { threadId: x.threadId, runId: x.starts[0]!.runId, epoch: x.starts[0]!.epoch };
  const saved = await x.service.tool({ name: 'task_memory', args: { action: 'save', key: 'constraint', content: 'Keep source files intact.', baseRevision: 0 } }, ctx);
  expect(saved).toMatchObject({ key: 'constraint', revision: 1 });
  await x.command('run.stop', {}, x.threadId);
  await expect(x.service.tool({ name: 'task_memory', args: { action: 'save', key: 'late', content: 'Late', baseRevision: 0 } }, ctx)).rejects.toMatchObject({ code: 'CANCELLED_RUN' });
  expect(x.store.all('operation')).toHaveLength(0);
});
it('retains revision identity across forgetting and recreating a note key', async () => {
  const x = await fixture();
  await x.command('memory.save', { key: 'decision', content: 'Old decision', baseRevision: 0 }, x.threadId);
  await x.command('memory.delete', { key: 'decision', baseRevision: 1 }, x.threadId);
  await x.command('memory.save', { key: 'decision', content: 'A new decision', baseRevision: 0 }, x.threadId);
  await expect(x.command('memory.save', { key: 'decision', content: 'Stale editor overwrites', baseRevision: 1 }, x.threadId)).rejects.toMatchObject({ code: 'STALE_MEMORY' });
  expect(x.store.snapshot().memory?.[0].content).toBe('A new decision');
});

it('counts the normalized note against the total serialized memory budget', async () => {
  const x = await fixture();
  for (let i = 0; i < 5; i++) {
    await x.command('memory.save', { key: 'existing-' + i, content: 'a'.repeat(750), baseRevision: 0 }, x.threadId);
  }
  const result = await x.command('memory.save', { key: 'last', content: ' '.repeat(540) + 'short note', baseRevision: 0 }, x.threadId);
  expect(result.result).toMatchObject({ key: 'last', content: 'short note' });
  await expect(x.command('memory.save', { key: 'overflow', content: 'x'.repeat(250), baseRevision: 0 }, x.threadId))
    .rejects.toMatchObject({ code: 'MEMORY_FULL' });
});

// Issue #2826: a visible relative age must re-render at minute granularity while
// the surface is open, and unmounting the note must clear its interval.

const memoryNoteFixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {MemoryNote} from './apps/web/src/TaskMemory';
const note = {
  id: 'n1', threadId: 't1', key: 'decision', content: 'Use UTC for exported dates.',
  revision: 1, author: 'user',
  updatedAt: new Date(Date.now() - 57000).toISOString(),
};
window.__root = createRoot(document.getElementById('root'));
window.__note = note;
window.__root.render(<MemoryNote note={note} threadId="t1" />);
`;

describeUi('MemoryNote age ticking', () => {
  let browser: UiBrowser, script: string;
  beforeAllUi(async () => {
    script = (await buildUi({stdin: {contents: memoryNoteFixture, resolveDir: process.cwd(), loader: 'tsx'}, loader: {'.css': 'empty'}, bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', define: {'process.env.NODE_ENV': '"production"'}, banner: {js: 'if(typeof crypto!=="undefined"&&typeof crypto.randomUUID!=="function")crypto.randomUUID=function(){return"uuid-"+Math.random().toString(36).slice(2)};'}})).outputFiles[0]!.text;
    browser = await chromiumUi.launch({headless: true, ...(process.platform === 'win32' ? {channel: 'msedge'} : {})});
  });
  afterAllUi(async () => { await browser?.close(); }, 45000);
  async function open(): Promise<UiPage> {
    const page = await newUiTestPage(browser);
    await page.setContent('<div id="root"></div>');
    // setContent is not a navigation, so addInitScript never runs; install the
    // minute-compressing interval wrapper inline before the bundle evaluates.
    await page.evaluate(() => {
      const w = window as unknown as { __ticks: { set: number; cleared: number }; setInterval: typeof setInterval; clearInterval: typeof clearInterval };
      w.__ticks = { set: 0, cleared: 0 };
      const clockStart = Date.now();
      let clockOffset = 0;
      (window as unknown as { __advanceTime: (ms: number) => void }).__advanceTime = (ms: number) => { clockOffset += ms; };
      Object.defineProperty(Date, 'now', { value: () => clockStart + clockOffset });
      const originalSet = window.setInterval.bind(window), originalClear = window.clearInterval.bind(window);
      w.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
        w.__ticks.set++;
        return originalSet(handler, timeout !== undefined && timeout >= 60000 ? 30 : timeout, ...args);
      }) as typeof setInterval;
      w.clearInterval = ((id?: number) => { w.__ticks.cleared++; return originalClear(id); }) as typeof clearInterval;
    });
    await page.addScriptTag({content: script});
    return page;
  }
  it('flips the visible age from "just now" to "1m ago" at the minute boundary without any other render', async () => {
    const page = await open();
    const age = page.locator('.memory-note header small span');
    await expectUi(age).toHaveText('just now');
    await page.evaluate(() => (window as unknown as { __advanceTime: (ms: number) => void }).__advanceTime(4000));
    await expectUi(age).toHaveText('1m ago', {timeout: 8000});
  });
  it('clears the per-note minute interval when the note unmounts', async () => {
    const page = await open();
    await expectUi(page.locator('.memory-note')).toBeVisible();
    const before = await page.evaluate(() => (window as unknown as { __ticks: { set: number; cleared: number } }).__ticks);
    expect(before.set).toBeGreaterThanOrEqual(1);
    await page.evaluate(() => {
      const w = window as unknown as { __root: { render: (node: unknown) => void } };
      w.__root.render(null);
    });
    await expectUi.poll(async () => (await page.evaluate(() => (window as unknown as { __ticks: { cleared: number } }).__ticks.cleared))).toBeGreaterThan(before.cleared);
  });
});

// Issue #2825: adding or forgetting a note must announce through a persistent
// visually-hidden live region in TaskMemory (the fresh form unmounts on save,
// so it cannot carry the announcement itself).
const memoryPanelFixture = `
if (typeof crypto.randomUUID !== 'function') crypto.randomUUID = () => 'uuid-' + Math.random().toString(36).slice(2);
import React from 'react';
import {createRoot} from 'react-dom/client';
import {TaskMemory} from './apps/web/src/TaskMemory';
const saved = {
  id: 'n1', threadId: 't1', key: 'qa-note-1', content: 'Existing note.', revision: 1,
  author: 'user', updatedAt: new Date().toISOString(),
};
window.fetch = async (url, init) => {
  const path = String(url);
  const json = (body) => new Response(JSON.stringify(body), {status: 200, headers: {'Content-Type': 'application/json'}});
  if (path.startsWith('/api/bootstrap')) return json({csrfToken: 't'});
  if (path.startsWith('/api/commands')) {
    const body = JSON.parse(init.body);
    if (body.type === 'memory.save') return json({commandId: body.id, result: {id: 'n2', threadId: 't1', key: body.payload.key, content: body.payload.content, revision: (body.payload.baseRevision ?? 0) + 1, author: 'user', updatedAt: new Date().toISOString()}, seq: 2});
    if (body.type === 'memory.delete') return json({commandId: body.id, result: {}, seq: 3});
    return json({commandId: body.id, result: {}, seq: 4});
  }
  return new Response('not found', {status: 404});
};
function Notes() { const [shown, setShown] = React.useState(true); window.showNotes = setShown; return shown && <TaskMemory snapshot={{memory: [saved]}} threadId="t1" />; }
createRoot(document.getElementById('root')).render(<><input aria-label="Search threads" /><div aria-label="Rename" contentEditable /><Notes /></>);
`;

describeUi('TaskMemory structural announcements', () => {
  let browser: UiBrowser, script: string;
  beforeAllUi(async () => {
    script = (await buildUi({stdin: {contents: memoryPanelFixture, resolveDir: process.cwd(), loader: 'tsx'}, loader: {'.css': 'empty'}, bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', define: {'process.env.NODE_ENV': '"production"'}, banner: {js: 'if(typeof crypto!=="undefined"&&typeof crypto.randomUUID!=="function")crypto.randomUUID=function(){return"uuid-"+Math.random().toString(36).slice(2)};'}})).outputFiles[0]!.text;
    browser = await chromiumUi.launch({headless: true, ...(process.platform === 'win32' ? {channel: 'msedge'} : {})});
  });
  afterAllUi(async () => { await browser?.close(); }, 45000);
  async function open(): Promise<UiPage> {
    const page = await newUiTestPage(browser);
    // about:blank is an opaque origin without IndexedDB, which would leave draft
    // recovery permanently blocked; a routed http origin gives a real journal.
    await page.route('http://memory.fixture/', route => route.fulfill({body: '<div id="root"></div>', contentType: 'text/html'}));
    await page.goto('http://memory.fixture/');
    await page.addScriptTag({content: script});
    return page;
  }
  const region = (page: UiPage) => page.locator('.task-memory > span[role="status"]');
  it('announces "added" through a persistent live region after a fresh note saves', async () => {
    const page = await open();
    await expectUi(region(page)).toHaveText('');
    await page.getByRole('button', {name: 'Add memory note'}).click();
    await page.getByLabel('Name', { exact: true }).fill('qaadd');
    await page.getByLabel('Note content: new thread note').fill('A fresh note.');
    await page.getByRole('button', {name: 'Add note'}).click();
    await expectUi(region(page)).toHaveText('Note “qaadd” added.', {timeout: 5000});
  });
  it('announces "forgotten" through the same region after a saved note is deleted', async () => {
    const page = await open();
    await page.getByRole('button', {name: 'Forget qa-note-1'}).click();
    await page.getByRole('button', {name: 'Confirm forget qa-note-1'}).click();
    await expectUi(region(page)).toHaveText('Note “qa-note-1” forgotten.', {timeout: 5000});
  });
  it.each(['Search threads', 'Rename'])('opens a recovered note without taking the keyboard from %s', async field => {
    const page = await open();
    await page.getByRole('button', {name: 'Add memory note'}).click();
    await page.getByLabel('Note content: new thread note').fill('Unsaved.');
    await page.waitForTimeout(300);
    await page.evaluate(() => (window as unknown as { showNotes(shown: boolean): void }).showNotes(false));
    await page.getByLabel(field).focus();
    await page.evaluate(() => (window as unknown as { showNotes(shown: boolean): void }).showNotes(true));
    await expectUi(page.getByLabel('Note content: new thread note')).toHaveValue('Unsaved.');
    await expectUi(page.getByLabel('Name', { exact: true })).toBeEnabled();
    await expectUi(page.getByLabel(field)).toBeFocused();
  });
  it('clears the announcement when a subsequent add starts', async () => {
    const page = await open();
    await page.getByRole('button', {name: 'Forget qa-note-1'}).click();
    await page.getByRole('button', {name: 'Confirm forget qa-note-1'}).click();
    await expectUi(region(page)).toHaveText('Note “qa-note-1” forgotten.', {timeout: 5000});
    await page.getByRole('button', {name: 'Add memory note'}).click();
    await expectUi(region(page)).toHaveText('');
  });
});

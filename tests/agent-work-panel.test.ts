import {afterAll, beforeAll, describe, it} from 'vitest';
import {createBundledBrowser, openBundledPage} from './fixtures/bundled-browser.ts';
import {expect, type Browser} from '@playwright/test';

// Decision-level coverage for AgentWorkPanel (issue #1360): which rows and
// actions render per work state, and which command each action posts.
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {AgentWorkPanel} from './apps/web/src/agents-workspace/AgentWorkPanel';

const work = (over) => {
  const row = {
    workId: 'w1', role: 'CODE_WORKTREE', state: 'RUNNING', failureReason: null, blockedReason: null,
    steerSupported: true, reportedOutcome: null, verification: 'NOT_REPORTED', outputStatus: 'none', owner: {threadId: 'owner-thread-0001', runId: null, epoch: 0},
    worktree: '/tmp/work-w1', grants: [], budget: {tokens: 5000, ms: null}, outputRef: null,
    repairAttempts: 0, evidence: {refs: 2, stale: 1, outputRevision: null}, updatedAt: '2026-01-01T00:00:00Z', revision: 1,
    ...over,
  };
  row.workspace = {
    repository: 'Fixture repository', repositoryId: 'project-1', branch: 'agent/fixture-child', worktreeId: 'workspace-1',
    path: row.worktree, ownerThreadId: row.owner.threadId, ownerKind: 'delegate', retained: row.state === 'INTERRUPTED',
    ...(over && over.workspace || {}),
  };
  return row;
};
window.__work = work;
window.__works = [];window.__inputs = [];window.__roles = {CODE_WORKTREE: {available: true}};window.__budget = {reservedTokens: 5000, reservedMs: 60000, spentTokens: 1000, spentMs: 10000, admitted: 1, completed: 0, failed: 0, cancelled: 0, interrupted: 0, limits: {tokens: 10000, ms: 120000}};if (typeof crypto.randomUUID !== 'function') crypto.randomUUID = () => 'uuid-' + Math.random().toString(36).slice(2);
window.__sent = [];
window.__failList = false;
window.fetch = async (url, init) => {
  const path = String(url);
  const json = (body) => new Response(JSON.stringify(body), {status: 200, headers: {'Content-Type': 'application/json'}});
  if (path.startsWith('/api/bootstrap')) return json({csrfToken: 't', seq: 1, threads: [], messages: [], artifacts: [], userStates: [], data: [], requests: [], operations: [], resources: [], usage: {}, settings: {}, activeThreadId: null});
  if (path.startsWith('/api/agent-work/plan')) return json({extension: false, planId: 'p1'});
  if (path.startsWith('/api/agent-work/messages')) return json({messages: []});
  if (path.startsWith('/api/agent-work/inputs')) return json({inputs: window.__inputs});
  if (path.startsWith('/api/agent-work/output')) return json({workId: 'w1', output: {result: 'done'}, lateArtifacts: 0, reportedOutcome: 'COMPLETED', verification: 'VERIFIED', outputStatus: 'current', evidence: []});
  if (path.startsWith('/api/agent-work')) {
    if (window.__failList) return new Response(JSON.stringify({error: {code: 'UNAVAILABLE'}}), {status: 503, headers: {'Content-Type': 'application/json'}});
    return json({enabled: true, works: window.__works, budget: window.__budget, roles: window.__roles, resources: []});
  }
  if (path.startsWith('/api/commands')) { window.__sent.push(JSON.parse(init.body)); return json({commandId: 'c1', result: {}, seq: 1}); }
  return new Response('not found', {status: 404});
};
createRoot(document.getElementById('root')).render(<AgentWorkPanel threadId="thread-1" />);
`;

describe('AgentWorkPanel', () => {
  let browser: Browser, script: string;
  beforeAll(async () => { ({ browser, script } = await createBundledBrowser(fixture)); });
  afterAll(async () => { await browser?.close(); }, 45000);
  const open = (options?: Parameters<typeof openBundledPage>[2]) => openBundledPage(browser, script, options);

  it('keeps the empty state visible and lists works once expanded', async () => {
    const page = await open();
    const disclosure = page.locator('.agents-disclosure');
    await expect(disclosure).toHaveText('Agent work · 0', {timeout: 8000});
    await disclosure.click();
    await expect(page.locator('.agents-empty')).toHaveText('No admitted agent work yet.');
    await page.evaluate(() => { window.__works = [(window as unknown as {__work:(over:Record<string,unknown>)=>Record<string,unknown>}).__work({workId: 'w9', role: 'QA', steerSupported: false, owner: {threadId: 'owner-2', runId: null, epoch: 0}, worktree: null, budget: {tokens: null, ms: null}, evidence: {refs: 0, stale: 0, outputRevision: null}, updatedAt: '2026-01-01T00:00:00Z'})]; });
    await expect(disclosure).toHaveText('Agent work · 1', {timeout: 8000});
    await expect(page.locator('.agents-work-row')).toHaveCount(1);
    await expect(page.locator('.agents-work-row')).toContainText('Fixture repository · agent/fixture-child · workspace-1 · owner owner-2');
    await expect(page.locator('.agents-work-state')).toHaveText('RUNNING');
  });

  it('shows conservative child budget state and finite global remaining budget', async () => {
    const page = await open();
    await page.evaluate(() => { window.__works = [(window as unknown as {__work:(over:Record<string,unknown>)=>Record<string,unknown>}).__work({workId: 'w-budget', owner: {threadId: 'owner-budget', runId: null, epoch: 1}, worktree: null, budget: {tokens: 5000, ms: 60000}, evidence: {refs: 0, stale: 0, outputRevision: null}, updatedAt: '2026-01-01T00:00:00Z'})]; });
    await expect(page.locator('.agents-disclosure')).toHaveText('Agent work · 1', {timeout: 8000});
    await page.locator('.agents-disclosure').click();
    await expect(page.locator('.agents-work-body')).toContainText('Global budget: 5000 tokens / 60000 ms reserved · 1000 tokens / 10000 ms charged · remaining 4000 tokens / 50000 ms');
    await expect(page.locator('.agents-work-row')).toContainText('5000tok/60000ms reserved · used/remaining unknown');
  });

  it('formats singular and uncapped global budget measurements with spaces', async () => {
    const page = await open();
    await page.evaluate(() => {
      (window as unknown as {__budget: unknown}).__budget = {reservedTokens: 1, reservedMs: 0, spentTokens: 0, spentMs: 1, admitted: 1, completed: 0, failed: 0, cancelled: 0, interrupted: 0, limits: {tokens: null, ms: null}};
    });
    await expect(page.locator('.agents-disclosure')).toHaveText('Agent work · 0', {timeout: 8000});
    await page.locator('.agents-disclosure').click();
    await expect(page.locator('.agents-work-body')).toContainText('Global budget: 1 token / 0 ms reserved · 0 tokens / 1 ms charged · remaining uncapped', {timeout: 8000});
  });

  it('shows a static truthful unavailable state and hides admission controls when no roles are available', async () => {
    const page = await open({beforeScript: async target => {
      await target.addStyleTag({content: ':root{--border:#666;--muted:#aaa;--text:#eee}'});
      await target.addStyleTag({path: 'apps/web/src/agents-workspace/agents-workspace.css'});
    }});
    await page.evaluate(() => {
      (window as unknown as {__roles: Record<string, {available: boolean; reason?: string}>}).__roles = {
        PLAN_READ: {available: false, reason: 'no plan capability proof'},
        RESEARCH_READ: {available: false},
        CODE_WORKTREE: {available: false, reason: '   '},
        QA: {available: false, reason: 'no verification capability proof'},
      };
    });
    await expect(page.locator('.agents-disclosure')).toHaveText('Agent work · 0', {timeout: 8000});
    await page.locator('.agents-disclosure').click();
    const panel = page.locator('.agents-work-unavailable');
    await expect(panel).toBeVisible({timeout: 8000});
    await expect(panel.locator('h3')).toHaveText('Agent work unavailable');
    await expect(panel).toContainText('No work can be admitted because every role is unavailable.');
    await expect(panel.locator('li')).toHaveText([
      'Plan read — unavailable: no plan capability proof',
      'Research read — unavailable',
      'Code worktree — unavailable',
      'QA — unavailable: no verification capability proof',
    ]);
    await expect(panel).toContainText('Global budget: 5000 tokens / 60000 ms reserved · 1000 tokens / 10000 ms charged · remaining 4000 tokens / 50000 ms');
    await expect(page.getByText('Admit agent work')).toHaveCount(0);
    await expect(page.getByLabel('Role')).toHaveCount(0);
    await expect(panel.locator('a,button,input,select,textarea,summary,[tabindex]')).toHaveCount(0);
    await expect(panel).not.toContainText('PLAN_READ');
    await expect(panel).not.toContainText('RESEARCH_READ');
    await expect(panel).not.toContainText('CODE_WORKTREE');
    const style = await panel.evaluate(element => {
      const computed = getComputedStyle(element);
      const heading = getComputedStyle(element.querySelector('h3')!);
      return {marginTop: computed.marginTop, padding: computed.padding, border: computed.border, borderRadius: computed.borderRadius, background: computed.backgroundColor, display: computed.display, flexDirection: computed.flexDirection, gap: computed.gap, headingFontSize: heading.fontSize, headingLineHeight: heading.lineHeight, headingFontWeight: heading.fontWeight, transitionDuration: computed.transitionDuration};
    });
    expect(style).toMatchObject({marginTop: '8px', padding: '8px', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '6px', headingFontSize: '12px', headingLineHeight: '16px', headingFontWeight: '600', transitionDuration: '0s'});
    expect(style.border).toContain('1px');
    await page.evaluate(() => { window.__works = [(window as unknown as {__work:(over:Record<string,unknown>)=>Record<string,unknown>}).__work({workId: 'w-zero', role: 'QA', owner: {threadId: 'owner-zero', runId: null, epoch: 0}, worktree: null, budget: {tokens: 1, ms: null}, evidence: {refs: 0, stale: 0, outputRevision: null}, updatedAt: '2026-01-01T00:00:00Z'})]; });
    await expect(page.locator('.agents-disclosure')).toHaveText('Agent work · 1', {timeout: 8000});
    await expect(panel).toBeVisible();
    await expect(page.getByText('Admit agent work')).toHaveCount(0);
    await expect(page.locator('.agents-work-row')).toHaveCount(1);
    await expect(page.getByRole('button', {name: 'Open evidence for w-zero'})).toBeVisible();
  });

  it('enables Steer only for a running steerable work and posts agentWork.input', async () => {
    const page = await open();
    await page.evaluate(() => { window.__works = [(window as unknown as {__work:(over:Record<string,unknown>)=>Record<string,unknown>}).__work({updatedAt: '2026-01-01T00:00:00Z'})]; });
    await expect(page.locator('.agents-disclosure')).toHaveText('Agent work · 1', {timeout: 8000});
    await page.locator('.agents-disclosure').click();
    const input = page.getByLabel('Message work w1');
    const steer = page.getByRole('button', {name: 'Steer now'});
    await expect(steer).toBeEnabled();
    await expect(page.getByRole('button', {name: 'Stop w1'})).toBeVisible();
    await input.fill('rotate the tires');
    await steer.click();
    await expect.poll(async () => page.evaluate(() => window.__sent.map((entry: {type?:string;payload?:Record<string,unknown>}) => `${entry.type}:${entry.payload?.kind}:${entry.payload?.workId}:${entry.payload?.text}`))).toContain('agentWork.input:STEER:w1:rotate the tires');
    await expect(input).toHaveValue('');
    await page.getByLabel('Message work w1').fill('later');
    await page.getByRole('button', {name: 'Queue next'}).click();
    await expect.poll(async () => page.evaluate(() => window.__sent.map((entry: {type?:string;payload?:Record<string,unknown>}) => `${entry.type}:${entry.payload?.kind}`))).toContain('agentWork.input:FOLLOW_UP');
  });

  it('shows actual queue states and posts revision-checked edit, reorder, and cancel commands', async () => {
    const page = await open();
    await page.evaluate(() => { window.__works = [(window as unknown as {__work:(over:Record<string,unknown>)=>Record<string,unknown>}).__work({workId: 'w-queue', owner: {threadId: 'owner-thread-0001', runId: null, epoch: 0}, worktree: null, budget: {tokens: 5000, ms: null}, evidence: {refs: 0, stale: 0, outputRevision: null}, updatedAt: '2026-01-01T00:00:00Z'})]; (window as unknown as {__inputs: unknown[]}).__inputs = [
      {inputId: 'in-1', targetOwner: {threadId: 'owner-thread-0001'}, kind: 'FOLLOW_UP', order: 1, delivery: 'ACCEPTED', text: 'first queued', editable: true, createdAt: '2026-01-01T00:00:00Z', revision: 1},
      {inputId: 'in-2', targetOwner: {threadId: 'owner-thread-0001'}, kind: 'FOLLOW_UP', order: 2, delivery: 'ACCEPTED', text: 'second queued', editable: true, createdAt: '2026-01-01T00:00:00Z', revision: 1},
      {inputId: 'in-3', targetOwner: {threadId: 'owner-thread-0001'}, kind: 'FOLLOW_UP', order: 3, delivery: 'ENTERED_RUNTIME', text: 'already entered', editable: false, createdAt: '2026-01-01T00:00:00Z', revision: 1},
      {inputId: 'in-4', targetOwner: {threadId: 'owner-thread-0001'}, kind: 'FOLLOW_UP', order: 4, delivery: 'UNKNOWN', error: 'acknowledgment lost', text: 'ambiguous', editable: false, createdAt: '2026-01-01T00:00:00Z', revision: 1},
    ]; });
    await page.locator('.agents-disclosure').click();
    const first = page.locator('.agents-work-input').filter({hasText: 'first queued'});
    await expect(first).toContainText('#1');
    await expect(page.locator('.agents-work-input').filter({hasText: 'already entered'})).toContainText('entered runtime');
    await expect(page.locator('.agents-work-input').filter({hasText: 'ambiguous'})).toContainText('unknown, awaiting native receipt reconciliation: acknowledgment lost');
    await expect(page.locator('.agents-work-input').filter({hasText: 'already entered'}).getByLabel('Edit input')).toHaveCount(0);
    await first.getByLabel('Move input later').click();
    await expect.poll(async () => page.evaluate(() => window.__sent.map((entry: {type?:string;payload?:Record<string,unknown>}) => `${entry.type}:${(entry.payload?.orderedIds as string[] | undefined)?.join(',')}`))).toContain('agentWork.input.reorder:in-2,in-1');
    await first.getByLabel('Edit input').click();
    await page.getByLabel('Edit input in-1').fill('first revised');
    await page.getByRole('button', {name: 'Save', exact: true}).click();
    await expect.poll(async () => page.evaluate(() => window.__sent.map((entry: {type?:string;payload?:Record<string,unknown>}) => `${entry.type}:${entry.payload?.inputId}:${entry.payload?.text}:${entry.payload?.expectedRevision}`))).toContain('agentWork.input.edit:in-1:first revised:1');
    await first.getByLabel('Cancel input').click();
    await expect.poll(async () => page.evaluate(() => window.__sent.map((entry: {type?:string;payload?:Record<string,unknown>}) => `${entry.type}:${entry.payload?.inputId}`))).toContain('agentWork.input.cancel:in-1');
  });

  it('offers Resume for INTERRUPTED work and disables the send row for finished work', async () => {
    const page = await open();
    await page.evaluate(() => { window.__works = [
      (window as unknown as {__work:(over:Record<string,unknown>)=>Record<string,unknown>}).__work({workId: 'w1', state: 'INTERRUPTED', owner: {threadId: 'owner-1', runId: null, epoch: 0}, worktree: null, budget: {tokens: null, ms: null}, evidence: {refs: 0, stale: 0, outputRevision: null}, updatedAt: '2026-01-01T00:00:00Z'}),
      (window as unknown as {__work:(over:Record<string,unknown>)=>Record<string,unknown>}).__work({workId: 'w2', role: 'QA', state: 'COMPLETED_REPORTED', owner: {threadId: 'owner-2', runId: null, epoch: 0}, worktree: null, budget: {tokens: null, ms: null}, evidence: {refs: 0, stale: 0, outputRevision: null}, updatedAt: '2026-01-01T00:00:00Z'}),
    ]; });
    await expect(page.locator('.agents-disclosure')).toHaveText('Agent work · 2', {timeout: 8000});
    await page.locator('.agents-disclosure').click();
    await expect(page.locator('.agents-work-row').first()).toContainText('retained worktree');
    await page.getByRole('button', {name: 'Resume w1'}).click();
    await expect.poll(async () => page.evaluate(() => window.__sent.map((entry: {type?:string;payload?:Record<string,unknown>}) => `${entry.type}:${entry.payload?.workId}`))).toContain('agentWork.resume:w1');
    const w2 = page.locator('.agents-work-row').nth(1);
    await expect(w2.getByLabel('Message work w2')).toBeDisabled();
    await expect(w2.getByRole('button', {name: 'Steer now'})).toBeDisabled();
    await expect(w2.getByRole('button', {name: 'Queue next'})).toBeDisabled();
  });
});

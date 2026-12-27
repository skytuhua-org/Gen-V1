import { describe, expect, it } from 'vitest';
import { expect as browserExpect } from '@playwright/test';
import { bundledBrowserFixture } from './fixtures/bundled-browser.ts';
import { EMPTY_USAGE, type CompactionOutcomeV1, type Thread } from '../packages/contracts';
import { contextSegments } from '../apps/web/src/ContextMeter';
import { acceptedCompaction, compactionOutcomeText, ownedCompaction, ownedCompactionOutcome, visibleCompactionOutcomeText, compactionErrorAfterOutcome, compactionRejectionIsSynchronous, type ContextCompactionReport } from '../apps/web/src/ContextInspector';
import { runtimeUsageReport, usageCost, usageCount, usagePercent, usageReset } from '../apps/web/src/usage-presentation';

describe('reported context measurements', () => {
  it('keeps unknown category data unknown instead of fabricating Used or Other segments', () => {
    const value = contextSegments({ ...EMPTY_USAGE, contextTokens: 30, contextWindow: 100 });
    expect(value?.categories).toEqual([]);
    const partial = contextSegments({ ...EMPTY_USAGE, contextTokens: 30, contextWindow: 100, contextBreakdown: [{ label: 'System', tokens: 10 }] });
    expect(partial?.categories.map(item => item.label)).toEqual(['System']);
  });
  it('shows a context that is over its limit, and rejects unknown or duplicate category breakdowns', () => {
    expect(contextSegments({ ...EMPTY_USAGE, contextTokens: 101, contextWindow: 100 })).toMatchObject({ used: 101, total: 100 });
    expect(contextSegments({ ...EMPTY_USAGE, contextTokens: 1, contextWindow: 0 })).toBeNull();
    for (const contextBreakdown of [[{ label: 'Made up', tokens: 10 }], [{ label: 'System', tokens: 10 }, { label: 'System', tokens: 10 }]]) {
      expect(contextSegments({ ...EMPTY_USAGE, contextTokens: 30, contextWindow: 100, contextBreakdown })?.categories).toEqual([]);
    }
  });
  it('shows Free and Reserved only when reported and rejects inconsistent partitions', () => {
    const base = { ...EMPTY_USAGE, contextTokens: 30, contextWindow: 100 };
    expect(contextSegments(base)?.free).toBeUndefined();
    const value = contextSegments({ ...base, contextBreakdown: [{ label: 'Messages', tokens: 30 }, { label: 'Reserved', tokens: 10 }, { label: 'Free', tokens: 60 }] });
    expect(value?.complete).toBe(true); expect(value?.free).toBe(60);
    expect(contextSegments({ ...base, contextBreakdown: [{ label: 'Free', tokens: 99 }] })?.categories).toEqual([]);
  });
  it('ignores malformed breakdowns instead of throwing or manufacturing values', () => {
    for (const value of [{}, [null], [{ label: 'System', tokens: -1 }]]) {
      expect(contextSegments({ ...EMPTY_USAGE, contextTokens: 30, contextWindow: 100, contextBreakdown: value as never })?.categories).toEqual([]);
    }
  });
});

describe('compaction evidence ownership', () => {
  const thread = { id: 'owner', sessionPath: '/session', epoch: 2, runId: null, status: 'ready' } as Thread;
  const usage = { ...EMPTY_USAGE, contextTokens: 30, contextWindow: 100 };
  const report: ContextCompactionReport = { threadId: 'owner', sessionPath: '/session', epoch: 2, runId: 'compact', status: 'accepted',
    receipt: { id: 'receipt', threadId: 'owner', sessionPath: '/session', epoch: 2, runId: 'compact', beforeTokens: 80, afterTokens: 30, contextWindow: 100 } };
  it('requires an accepted receipt rather than a command acknowledgement or usage decrease', () => {
    expect(acceptedCompaction(thread, undefined, usage)).toBeUndefined();
    for (const status of ['pending', 'failed', 'cancelled'] as const) expect(acceptedCompaction(thread, { ...report, status }, usage)).toBeUndefined();
    expect(acceptedCompaction(thread, report, usage)?.freed).toBe(50);
  });
  it.each(['threadId', 'sessionPath', 'runId', 'epoch'] as const)('rejects a receipt with a different %s', field => {
    expect(acceptedCompaction(thread, { ...report, receipt: { ...report.receipt!, [field]: field === 'epoch' ? 1 : 'foreign' } }, usage)).toBeUndefined();
  });
  it('discards prior thread, session, epoch, stopped and active-run reports', () => {
    for (const patch of [{ id: 'other' }, { sessionPath: '/other' }, { epoch: 3 }, { runId: 'new-run' }, { status: 'stopped' as const }, { status: 'interrupted' as const }]) {
      expect(ownedCompaction({ ...thread, ...patch }, report)).toBeUndefined();
    }
  });
  it('does not claim a freed count from unreported or mismatched measurements', () => {
    expect(acceptedCompaction(thread, { ...report, receipt: { ...report.receipt!, beforeTokens: undefined } }, usage)?.freed).toBeUndefined();
    expect(acceptedCompaction(thread, report, { ...usage, contextTokens: 20 })?.freed).toBeUndefined();
    expect(acceptedCompaction(thread, { ...report, receipt: { ...report.receipt!, beforeTokens: 101 } }, usage)?.freed).toBeUndefined();
  });
});


describe('typed compaction outcomes', () => {
  const thread = { id: 'owner', sessionPath: '/session', epoch: 2, runId: null, status: 'ready' } as Thread;
  const outcome: CompactionOutcomeV1 = { version: 1, status: 'completed', reason: 'manual', runId: 'compact-run', threadId: 'owner', completedAt: '2026-01-01T00:00:00Z', beforeContextTokens: 604100, afterContextTokens: 76700 };
  it('uses exact completion, cancellation and failure copy', () => {
    expect(compactionOutcomeText(outcome)).toBe('Context compacted — freed 527.4K tokens');
    expect(compactionOutcomeText({ ...outcome, beforeContextTokens: null })).toBe('Context compacted');
    expect(compactionOutcomeText({ ...outcome, afterContextTokens: 604100 })).toBe('Context compacted');
    expect(compactionOutcomeText({ ...outcome, status: 'cancelled' })).toBe('Context compaction cancelled');
    expect(compactionOutcomeText({ ...outcome, status: 'failed' })).toBe('Context compaction failed');
  });
  it('keeps synchronous compaction rejection copy authoritative over an older outcome', () => {
    expect(visibleCompactionOutcomeText('', outcome)).toBe('Context compacted — freed 527.4K tokens');
    expect(visibleCompactionOutcomeText('Context could not be compacted. Try again.', outcome)).toBeUndefined();
    expect(compactionErrorAfterOutcome('Context could not be compacted. Try again.', 'owner:compact-run:done', 'owner:compact-run:done')).toBe('Context could not be compacted. Try again.');
    expect(compactionErrorAfterOutcome('Context could not be compacted. Try again.', 'owner:compact-run-2:done', 'owner:compact-run:done')).toBe('');
    expect(compactionRejectionIsSynchronous(undefined, undefined)).toBe(true);
    expect(compactionRejectionIsSynchronous(undefined, 'owner:compact-run:done')).toBe(false);
  });
  it('accepts only exact well-formed ownership and rejects foreign or malformed outcomes', () => {
    expect(ownedCompactionOutcome(thread, outcome)).toMatchObject({ runId: 'compact-run' });
    expect(ownedCompactionOutcome({ ...thread, id: 'other' }, outcome)).toBeUndefined();
    expect(ownedCompactionOutcome({ ...thread, sessionPath: null }, outcome)).toBeUndefined();
    expect(ownedCompactionOutcome(thread, { ...outcome, version: 2 as never })).toBeUndefined();
    expect(ownedCompactionOutcome(thread, { ...outcome, beforeContextTokens: 1.5 })).toBeUndefined();
    expect(ownedCompactionOutcome(thread, { ...outcome, status: 'accepted' as never })).toBeUndefined();
  });
});

describe('reported usage presentation', () => {
  it('retains reported zero and precision while rejecting invalid metrics', () => {
    expect(usageCount(0)).toBe('0'); expect(usageCount(null)).toBe('Not reported');
    expect(usageCount(-1)).toBe('Not reported'); expect(usageCount(NaN)).toBe('Not reported');
    expect(usagePercent(23.456)).toBe('23.5%'); expect(usagePercent(0)).toBe('0.0%'); expect(usagePercent(80)).toBe('80.0%'); expect(usagePercent(101)).toBe('Not reported');
    expect(usageCost({ amount: 0.00123456, currency: 'USD' })).toContain('0.00123456');
    expect(usageCost({ amount: 1e-25, currency: 'USD' })).toBe('0.0000000000000000000000001 USD');
    expect(usageCost({ amount: 0 })).toBe('0 (currency not reported)');
  });
  it('formats reset instants with a four-digit year and preserves unparseable reports', () => {
    expect(usageReset('2030-01-01T12:34:56Z')).toContain('2030');
    expect(usageReset('2030-01-01T12:34:56Z')).not.toContain('T12:34:56Z');
    expect(usageReset(null)).toBe('Not reported'); expect(usageReset('  ')).toBe('Not reported');
    expect(usageReset('After next request')).toBe('After next request');
  });
  it('adapts only the selected thread snapshot with no invented currency, reset, quota or totals', () => {
    const report = runtimeUsageReport({ id: 'owner', title: 'Owner', modelId: 'runtime/model' }, { ...EMPTY_USAGE, inputTokens: 7, cost: 0.5 });
    expect(report).toMatchObject({ scopeId: 'owner', scopeLabel: 'Owner', providerId: 'runtime', inputTokens: 7, cost: { amount: 0.5 } });
    expect(report?.cost?.currency).toBeUndefined(); expect(report?.limits?.every(limit => limit.reset === undefined)).toBe(true);
    expect(runtimeUsageReport(undefined, EMPTY_USAGE)).toBeUndefined();
  });
});

it('does not invent a reset time or timezone for incomplete provider dates', () => {
  for (const label of ['2030-01-01', '2030-01-01T12:34:56', 'January 2030']) {
    expect(usageReset(label)).toBe(label);
  }
  expect(usageReset('2030-01-01T12:34:56+02:00')).not.toContain('T12:34');
});

const fixture = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { ContextMeter } from './apps/web/src/ContextMeter';
import { nextNonmodalFocusable } from './packages/ui-shell/Popover';
window.nextNonmodalFocusable = nextNonmodalFocusable;
window.renderContextMeter = () => createRoot(document.getElementById('root')).render(<ContextMeter usage={{
  contextTokens: 6000, contextWindow: 10000, contextBreakdown: [
    { label: 'System', tokens: 1000 }, { label: 'Tools & MCP', tokens: 500, subitems: [{ label: 'Reported tool instructions', tokens: 500 }] },
    { label: 'Skills', tokens: 500 }, { label: 'Messages', tokens: 4000 }, { label: 'Reserved', tokens: 1000 }, { label: 'Free', tokens: 3000 },
  ],
}} />);`;

const bundled = bundledBrowserFixture(fixture);

it('nextNonmodalFocusable uses document order and skips disabled, hidden, inert, and popover controls', async () => {
  const page = await bundled.open();
  const result = await page.evaluate(() => {
    document.body.innerHTML = `<button id="before">Before</button><button id="anchor">Anchor</button><button id="disabled" disabled>Disabled</button><button id="hidden" style="display:none">Hidden</button><button id="inert" inert>Inert</button><div class="ui-popover"><button id="portal">Portal</button></div><button id="next">Next</button>`;
    const anchor = document.getElementById('anchor') as HTMLButtonElement;
    const first = (window as unknown as { nextNonmodalFocusable(anchor: HTMLElement): HTMLElement }).nextNonmodalFocusable(anchor).id;
    document.getElementById('next')?.remove();
    const fallback = (window as unknown as { nextNonmodalFocusable(anchor: HTMLElement): HTMLElement }).nextNonmodalFocusable(anchor).id;
    return { first, fallback };
  });
  expect(result).toEqual({ first: 'next', fallback: 'anchor' });
});

it('keeps category rows collapsed until hover preview latency and exposes exact disclosure labels', async () => {
  const page = await bundled.open();
  await page.evaluate(() => (window as unknown as { renderContextMeter(): void }).renderContextMeter());
  const rows = page.locator('.context-category-row');
  await browserExpect(rows).toHaveCount(6);
  await browserExpect(rows.locator('span')).toHaveText(['System', 'Tools & MCP', 'Skills', 'Messages', 'Reserved', 'Free']);
  for (const row of await rows.all()) {
    await browserExpect(row).toHaveAttribute('type', 'button');
    await browserExpect(row).toHaveAttribute('aria-expanded', 'false');
    await browserExpect(row).not.toHaveAttribute('aria-controls');
    await browserExpect(row).not.toHaveAttribute('aria-describedby');
  }
  const system = page.getByRole('button', { name: /^System/ }), detail = page.getByRole('region', { name: 'System context breakdown' });
  await system.hover(); await page.waitForTimeout(40); await browserExpect(detail).toHaveCount(0);
  await page.waitForTimeout(130); await browserExpect(detail).toBeVisible();
  await browserExpect(system).toHaveAttribute('aria-expanded', 'false');
  await browserExpect(system).toHaveAttribute('aria-describedby', await detail.getAttribute('id') ?? 'missing');
});

it('commits with Enter, closes with Space, suppresses focused reopen after Escape, and keeps one detail open', async () => {
  const page = await bundled.open();
  await page.evaluate(() => (window as unknown as { renderContextMeter(): void }).renderContextMeter());
  const system = page.getByRole('button', { name: /^System/ }), skills = page.getByRole('button', { name: /^Skills/ });
  const systemDetail = page.getByRole('region', { name: 'System context breakdown' });
  await system.focus(); await page.keyboard.press('Enter');
  await browserExpect(system).toHaveAttribute('aria-expanded', 'true'); await browserExpect(systemDetail).toBeVisible();
  await browserExpect(system).toHaveAttribute('aria-controls', await systemDetail.getAttribute('id') ?? 'missing');
  await page.keyboard.press('Space'); await browserExpect(system).toHaveAttribute('aria-expanded', 'false'); await browserExpect(systemDetail).toHaveCount(0);
  await page.keyboard.press('Enter'); await browserExpect(system).toHaveAttribute('aria-expanded', 'true');
  await skills.focus(); await page.keyboard.press('Enter'); await browserExpect(system).toHaveAttribute('aria-expanded', 'false'); await browserExpect(systemDetail).toHaveCount(0);
  await browserExpect(skills).toHaveAttribute('aria-expanded', 'true'); await browserExpect(page.getByRole('region', { name: /context breakdown/ })).toHaveCount(1);
  await page.keyboard.press('Escape'); await browserExpect(page.getByRole('region', { name: /context breakdown/ })).toHaveCount(0);
  await browserExpect(skills).toBeFocused(); await page.waitForTimeout(180); await browserExpect(page.getByRole('region', { name: /context breakdown/ })).toHaveCount(0);
});

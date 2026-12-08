import { expect, it } from 'vitest';
import { expect as browserExpect } from '@playwright/test';
import { bundledBrowserFixture } from './fixtures/bundled-browser.ts';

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

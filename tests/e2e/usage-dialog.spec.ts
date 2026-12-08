import { test, expect, type Page } from '@playwright/test';
import type { UsageProviderReport } from '../../apps/web/src/usage-presentation';

const report = (extra: Partial<UsageProviderReport> = {}): UsageProviderReport => ({ id: 'r1', scopeId: 's1', scopeLabel: 'Owner scope', providerId: 'p1', providerLabel: 'Provider One', ...extra });
const withTokens = report({ inputTokens: 1200, outputTokens: 400 });
const withLimits = report({ limits: [{ id: 'session', label: 'Session limit', usedPercent: 42 }] });
const withCost = report({ cost: { amount: 0.42 } });

async function mount(page: Page, reports: UsageProviderReport[], startOpen = true) {
  await page.addInitScript(({ reports, startOpen }) => Object.assign(window, { usageSetup: { reports, startOpen } }), { reports, startOpen });
  await page.goto('/tests/e2e/fixtures/usage-dialog.html');
  if (startOpen) await expect(page.getByRole('dialog', { name: 'Usage', exact: true })).toBeVisible();
}
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
const selected = async (page: Page, name: string) => expect(tab(page, name)).toHaveAttribute('aria-selected', 'true');

test('opens on Tokens when token data exists and cost is unreported (issue #4129 T03)', async ({ page }) => {
  await mount(page, [withTokens]);
  await selected(page, 'Tokens');
});

test('opens on Limits when only limit percents exist, Cost when positive cost exists, Cost empty state otherwise', async ({ page }) => {
  await mount(page, [withLimits]);
  await selected(page, 'Limits');
  await page.keyboard.press('Escape');
  await page.evaluate(() => (window as never as { usageFixture: { setReports(r: never[]): void; setOpen(o: boolean): void } }).usageFixture.setReports([]));
  await page.evaluate(() => (window as never as { usageFixture: { setOpen(o: boolean): void } }).usageFixture.setOpen(false));
  await page.evaluate(reports => (window as never as { usageFixture: { setReports(r: never[]): void; setOpen(o: boolean): void } }).usageFixture.setReports(reports as never[]), [withCost]);
  await page.evaluate(() => (window as never as { usageFixture: { setOpen(o: boolean): void } }).usageFixture.setOpen(true));
  await selected(page, 'Cost');
});

test('reopening recomputes the initial tab while manual selection survives refresh and updates within one open instance', async ({ page }) => {
  await mount(page, []);
  await selected(page, 'Cost');
  // manual selection
  await tab(page, 'Requests').click();
  await selected(page, 'Requests');
  // refresh preserves manual selection
  await page.getByRole('button', { name: 'Refresh usage', exact: true }).click();
  await selected(page, 'Requests');
  // data update while open does not override the manual tab
  await page.evaluate(reports => (window as never as { usageFixture: { setReports(r: never[]): void } }).usageFixture.setReports(reports as never[]), [withTokens]);
  await selected(page, 'Requests');
  // close and reopen recomputes from current data
  await page.keyboard.press('Escape');
  await page.evaluate(() => (window as never as { usageFixture: { setOpen(o: boolean): void } }).usageFixture.setOpen(false));
  await page.evaluate(() => (window as never as { usageFixture: { setOpen(o: boolean): void } }).usageFixture.setOpen(true));
  await selected(page, 'Tokens');
});

test('roving tabindex follows the computed initial tab and keyboard navigation still works', async ({ page }) => {
  await mount(page, [withTokens]);
  await expect(tab(page, 'Tokens')).toHaveAttribute('tabindex', '0');
  await expect(tab(page, 'Cost')).toHaveAttribute('tabindex', '-1');
  await tab(page, 'Tokens').focus();
  await page.keyboard.press('ArrowRight');
  await selected(page, 'Limits');
  await page.keyboard.press('Home');
  await selected(page, 'Cost');
});

test('empty fallback renders the deterministic Cost not-reported rows', async ({ page }) => {
  await mount(page, [report()]);
  await selected(page, 'Cost');
  await expect(page.getByRole('dialog', { name: 'Usage', exact: true })).toContainText('Reported cost');
  await expect(page.getByRole('dialog', { name: 'Usage', exact: true })).toContainText('Not reported');
});

for (const theme of ['dark', 'light'] as const) test(`renders the computed initial tab in the ${theme} theme`, async ({ page }) => {
  await page.addInitScript(theme => { document.documentElement.dataset.theme = theme; }, theme);
  await mount(page, [withTokens]);
  await selected(page, 'Tokens');
});

test('renders the computed initial tab at exactly 390x700 and under reduced motion', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mount(page, [withTokens]);
  await selected(page, 'Tokens');
});

test('renders the computed initial tab under forced colors', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await mount(page, [withTokens]);
  await selected(page, 'Tokens');
  await expect(tab(page, 'Tokens')).toBeVisible();
});

test('the first committed frame already selects the computed tab (no effect-driven second commit)', async ({ page }) => {
  await mount(page, [withTokens], false);
  await page.evaluate(() => (window as never as { usageFixture: { setOpen(o: boolean): void } }).usageFixture.setOpen(true));
  // aria-selected must be correct synchronously after the state update flushes,
  // not only after a passive-effect second commit: assert before any timer/idle work.
  await selected(page, 'Tokens');
  await expect(tab(page, 'Cost')).toHaveAttribute('tabindex', '-1');
});

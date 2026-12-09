import { expect, test, type Locator, type Page } from '@playwright/test';
import type { HostCommand } from '../../packages/contracts';
import { getPreferences, type UiPreferences } from '../../packages/contracts/preferences';
import { serveTaskFixture, taskFixture } from './task-interface-fixture';

async function openSettings(page: Page, width = 1440) {
  await page.setViewportSize({ width, height: width < 760 ? 720 : 1000 });
  const snapshot = taskFixture({ root: 'text', elements: { text: { type: 'Text', props: { text: 'Settings targeting fixture' } } } });
  snapshot.threads[0].projectId = 'project-targeting';
  snapshot.threads[0].projectName = 'Targeting project';
  const host = await serveTaskFixture(page, snapshot);
  await page.route('**/api/commands', async route => {
    const command = route.request().postDataJSON() as HostCommand;
    if (command.type !== 'settings.update') return route.fallback();
    host.commands.push(command);
    snapshot.settings.preferences = { ...getPreferences(snapshot.settings), ...(command.payload.preferences as Partial<UiPreferences>) };
    snapshot.seq++;
    await route.fulfill({ json: { commandId: command.id, seq: snapshot.seq, result: {} } });
  });
  await page.route('**/api/environment', route => route.fulfill({ json: { revision: 0, entries: [], secretStorageAvailable: false, appliesTo: 'new-project-terminals' } }));
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(composer).toBeEnabled();
  if (width < 760) { await composer.blur(); await page.keyboard.press('Control+,'); }
  else { await page.getByRole('button', { name: 'App controls', exact: true }).click(); await page.getByRole('menuitem', { name: 'Settings', exact: true }).click(); }
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(dialog).toBeVisible();
  return { host, dialog, search: dialog.getByRole('searchbox', { name: 'Search all settings' }) };
}

async function activateResult(dialog: Locator, query: string, name: string, activation: 'click' | 'enter' | 'space' = 'click') {
  const search = dialog.getByRole('searchbox', { name: 'Search all settings' });
  await search.fill(query);
  const result = dialog.locator('.settings-result').filter({ hasText: name }).first();
  await expect(result).toBeVisible();
  if (activation === 'click') await result.click();
  else {
    await result.focus();
    await result.press(activation === 'enter' ? 'Enter' : 'Space');
  }
}

async function expectCenteredInSettings(target: Locator, selector: string) {
  const metrics = await target.locator(selector).evaluate(element => {
    const viewport = element.closest('.settings-content')!;
    const targetRect = element.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
    const scrolling = viewport as HTMLElement, offset = (targetRect.top + targetRect.height / 2) - (bounds.top + bounds.height / 2);
    return { offset, fullyVisible: targetRect.top >= bounds.top && targetRect.bottom <= bounds.bottom, targetHeight: targetRect.height, viewportHeight: bounds.height, scrollTop: scrolling.scrollTop, maxScroll: scrolling.scrollHeight - scrolling.clientHeight };
  });
  if (metrics.targetHeight >= metrics.viewportHeight) return;
  const scrollRoom = metrics.offset >= 0 ? metrics.maxScroll - metrics.scrollTop : metrics.scrollTop;
  if (Math.abs(metrics.offset) <= scrollRoom + 1) expect(Math.abs(metrics.offset)).toBeLessThan(90);
  else expect(metrics.fullyVisible).toBe(true);
}

test('settings search focuses exact nested appearance controls by pointer and keyboard', async ({ page }) => {
  const { dialog } = await openSettings(page);

  await activateResult(dialog, 'save color', 'Save color');
  const saveColor = dialog.locator('[data-setting-id="appearance-save-color"]').first();
  await expect(saveColor).toBeFocused();
  await expectCenteredInSettings(dialog, '[data-setting-id="appearance-save-color"]');

  await activateResult(dialog, 'quiet hours', 'Quiet hours', 'space');
  await expect(dialog.locator('[data-setting-id="notification-quiet-hours"]')).toBeDisabled();
  await expect(dialog.locator('[data-setting-id="harness-notification-controls"]')).toBeFocused();

  await activateResult(dialog, 'deny rules', 'Deny rules (one pattern per line)', 'enter');
  await expect(dialog.locator('[data-setting-id="agent-file-deny-rules"]')).toBeFocused();
  await expectCenteredInSettings(dialog, '[data-setting-id="agent-file-deny-rules"]');
});

test('settings search focuses Apply when enabled and falls back to the owning row when disabled', async ({ page }) => {
  const { dialog } = await openSettings(page);

  await activateResult(dialog, 'appearance apply', 'Apply');
  const appearance = dialog.locator('[data-setting-id="harness-personalization"]');
  await expect(appearance).toBeFocused();
  await expect(appearance).toHaveAttribute('tabindex', '-1');

  await dialog.getByRole('combobox', { name: 'Density', exact: true }).click();
  await page.getByRole('option', { name: /^Touch/ }).click();

  await activateResult(dialog, 'appearance apply', 'Apply', 'enter');
  await expect(dialog.locator('[data-setting-id="appearance-apply"]')).toBeFocused();
});

test('settings search opens containing details and keeps exact targeting instant at narrow width', async ({ page }) => {
  const { dialog } = await openSettings(page, 520);
  await page.emulateMedia({ reducedMotion: 'reduce' });

  await activateResult(dialog, 'variable name', 'Variable name', 'enter');
  const variable = dialog.locator('[data-setting-id="environment-variable-name"]');
  await expect(variable).toBeFocused();
  await expect(dialog.locator('details[data-setting-id="harness-runtime"]')).toHaveJSProperty('open', true);
  await expect(dialog.locator('.settings-content')).not.toHaveCSS('scroll-behavior', 'smooth');
  await expect(dialog.locator('.settings-content')).not.toHaveCSS('overflow-x', 'scroll');
});

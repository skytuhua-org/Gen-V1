import { expect, test, type Locator, type Page } from '@playwright/test';
import type { HostCommand } from '../../packages/contracts';
import { getPreferences, type UiPreferences } from '../../packages/contracts/preferences';
import { serveTaskFixture, taskFixture } from './task-interface-fixture';

async function openSettings(page: Page, width = 1440) {
  await page.setViewportSize({ width, height: width < 760 ? 720 : 1000 });
  const snapshot = taskFixture({ root: 'text', elements: { text: { type: 'Text', props: { text: 'Settings targeting fixture' } } } });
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

async function activateResult(dialog: Locator, query: string, name: string) {
  const search = dialog.getByRole('searchbox', { name: 'Search all settings' });
  await search.fill(query);
  const result = dialog.locator('.settings-result').filter({ hasText: name }).first();
  await expect(result).toBeVisible();
  await result.click();
}

test('search opens the Advanced disclosure when a match lives inside it', async ({ page }) => {
  const { dialog } = await openSettings(page);

  await activateResult(dialog, 'High contrast', 'High contrast');
  await expect(dialog.locator('details[data-settings-advanced="appearance"]')).toHaveJSProperty('open', true);
  await expect(dialog.getByRole('switch', { name: 'High contrast', exact: true })).toBeFocused();

  await activateResult(dialog, 'Code line wrap', 'Code line wrap');
  await expect(dialog.getByRole('switch', { name: 'Code line wrap', exact: true })).toBeFocused();

  await activateResult(dialog, 'Learn from finished tasks', 'Learn from finished tasks');
  await expect(dialog.locator('details[data-settings-advanced="agent"]')).toHaveJSProperty('open', true);
  await expect(dialog.getByRole('switch', { name: 'Learn from finished tasks', exact: true })).toBeFocused();
});

test('settings dialog works at 360px wide with section picker and no horizontal overflow', async ({ page }) => {
  const { dialog } = await openSettings(page, 360);
  const picker = dialog.getByRole('combobox', { name: 'Settings section', exact: true });
  await expect(picker).toBeVisible();
  const overflows = await dialog.evaluate(el => el.scrollWidth > el.clientWidth + 1);
  expect(overflows).toBe(false);
  await picker.click();
  await page.getByRole('option', { name: 'Appearance', exact: true }).click();
  await expect(dialog.getByRole('heading', { level: 1, name: 'Appearance', exact: true })).toBeVisible();
});

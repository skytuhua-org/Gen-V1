import { expect, test, type Page } from '@playwright/test';
import { serveTaskFixture, taskFixture } from './task-interface-fixture';

async function openAppearance(page: Page, theme: 'dark' | 'light' | 'system' = 'dark') {
  const snapshot = taskFixture({ root: 'text', elements: { text: { type: 'Text', props: { text: 'Theme fixture' } } } });
  snapshot.settings.theme = theme;
  const host = await serveTaskFixture(page, snapshot);
  await page.route('**/api/environment', route => route.fulfill({ json: { revision: 0, entries: [], secretStorageAvailable: false } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'App controls', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('tablist', { name: 'Settings sections' }).getByRole('tab', { name: 'Appearance', exact: true }).click();
  const scheme = dialog.getByRole('combobox', { name: 'Theme', exact: true });
  await expect(scheme).toBeVisible();
  return { ...host, dialog, scheme };
}

const canvasColor = (page: Page) => page.locator('html').evaluate(node => getComputedStyle(node).getPropertyValue('--canvas').trim());

test('selecting Light applies and saves immediately with no Preview/Apply/Cancel', async ({ page }) => {
  const { dialog, scheme, commands } = await openAppearance(page, 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(dialog.getByRole('button', { name: 'Preview', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Apply', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
  await scheme.click();
  await page.getByRole('option', { name: 'Light', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await canvasColor(page)).toBe('#fff');
  await expect.poll(() => commands.filter(command => command.type === 'settings.update').at(-1)?.payload.theme).toBe('light');
});

test('System follows emulated prefers-color-scheme', async ({ page }) => {
  await openAppearance(page, 'system');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

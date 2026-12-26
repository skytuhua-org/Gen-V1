import { test, expect, type Page } from '@playwright/test';
import { taskFixture, serveTaskFixture } from './task-interface-fixture';

async function setup(page: Parameters<typeof serveTaskFixture>[0], composerSpellcheck = false) {
  const snapshot = taskFixture({ root: 'text', elements: { text: { type: 'Text', props: { text: 'Spellcheck integration fixture' } } } });
  snapshot.settings.preferences = { composerSpellcheck, spellcheckLanguage: null };
  const host = await serveTaskFixture(page, snapshot);
  await page.goto('/');
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  await draft.waitFor();
  return { ...host, draft };
}

async function openChatSettings(page: Page) {
  await page.getByRole('button', { name: 'App controls', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await dialog.getByRole('tablist', { name: 'Settings sections' }).getByRole('tab', { name: 'General', exact: true }).click();
  await dialog.locator('.settings-advanced>summary').click();
  return dialog;
}

test('prompt textarea follows the composer spellcheck preference while non-prose fields stay off', async ({ page }) => {
  const host = await setup(page);
  await expect(host.draft).toHaveAttribute('spellcheck', 'false');
  // The six non-prose inputs already carry spellCheck={false} in source; the two
  // rendered in this fixture (thread search stays unset-by-design absent here is
  // covered by the unit grep) — assert every rendered non-prose input that
  // declares the attribute keeps it false.
  for (const input of await page.locator('[spellcheck]').all()) await expect(input).toHaveAttribute('spellcheck', 'false');
  await host.publish();
});

test('enabling Check spelling in Settings flips the textarea attribute and persists', async ({ page }) => {
  const host = await setup(page);
  const dialog = await openChatSettings(page);
  const languageRow = dialog.locator('.settings-row-reveal');
  const toggle = dialog.getByRole('switch', { name: 'Check spelling', exact: true });
  await expect(languageRow).toHaveAttribute('data-open', 'false');
  await expect(languageRow).toHaveAttribute('inert', '');
  await toggle.click();
  await expect(languageRow).toHaveAttribute('data-open', 'true');
  await expect(languageRow).not.toHaveAttribute('inert', '');
  await expect.poll(() => host.commands.some(c => c.type === 'settings.update' && (c.payload.preferences as Record<string, unknown> | undefined)?.composerSpellcheck === true)).toBe(true);
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await expect(host.draft).toHaveAttribute('spellcheck', 'true');
  await page.reload();
  await expect(host.draft).toHaveAttribute('spellcheck', 'true');
});

test('spellcheck language search never targets the collapsed row', async ({ page }) => {
  await setup(page);
  const dialog = await openChatSettings(page);
  const search = dialog.getByRole('searchbox', { name: 'Search all settings', exact: true });
  await search.fill('spelling language');
  await expect(dialog.locator('.settings-result', { hasText: 'Spelling language' })).toHaveCount(0);
  await dialog.locator('.settings-result', { hasText: 'Check spelling' }).click();
  const toggle = dialog.getByRole('switch', { name: 'Check spelling', exact: true });
  await expect(toggle).toBeFocused();
  await toggle.click();
  await expect(dialog.locator('.settings-row-reveal')).toHaveAttribute('data-open', 'true');
  await search.fill('spelling language');
  await expect(dialog.locator('.settings-result', { hasText: 'Spelling language' })).toHaveCount(1);
  await dialog.locator('.settings-result', { hasText: 'Spelling language' }).click();
  await expect(dialog.locator('[data-setting-id="spellcheck-language"]')).toBeFocused();
});

test('General spellcheck rows render in light and dark, switch off and on', async ({ page }) => {
  for (const theme of ['light', 'dark'] as const) {
    const host = await setup(page);
    await page.evaluate(next => document.documentElement.dataset.theme = next, theme);
    const dialog = await openChatSettings(page);
    const row = dialog.locator('[data-setting-id="composer-spellcheck"]');
    await expect(row).toBeVisible();
    await page.screenshot({ path: `/tmp/gen-v1-journal/shots/settings-spellcheck-${theme}-off.png` });
    await dialog.getByRole('switch', { name: 'Check spelling', exact: true }).click();
    await expect(dialog.locator('.settings-row-reveal')).toHaveAttribute('data-open', 'true');
    await expect(dialog.getByText('Your browser chooses the spelling language.', { exact: true })).toBeVisible();
    await page.screenshot({ path: `/tmp/gen-v1-journal/shots/settings-spellcheck-${theme}-on.png` });
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
    void host;
  }
});

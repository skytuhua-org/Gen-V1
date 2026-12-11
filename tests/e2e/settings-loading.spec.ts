import { expect, test, type Page } from '@playwright/test';
import { serveTaskFixture, serveTaskSplitLayout, taskFixture } from './task-interface-fixture';
declare global { interface Window { failDraftWrites?: boolean } }

// The main pane intentionally starts empty without a saved selection.
async function openFixtureConversation(page: Page) {
  await page.getByRole('button', { name: 'Source-bound task fixture Ready', exact: true }).click();
  await expect(page.getByText('Synthetic local source data for the reusable renderer.', { exact: true })).toBeVisible();
}

test('Settings load on demand, retain focus and drafts, and reuse the loaded module', async ({ page }) => {
  const fixture = await serveTaskFixture(page, taskFixture({ root: 'note', elements: { note: { type: 'Input', props: { label: 'Review note', stateKey: 'note' } } } }));
  let requests = 0, release!: () => void, requested!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const requestedSettings = new Promise<void>(resolve => { requested = resolve; });
  await page.route('**/src/Settings.tsx*', async route => { requests++; requested(); await delayed; await route.continue(); });
  try {
    await page.goto('/', { waitUntil: 'commit' });
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await Promise.race([composer.waitFor({state:'visible'}), requestedSettings]);
    expect(requests).toBe(0); await expect(composer).toBeEnabled();
    await composer.fill('Keep my next message');
    const invoker = page.getByRole('button', { name: 'New thread', exact: true });
    await invoker.focus();
    await page.keyboard.press('Control+,');
    await expect(page.getByRole('status').filter({ hasText: 'Opening settings' })).toBeVisible();
    await expect(page.locator('.loading-state-skeleton .settings-navigation')).toBeVisible();
    await expect(page.locator('.loading-state-skeleton .settings-row')).toHaveCount(3);
    expect(requests).toBe(1);
    await page.getByRole('button', { name: 'Close dialog', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toHaveCount(0);
    await expect(invoker).toBeFocused();
    await page.keyboard.press('Control+,');
    await expect(page.getByRole('status').filter({ hasText: 'Opening settings' })).toBeVisible();
    expect(requests).toBe(1);
    release();
    const settings = page.locator('dialog.settings-dialog');
    await expect(settings).toBeVisible();
    expect(await settings.evaluate(node => node.contains(document.activeElement))).toBe(true);
    const search = settings.getByRole('searchbox', { name: 'Search all settings', exact: true });
    await search.fill('chat width'); const original = await search.elementHandle();
    await fixture.publish();
    await expect(search).toHaveValue('chat width');
    expect(await search.evaluate((node, previous) => node === previous, original)).toBe(true);
    await settings.getByRole('button', { name: 'Close dialog', exact: true }).click();
    await expect(composer).toHaveValue('Keep my next message');
    await expect(invoker).toBeFocused();
    const opener = page.getByRole('button', { name: 'App controls', exact: true });
    await opener.click(); await page.getByRole('menuitem', { name: 'Settings', exact: true }).click(); await expect(settings).toBeVisible();
    await page.keyboard.press('Escape'); await expect(settings).toHaveCount(0);
    await expect(opener).toBeFocused(); expect(requests).toBe(1);
  } finally { release(); }
});

test('a failed Settings chunk preserves the conversation and remains recoverable after a manual retry failure', async ({ page }) => {
  await serveTaskFixture(page, taskFixture({ root: 'note', elements: { note: { type: 'Input', props: { label: 'Review note', stateKey: 'note' } } } }));
  await serveTaskSplitLayout(page);
  let requests = 0; const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.route('**/src/Settings.tsx*', route => { requests++; void route.abort('failed'); });
  await page.goto('/');
  await openFixtureConversation(page);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true }), note = page.getByRole('textbox', { name: 'Review note', exact: true });
  await composer.fill('Keep the composer draft'); await note.fill('Keep the artifact draft');
  const original = await note.elementHandle(), opener = page.getByRole('button', { name: 'App controls', exact: true });
  await opener.click(); await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(dialog.getByRole('alert')).toContainText("Settings didn't load. Check your connection and try again.");
  await expect(dialog.getByRole('alert')).toContainText('If this keeps happening, reload the app.');
  await expect(dialog.locator('h2', { hasText: 'Settings' })).toBeFocused();
  await expect(composer).toHaveValue('Keep the composer draft'); await expect(note).toHaveValue('Keep the artifact draft');
  let navigations = 0; page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
  await dialog.getByRole('button', { name: 'Reload settings', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText("Settings didn't load. Check your connection and try again.");
  await expect(dialog.locator('h2', { hasText: 'Settings' })).toBeFocused();
  expect(navigations).toBe(0); expect(pageErrors).toEqual([]);
  expect(await note.evaluate((node, previous) => node === previous, original)).toBe(true);
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await expect(opener).toBeFocused(); await expect(note).toHaveValue('Keep the artifact draft');
});

test('a hanging Settings chunk reaches the bounded error state and retry remains manual', async ({ page }) => {
  await serveTaskFixture(page, taskFixture({ root: 'note', elements: { note: { type: 'Input', props: { label: 'Review note', stateKey: 'note' } } } }));
  let release!: () => void, requests = 0, completed = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/src/Settings.tsx*', async route => { requests++; await gate; await route.continue(); completed++; });
  try {
    await page.goto('/');
    await openFixtureConversation(page);
    await page.getByRole('button',{name:'App controls',exact:true}).click();await page.getByRole('menuitem',{name:'Settings',exact:true}).click();
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(dialog.getByRole('status').filter({ hasText: 'Opening settings' })).toBeVisible();
    const started = Date.now();
    await expect(dialog.getByRole('alert')).toContainText("Settings didn't load. Check your connection and try again.", { timeout: 11_000 });
    await expect(dialog.locator('h2', { hasText: 'Settings' })).toBeFocused();
    expect(Date.now() - started).toBeGreaterThanOrEqual(7_000);
    await expect(dialog.getByRole('button', { name: 'Reload settings', exact: true })).toBeEnabled();
    const chunkResponse = page.waitForResponse(response => response.url().includes('/src/Settings.tsx'));
    release();
    await chunkResponse;
    await expect.poll(() => completed).toBe(1);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(dialog.getByRole('alert')).toContainText("Settings didn't load. Check your connection and try again.");
    await dialog.getByRole('button', { name: 'Reload settings', exact: true }).click();
    await expect(dialog.getByRole('searchbox', { name: 'Search all settings', exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
    expect(requests).toBeGreaterThanOrEqual(1);
  } finally { release(); }
});

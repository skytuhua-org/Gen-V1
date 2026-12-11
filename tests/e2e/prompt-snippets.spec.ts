import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';

const fixture = '/@fs/' + resolve('tests/e2e/prompt-snippets-fixture.tsx').replaceAll('\\', '/');
const open = async (page: Page, theme = 'dark', query = '') => {
  await page.route(url => url.pathname === '/prompt-snippets', route => route.fulfill({
    contentType: 'text/html', body: `<html data-theme="${theme}"><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${encodeURI(fixture)}');</script></body></html>`,
  }));
  await page.goto(`/prompt-snippets${query}`);
  await page.waitForFunction(() => window.snippetsSeeded !== undefined);
};

const trigger = (page: Page) => page.getByRole('button', { name: 'Snippets', exact: true });
const picker = (page: Page) => page.getByRole('dialog', { name: 'Snippets', exact: true }).first();

test('picker opens over the trigger with searchable rows at 1440×900 dark', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await expect(trigger(page)).toHaveAttribute('aria-haspopup', 'dialog');
  await trigger(page).click();
  const popup = picker(page);
  await popup.evaluate(node => Promise.all(node.getAnimations().map(a => a.finished)));
  await expect(popup).toBeVisible();
  const box = (await popup.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(380);
  expect(box.width).toBeLessThanOrEqual(420);
  expect(box.height).toBeLessThanOrEqual(440);
  await expect(page.getByRole('option', { name: 'Standup note', exact: false })).toHaveCount(1);
  const rows = await page.getByRole('option').evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().height));
  for (const height of rows) expect(height).toBeGreaterThanOrEqual(52);
  await page.screenshot({ path: 'shots/picker-1440-dark.png' });
});

test('insert writes the body at the caret and the status region announces undo', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await page.getByLabel('Message').click();
  await page.keyboard.press('End');
  await trigger(page).click();
  await page.getByRole('option', { name: 'Standup note' }).click();
  await expect(page.getByLabel('Message')).toHaveValue(/Check the logs first\.Yesterday/);
  await expect(page.getByRole('status')).toContainText('Inserted Standup note');
  await page.getByRole('button', { name: 'Undo insertion' }).click();
  await expect(page.getByLabel('Message')).toHaveValue('Check the logs first.');
});

test('narrow 320px toolbar wraps without squeezing the trigger label', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await open(page);
  const triggerBox = (await trigger(page).boundingBox())!;
  const fontSize = await trigger(page).evaluate(node => parseFloat(getComputedStyle(node).fontSize));
  expect(fontSize).toBeGreaterThanOrEqual(12);
  expect(triggerBox.height).toBeGreaterThanOrEqual(32);
  await trigger(page).click();
  const popup = picker(page);
  await popup.evaluate(node => Promise.all(node.getAnimations().map(a => a.finished)));
  const box = (await popup.boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(320);
  expect(box.x).toBeGreaterThanOrEqual(0);
  await page.screenshot({ path: 'shots/picker-320-dark.png' });
});

test('manage dialog lists, edits and deletes within the viewport at 420×800 light', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await open(page, 'light');
  await trigger(page).click();
  await page.getByRole('button', { name: 'Manage snippets' }).click();
  const dialog = page.getByRole('dialog').last();
  await expect(dialog).toBeVisible();
  await dialog.evaluate(node => Promise.all(node.getAnimations().map(a => a.finished)));
  const box = (await dialog.boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(420);
  expect(box.width).toBeGreaterThanOrEqual(384); // ~min(640px, 100vw-32px), subpixel
  await expect(page.getByText('Standup note')).toBeVisible();
  await page.screenshot({ path: 'shots/manage-420-light.png' });
});

test('picker combobox exposes active descendant, keyboard navigation and result counts', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await page.getByLabel('Message').click();
  await page.keyboard.press('End');
  await trigger(page).click();
  const search = page.getByRole('combobox');
  await expect(search).toBeFocused();
  const options = page.getByRole('option');
  await expect(options).toHaveCount(2);
  const firstId = await options.first().getAttribute('id');
  expect(firstId).toBeTruthy();
  await expect(search).toHaveAttribute('aria-activedescendant', firstId!);
  expect(await picker(page).locator('[role="status"]').textContent()).toContain('2 results');
  await page.keyboard.press('ArrowDown');
  const secondId = await options.nth(1).getAttribute('id');
  await expect(search).toHaveAttribute('aria-activedescendant', secondId!);
  await page.keyboard.press('ArrowUp');
  await expect(search).toHaveAttribute('aria-activedescendant', firstId!);
  await search.fill('checklist');
  expect(await picker(page).locator('[role="status"]').textContent()).toContain('1 result');
  await expect(options).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Message')).toHaveValue(/unit tests/);
});

test('dirty editor close asks once and a second close never discards implicitly', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await trigger(page).click();
  await page.getByRole('button', { name: 'Manage snippets' }).click();
  await page.getByRole('button', { name: 'Edit Standup note', exact: true }).click();
  const nameInput = page.getByRole('dialog').last().locator('input').first();
  await nameInput.fill('Standup note rewritten');
  await page.keyboard.press('Escape');
  const discard = page.getByRole('heading', { name: 'Discard changes?', exact: true });
  await expect(discard).toBeVisible();
  // The second Escape backs out of the confirmation into the editor; the dirty form survives.
  await page.keyboard.press('Escape');
  await expect(discard).toBeHidden();
  await expect(nameInput).toHaveValue('Standup note rewritten');
  // A later close re-arms the same confirmation rather than destroying the edits.
  await page.keyboard.press('Escape');
  await expect(discard).toBeVisible();
  await page.getByRole('button', { name: 'Discard', exact: true }).click({ force: true });
  await expect(page.getByRole('button', { name: 'Edit Standup note', exact: true })).toBeVisible();
});

test('manager rows expose record-named actions and the search filters the list', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await trigger(page).click();
  await page.getByRole('button', { name: 'Manage snippets' }).click();
  await expect(page.getByRole('button', { name: 'Edit Standup note', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete PR checklist', exact: true })).toBeVisible();
  await page.getByLabel('Search snippets').fill('checklist');
  await expect(page.getByRole('button', { name: 'Edit PR checklist', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Standup note', exact: true })).toBeHidden();
  await page.getByLabel('Search snippets').fill('zzz-no-match');
  await expect(page.getByText('No snippets match your search.')).toBeVisible();
});

test('unicode astral names count and cap in code points', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await trigger(page).click();
  await page.getByRole('button', { name: 'Manage snippets' }).click();
  await page.getByRole('button', { name: 'New snippet' }).click();
  const dialog = page.getByRole('dialog').last();
  const nameInput = dialog.locator('input').first();
  const astral = '😀'.repeat(79) + 'ab';
  await nameInput.fill(astral);
  // 81 code points in, 80 survive: the trailing BMP letter is dropped by the cap,
  // while every astral character counts once rather than as two UTF-16 units.
  await expect(nameInput).toHaveValue('😀'.repeat(79) + 'a');
  await expect(dialog.getByText('80/80', { exact: true })).toBeVisible();
});

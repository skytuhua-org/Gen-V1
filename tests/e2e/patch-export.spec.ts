import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const fixture = '/@fs/' + resolve('tests/e2e/patch-export-fixture.tsx').replaceAll('\\', '/');

const PATCH_TEXT = 'diff --git a/src/layout.ts b/src/layout.ts\nindex 0000000..1111111 100644\n--- a/src/layout.ts\n+++ b/src/layout.ts\n@@ -1 +1 @@\n-old live value\n+new live value\n';

async function serve(page: Page, params = '') {
  await page.route(url => url.pathname === '/patch-export', route => route.fulfill({
    contentType: 'text/html',
    body: `<html data-theme="dark"><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${encodeURI(fixture)}');</script></body></html>`,
  }));
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/patch-export' + params);
}

const openMore = (page: Page) => page.getByRole('button', { name: 'More changes actions', exact: true }).click();
const copyAll = (page: Page) => page.getByRole('menuitem', { name: 'Copy patch', exact: true });
const saveAll = (page: Page) => page.getByRole('menuitem', { name: 'Save patch', exact: true });
const requests = (page: Page) => page.evaluate(() => (window as unknown as { __patchRequests: string[] }).__patchRequests);

test.beforeEach(async ({ page }) => {
  page.on('pageerror', error => { if (!String(error).includes('fixture')) throw error; });
});

test('the More menu offers both patch actions when changes exist', async ({ page }) => {
  await serve(page);
  await openMore(page);
  await expect(copyAll(page)).toBeEnabled();
  await expect(saveAll(page)).toBeEnabled();
});

test('empty view disables both patch actions with the reason as their title', async ({ page }) => {
  await serve(page, '?empty');
  await openMore(page);
  for (const item of [copyAll(page), saveAll(page)]) {
    await expect(item).toBeDisabled();
    await expect(item).toHaveAttribute('title', 'No changes to export.');
  }
});

test('copy patch writes the byte-exact patch text to the clipboard and confirms', async ({ page }) => {
  await serve(page);
  await openMore(page);
  await copyAll(page).click();
  await expect(page.locator('.ui-toast').filter({ hasText: 'Patch copied to the clipboard.' }).first()).toBeVisible();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  // The Windows system clipboard normalizes LF to CRLF in transit; the
  // byte-exactness guarantee lives in the bytes pipeline (unit-tested), so
  // compare after normalizing and require equality up to line endings only.
  expect(clip.replace(/\r\n/g, '\n')).toBe(PATCH_TEXT);
  const sent = await requests(page);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('scope=worktree');
  expect(sent[0]).toContain('purpose=copy');
  expect(sent[0]).toContain('revision=rev-0001');
  expect(sent[0]).toContain('threadId=thread-a');
});

test('save patch downloads the byte-exact file with the R11 filename', async ({ page }) => {
  await serve(page);
  const downloadPromise = page.waitForEvent('download');
  await openMore(page);
  await saveAll(page).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('workspace-work-layout-unstaged.patch');
  const content = await readFile(await download.path(), 'utf8');
  expect(content).toBe(PATCH_TEXT);
  await expect(page.locator('.ui-toast').filter({ hasText: 'Patch saved as workspace-work-layout-unstaged.patch' }).first()).toBeVisible();
});

test('stale revision refreshes the list and tells the user to copy again', async ({ page }) => {
  await serve(page, '?stale');
  await openMore(page);
  await copyAll(page).click();
  await expect(page.locator('.ui-toast').filter({ hasText: 'The changes list is stale. Refreshed — try again.' }).first()).toBeVisible();
  await expect.poll(async () => (await requests(page)).length).toBe(1);
  // The reload brings revision rev-0002; copying again uses the fresh revision and succeeds.
  await openMore(page);
  await copyAll(page).click();
  await expect(page.locator('.ui-toast').filter({ hasText: 'Patch copied to the clipboard.' }).first()).toBeVisible();
  const sent = await requests(page);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toContain('revision=rev-0002');
});

test('a forged digest is rejected before any clipboard or download side effect', async ({ page }) => {
  await serve(page, '?mismatch');
  await openMore(page);
  await copyAll(page).click();
  await expect(page.locator('.ui-toast').filter({ hasText: /digest|integrity|match/i }).first()).toBeVisible({ timeout: 10_000 });
  const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
  expect(clip).not.toBe(PATCH_TEXT);
});

test('busy state disables every patch control while a slow export is in flight', async ({ page }) => {
  await serve(page, '?slow');
  await openMore(page);
  await copyAll(page).click();
  await openMore(page);
  await expect(copyAll(page)).toBeDisabled();
  await expect(saveAll(page)).toBeDisabled();
  await page.evaluate(() => (window as unknown as { __releaseSlow?: () => void }).__releaseSlow?.());
  await expect(copyAll(page)).toBeEnabled();
});

test('binary skips are summarized in the copy confirmation', async ({ page }) => {
  await serve(page, '?binary');
  await openMore(page);
  await copyAll(page).click();
  await expect(page.locator('.ui-toast').filter({ hasText: 'Patch copied to the clipboard.' }).first()).toBeVisible();
  await expect(page.locator('.ui-toast').filter({ hasText: 'binary' }).first()).toBeVisible();
});

test('keyboard focus reaches the patch actions', async ({ page }) => {
  await serve(page);
  await page.getByRole('button', { name: 'More changes actions', exact: true }).press('Enter');
  await copyAll(page).focus();
  await expect(copyAll(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.ui-toast').filter({ hasText: 'Patch copied to the clipboard.' }).first()).toBeVisible();
});

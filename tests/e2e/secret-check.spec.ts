// Test-only spec: secret-check sheet (issue #1331 T06). The sheet renders
// through the shared-panels fixture harness (?pr-panels=secret-check) with the
// preflight/approve routes mocked per scenario.
import { expect, test, type Page } from '@playwright/test';

const cleanResult = {
  version: 1, rulesVersion: 2, scope: 'commit', findings: [], skipped: [], incomplete: false,
};
const stillResult = {
  version: 1, rulesVersion: 2, scope: 'commit',
  findings: [
    { id: 'f1', ruleId: 'github-token', ruleLabel: 'GitHub token', confidence: 'high', path: 'src/config.ts', line: 12, preview: 'ghp_…xxxx', fingerprint: 'a'.repeat(32) },
    { id: 'f2', ruleId: 'aws-access-key', ruleLabel: 'AWS access key', confidence: 'high', path: 'src/config.ts', line: 30, preview: 'AKIA…xxxx', fingerprint: 'b'.repeat(32) },
    { id: 'f3', ruleId: 'generic-api-key', ruleLabel: 'Generic API key', confidence: 'medium', path: 'docs/readme.md', line: 4, preview: 'key_…xxxx', fingerprint: 'c'.repeat(32) },
  ],
  skipped: [], incomplete: false,
};

async function mockBase(page: Page) {
  await page.route('**/api/**', (route) => route.fulfill({ status: 404, json: { error: { message: 'Unconfigured fixture request' } } }));
  await page.route('**/api/bootstrap', (route) => route.fulfill({ json: { csrfToken: 'fixture' } }));
  await page.route('**/api/projects/project-one/git?*', (route) => route.fulfill({ json: { head: 'a'.repeat(40), revision: 'c'.repeat(64), branch: 'gen/review', mode: 'managed', gitWrite: true, files: [], diff: '', stagedDiff: '', truncated: false } }));
}

async function openSheet(page: Page, variant = 'commit') {
  await mockBase(page);
  await page.goto(`/shared-panels-check?project=1&pr-panels=secret-check&variant=${variant}`);
  return page.getByRole('dialog');
}

test.beforeEach(async ({ page }) => {
  await mockBase(page);
});

test('blocked commit scan opens with grouped rows, badges and masked previews', async ({ page }) => {
  const sheet = await openSheet(page);
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('Possible secrets in this commit');
  await expect(sheet.locator('.secret-check-summary')).toHaveText('3 findings in 2 files');
  const groups = sheet.locator('.secret-check-group');
  await expect(groups).toHaveCount(2);
  await expect(groups.nth(0).locator('.secret-check-path')).toHaveAttribute('title', 'docs/readme.md');
  await expect(groups.nth(1).locator('.secret-check-path')).toHaveAttribute('title', 'src/config.ts');
  await expect(groups.nth(1).locator('.secret-check-count')).toHaveText('2');
  const rows = sheet.locator('.secret-check-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveAccessibleName('Possible secret: Generic API key in docs/readme.md line 4');
  await expect(rows.nth(1)).toHaveAccessibleName('Likely secret: GitHub token in src/config.ts line 12');
  await expect(rows.nth(1).locator('.secret-check-badge')).toContainText('Likely secret');
  await expect(rows.nth(2).locator('.secret-check-badge')).toContainText('Likely secret');
  await expect(rows.nth(1).locator('.secret-check-preview')).toHaveText('ghp_…xxxx');
  // No raw secret material anywhere in the sheet.
  await expect(sheet).not.toContainText('ghp_1');
});

test('initial focus lands on Cancel', async ({ page }) => {
  const sheet = await openSheet(page);
  await expect(sheet.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
});

test('primary stays disabled until the checkbox when high findings exist', async ({ page }) => {
  const sheet = await openSheet(page);
  const primary = sheet.getByRole('button', { name: 'Commit anyway' });
  await expect(primary).toBeVisible();
  await expect(primary).toBeDisabled();
  await sheet.getByRole('checkbox').check();
  await expect(primary).toBeEnabled();
});

test('approve then retry carries the secretApprovalId', async ({ page }) => {
  const sheet = await openSheet(page);
  await page.route('**/api/projects/project-one/secret-scan/approve', async (route) => {
    const body = route.request().postDataJSON() as { scanId: string; fingerprints: string[]; acknowledgedHigh: boolean };
    expect(body.scanId).toBe('scan-1');
    expect(body.fingerprints).toHaveLength(3);
    expect(body.acknowledgedHigh).toBe(true);
    await route.fulfill({ json: { approvalId: 'approval-1', expiresAt: new Date(Date.now() + 300000).toISOString() } });
  });
  await sheet.getByRole('checkbox').check();
  await sheet.getByRole('button', { name: 'Commit anyway' }).click();
  await expect(page.getByLabel('Retry invocations')).toHaveText('approval-1');
  await expect(page.getByLabel('Sheet state')).toHaveText('closed');
});

test('re-check clean shows "No secrets found" and a plain primary retry', async ({ page }) => {
  const sheet = await openSheet(page);
  await page.route('**/api/projects/project-one/secret-scan?*', (route) => route.fulfill({ json: { scanId: null, result: cleanResult } }));
  await page.route('**/api/projects/project-one/secret-scan', (route) => route.fulfill({ json: { scanId: null, result: cleanResult } }));
  await sheet.getByRole('button', { name: 'Re-check' }).click();
  await expect(sheet.getByRole('status')).toContainText('No secrets found');
  const primary = sheet.getByRole('button', { name: 'Commit', exact: true });
  await expect(primary).toBeEnabled();
  await primary.click();
  await expect(page.getByLabel('Retry invocations')).toHaveText('plain');
});

test('re-check with findings reports "Still N findings"', async ({ page }) => {
  const sheet = await openSheet(page);
  await page.route('**/api/projects/project-one/secret-scan', (route) => route.fulfill({ json: { scanId: 'scan-2', result: stillResult } }));
  await sheet.getByRole('button', { name: 'Re-check' }).click();
  await expect(sheet.getByRole('status')).toContainText('Still 3 findings');
  await expect(sheet.getByRole('button', { name: 'Commit anyway' })).toBeVisible();
});

test('Cancel closes without retrying and keeps the composer untouched', async ({ page }) => {
  const sheet = await openSheet(page);
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByLabel('Retry invocations')).toHaveText('');
  await expect(page.getByLabel('Composer draft')).toHaveValue('');
});

test('Ask agent inserts the exact removal request without values and does not send', async ({ page }) => {
  const sheet = await openSheet(page);
  await sheet.getByRole('button', { name: 'Ask agent to remove' }).click();
  const draft = await page.getByLabel('Composer draft').inputValue();
  expect(draft.startsWith('Remove these possible secrets from the working copy, load them from environment variables or a git-ignored file instead, and tell me which keys need rotating:')).toBe(true);
  expect(draft).toContain('- src/config.ts:12 (GitHub token)');
  expect(draft).toContain('- src/config.ts:30 (AWS access key)');
  expect(draft).toContain('- docs/readme.md:4 (Generic API key)');
  expect(draft).not.toContain('ghp_');
  // Sheet stays open; the draft is never sent anywhere.
  await expect(sheet).toBeVisible();
});

test('Escape closes the sheet', async ({ page }) => {
  const sheet = await openSheet(page);
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
});

test('push variant shows guidance and commit suffix rows', async ({ page }) => {
  const sheet = await openSheet(page, 'push');
  await expect(sheet).toContainText('Possible secrets in commits you’re pushing');
  await expect(sheet).toContainText('These commits aren’t pushed yet. Remove the secret from the commit history before pushing, and rotate any real key.');
  const rows = sheet.locator('.secret-check-row');
  // #4136 item 5: the commit suffix names the commit by sha and subject so
  // multi-commit pushes are distinguishable.
  await expect(rows.nth(1).locator('.secret-check-commit')).toHaveText('in commit 1a2b3c4: wire the deploy tokens');
  await expect(rows.nth(2).locator('.secret-check-commit')).toHaveText('in commit 2b3c4d5: rotate the aws keys');
  await expect(rows.nth(0).locator('.secret-check-commit')).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Push anyway' })).toBeVisible();
});

test('incomplete scan adds the not-checked suffix to the summary', async ({ page }) => {
  const sheet = await openSheet(page, 'incomplete');
  await expect(sheet.locator('.secret-check-summary')).toHaveText('3 findings in 2 files · 1 file not checked (binary)');
});

test('narrow 400px layout stacks the footer buttons full-width', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 700 });
  const sheet = await openSheet(page);
  const primary = sheet.getByRole('button', { name: 'Commit anyway' });
  const cancel = sheet.getByRole('button', { name: 'Cancel', exact: true });
  const primaryBox = (await primary.boundingBox())!;
  const cancelBox = (await cancel.boundingBox())!;
  // Stacked: primary sits above Cancel rather than beside it.
  expect(primaryBox.y + primaryBox.height).toBeLessThanOrEqual(cancelBox.y + 1);
  const sheetBox = (await sheet.boundingBox())!;
  expect(primaryBox.width).toBeGreaterThan(sheetBox.width * 0.8);
});

test('reduced motion renders rows without transforms', async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  await mockBase(page);
  await page.goto('/shared-panels-check?project=1&pr-panels=secret-check&variant=commit');
  const row = page.locator('.secret-check-row').first();
  await expect(row).toBeVisible();
  const transform = await row.evaluate((node) => getComputedStyle(node).transform);
  expect(transform === 'none' || transform === '').toBe(true);
  const duration = await row.evaluate((node) => getComputedStyle(node).transitionDuration);
  expect(parseFloat(duration)).toBeLessThanOrEqual(0.08);
  await context.close();
});

test('light and dark theme screenshots', async ({ page }, testInfo) => {
  const sheet = await openSheet(page);
  await expect(sheet).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('secret-check-light.png') });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.screenshot({ path: testInfo.outputPath('secret-check-dark.png') });
});

import { afterAll, beforeAll, expect, it } from 'vitest';
import { build } from 'esbuild';
import { chromium, expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';

const entry = `import './apps/web/src/styles.css';
import './apps/web/src/workspace-tools.css';
import { createRoot } from 'react-dom/client';
import { PullRequestsBody } from './apps/web/src/PullRequestsPanel';
const params = new URLSearchParams(location.search);
const journalKey = params.get('key') || 't:1';
createRoot(document.getElementById('root')!).render(
  <PullRequestsBody base="/api" query={new URLSearchParams({ threadId: 'thread-1' })} active projectId="p1" threadId="thread-1" journalKey={journalKey} timeFormat="24h" />);
`;

let browser: Browser, server: Server, port: number;
beforeAll(async () => {
  const bundle = await build({ stdin: { contents: entry, resolveDir: resolve('.'), loader: 'tsx' }, bundle: true, write: false, outfile: 'fixture.js', format: 'iife', platform: 'browser', jsx: 'automatic', jsxImportSource: 'react', loader: { '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl' }, define: { 'process.env.NODE_ENV': '"production"' } });
  const javascript = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '';
  server = createServer((request, response) => {
    if (request.url === '/fixture.js') { response.setHeader('content-type', 'text/javascript'); response.end(javascript); }
    else if (request.url === '/fixture.css') { response.setHeader('content-type', 'text/css'); response.end(css); }
    else { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><meta charset="utf-8"><div id="root"></div><link rel="stylesheet" href="/fixture.css"><script src="/fixture.js"></script>'); }
  });
  await new Promise<void>(accept => server.listen(0, '127.0.0.1', accept));
  port = (server.address() as { port: number }).port;
  browser = await chromium.launch({ headless: true, ...(process.env.GEN_TEST_CHROMIUM_EXECUTABLE ? { executablePath: process.env.GEN_TEST_CHROMIUM_EXECUTABLE } : {}) });
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

const headA = 'a'.repeat(40), revision = 'c'.repeat(64);
const detailFixture = {
  repo: 'owner/repo',
  item: { number: 7, title: 'Add the thing', headRefOid: headA, state: 'OPEN', files: [], statusCheckRollup: [{ name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' }] },
  head: headA, revision, canReview: true,
  checkObservation: { headOid: headA, observedAt: '2026-11-29T12:00:00Z', state: 'passed', checks: [{ name: 'build', status: 'passed' }], stale: true, attempt: 2, nextEligibleAt: '2026-11-29T12:03:00Z' },
};
let keyCounter = 0;
async function mount(items: { number: number; title: string; url: string; state: string }[], detail: unknown = null, refreshed?: string[], gitWrite = true): Promise<Page> {
  const page = await browser.newPage();
  await page.route('**/api/**', route => route.fulfill({ contentType: 'application/json', body: '{}' }));
  await page.route('**/api/bootstrap**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ csrfToken: 'test' }) }));
  await page.route('**/api/pull-requests**', route => {
    const url = new URL(route.request().url());
    if (/\/api\/pull-requests\/\d+$/.test(url.pathname)) {
      refreshed?.push(url.search);
      route.fulfill({ contentType: 'application/json', body: JSON.stringify(detail) });
    } else route.fulfill({ contentType: 'application/json', body: JSON.stringify({ repo: 'owner/repo', items }) });
  });
  await page.route('**/api/git**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ gitWrite, head: headA, revision, branch: 'feat/demo', files: [] }) }));
  await page.goto(`http://127.0.0.1:${port}/?key=pr-test-${++keyCounter}`);
  return page;
}

it('shows a centered empty state and opens the draft form on Create draft PR', async () => {
  const page = await mount([]);
  const empty = page.locator('.pr-empty-state');
  await browserExpect(empty).toBeVisible({ timeout: 8000 });
  await browserExpect(empty).toContainText('No pull request for this thread yet.');
  await browserExpect(page.locator('.pr-draft-form')).toHaveCount(0);
  await empty.getByRole('button', { name: 'Create draft PR', exact: true }).click();
  await browserExpect(page.locator('.pr-draft-form')).toBeVisible();
  await browserExpect(page.getByLabel('Title')).toBeVisible();
  await browserExpect(page.getByLabel('Description')).toBeVisible();
  await browserExpect(page.getByLabel('Base branch')).toBeVisible();
  await browserExpect(page.getByRole('button', { name: 'Create draft PR', exact: true })).toBeEnabled();
  await page.close();
});

it('shows a centered link empty state when read-only and there is no pull request', async () => {
  const page = await mount([], null, undefined, false);
  await browserExpect(page.locator('.pr-empty-state')).toContainText('No pull request for this thread yet.');
  await browserExpect(page.locator('.pr-empty-state').getByRole('button', { name: 'Link pull request' })).toBeVisible();
  await page.close();
});

it('shows number, title, state, checks, GitHub link, and Review menu when a pull request exists', async () => {
  const refreshed: string[] = [];
  const page = await mount([{ number: 7, title: 'Add the thing', url: 'https://github.com/owner/repo/pull/7', state: 'OPEN' }], detailFixture, refreshed);
  await browserExpect(page.locator('.pr-toolbar-number')).toContainText('#7');
  await browserExpect(page.locator('.pr-review')).toContainText('Add the thing');
  await browserExpect(page.locator('.pr-state').first()).toContainText('Open');
  await browserExpect(page.getByRole('link', { name: 'Open #7 on GitHub' })).toHaveAttribute('href', 'https://github.com/owner/repo/pull/7');
  await browserExpect(page.getByText(/^Checked .*may be out of date\. Next try /)).toBeVisible();
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await browserExpect(page.getByRole('menuitem', { name: 'Comment' })).toBeVisible();
  await browserExpect(page.getByRole('menuitem', { name: 'Approve' })).toBeVisible();
  await browserExpect(page.getByRole('menuitem', { name: 'Request changes' })).toBeVisible();
  await page.keyboard.press('Escape');
  expect(refreshed.some(query => query.includes('refresh=1'))).toBe(false);
  await page.getByRole('button', { name: 'Refresh pull request' }).click();
  await expect.poll(() => refreshed.some(query => query.includes('refresh=1')), { timeout: 10000 }).toBe(true);
  await page.close();
});

it('opens the secret-check sheet when a create-with-push is refused', async () => {
  const page = await mount([]);
  await page.route('**/api/actions**', route => {
    let operationId: string | undefined;
    try { operationId = (route.request().postDataJSON() as { id?: string }).id; } catch { operationId = undefined; }
    route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({
      state: 'not-applied',
      error: { code: 'SECRET_DETECTED', message: 'Possible secrets found in the commits being pushed.', details: {
        state: 'not-applied', operationId, scanId: 'scan-1',
        result: { version: 1, rulesVersion: 2, scope: 'push', findings: [{ id: 'f1', ruleId: 'generic-api-key', ruleLabel: 'Generic API key', confidence: 'high', path: 'src/config.ts', line: 3, preview: 'sk-…abcd', fingerprint: '0'.repeat(32) }], skipped: [], incomplete: false },
      } },
    }) });
  });
  await page.getByRole('button', { name: 'Create draft PR', exact: true }).click();
  const form = page.locator('.pr-draft-form');
  await browserExpect(form).toBeVisible({ timeout: 8000 });
  await page.getByLabel('Title').fill('My draft');
  await form.locator('input[type="checkbox"]').check();
  await form.getByRole('button', { name: 'Create draft PR', exact: true }).click();
  const sheet = page.getByRole('dialog');
  await browserExpect(sheet).toBeVisible({ timeout: 8000 });
  await browserExpect(sheet.locator('.secret-check-path')).toHaveAttribute('title', 'src/config.ts');
  await page.close();
});

it('wires link validation errors inside the link form and clears them when valid', async () => {
  const page = await mount([]);
  await page.getByRole('button', { name: 'Link existing pull request', exact: true }).click();
  const input = page.locator('.pr-link-form input');
  await input.fill('0');
  await input.blur();
  const error = page.locator('#pr-link-error');
  await browserExpect(error).toHaveText('Enter a pull request number, for example 12.');
  expect(await error.getAttribute('role')).toBe('alert');
  expect(await input.getAttribute('aria-invalid')).toBe('true');
  expect(await input.getAttribute('aria-describedby')).toContain('pr-link-error');
  await input.fill('12');
  await browserExpect(page.locator('#pr-link-error')).toHaveCount(0);
  expect(await input.getAttribute('aria-invalid')).toBeNull();
  expect((await input.getAttribute('aria-describedby')) ?? '').not.toContain('pr-link-error');
  await page.close();
});

it('leaves the errors of a form behind when the user goes back', async () => {
  const page = await mount([]);
  await page.getByRole('button', { name: 'Link existing pull request', exact: true }).click();
  const input = page.locator('.pr-link-form input');
  await input.fill('9'.repeat(40));
  await browserExpect(input).toHaveValue('9'.repeat(10));
  await input.fill('0'); await input.blur();
  await browserExpect(page.locator('#pr-link-error')).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Create draft PR', exact: true }).click();
  await browserExpect(page.locator('.pr-draft-form')).toBeVisible();
  await browserExpect(page.locator('.error-text')).toHaveCount(0);
  await page.close();
});

it('needs words for a comment and shows a failed review inside its dialog', async () => {
  const page = await mount([{ number: 7, title: 'Add the thing', url: 'https://github.com/owner/repo/pull/7', state: 'OPEN' }], detailFixture);
  await page.route('**/api/actions**', route => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'GITHUB_FAILED', message: 'GitHub refused this review.', details: { state: 'not-applied', operationId: (route.request().postDataJSON() as { id: string }).id } } }) }));
  await browserExpect(page.locator('.pr-check-list')).toBeVisible();
  const open = async (name: string) => { await page.getByRole('button', { name: 'Review', exact: true }).click(); await page.getByRole('menuitem', { name }).click(); };
  const dialog = page.getByRole('dialog');
  await open('Approve');
  await browserExpect(dialog.getByRole('button', { name: 'Approve', exact: true })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await open('Request changes');
  const send = dialog.getByRole('button', { name: 'Request changes', exact: true });
  await browserExpect(send).toBeDisabled();
  await dialog.getByLabel('Review comment').fill('Please add a test');
  await send.click();
  await browserExpect(dialog.getByRole('alert')).toHaveText('GitHub refused this review.');
  await browserExpect(dialog.getByLabel('Review comment')).toHaveValue('Please add a test');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await open('Request changes');
  await browserExpect(dialog.getByRole('alert')).toHaveCount(0);
  await page.close();
});

it('asks only for this thread\'s pull requests, never the whole repository', async () => {
  const page = await mount([]);
  await browserExpect(page.locator('.pr-empty-state')).toBeVisible({ timeout: 8000 });
  const listed = page.waitForRequest(request => new URL(request.url()).pathname === '/api/pull-requests');
  await page.getByRole('button', { name: 'Refresh pull request' }).click();
  expect(new URL((await listed).url()).searchParams.get('linked')).toBe('1');
  await page.close();
});

it('keeps controls at least 28px high', async () => {
  const page = await mount([]);
  await browserExpect(page.locator('.pr-empty-state')).toBeVisible({ timeout: 8000 });
  for (const name of ['Refresh pull request', 'Create draft PR']) {
    const box = await page.getByRole('button', { name, exact: true }).boundingBox();
    expect(box!.height, name).toBeGreaterThanOrEqual(28);
  }
  await page.close();
});

const longTitle = 'unbrokenpullrequesttitle'.repeat(6).slice(0, 140);
const prRows = [
  { number: 7, title: longTitle, url: 'https://github.com/owner/repo/pull/7', state: 'OPEN' },
  { number: 8, title: 'Follow-up with a readable title', url: 'https://github.com/owner/repo/pull/8', state: 'MERGED' },
];
const richDetailFixture = { ...detailFixture, item: { ...detailFixture.item, title: longTitle, statusCheckRollup: [
  { name: `Browser accessibility ${'matrix-'.repeat(8)}shard`, status: 'COMPLETED', conclusion: 'FAILURE' },
  { name: 'Linux unit tests', status: 'IN_PROGRESS' },
] } };

it('keeps long rows inside narrow panels and exposes a PR switcher', async () => {
  const page = await mount(prRows, richDetailFixture);
  await browserExpect(page.locator('.pr-summary-title')).toContainText('Follow-up', { timeout: 8000 });
  await page.getByRole('combobox', { name: 'Pull request' }).click();
  await page.getByRole('option', { name: new RegExp('^#7 ') }).click();
  await browserExpect(page.locator('.pr-review')).toContainText(longTitle);
  await browserExpect(page.locator('.pr-check-list li')).toHaveCount(2);
  for (const width of [280, 390, 720]) {
    await page.setViewportSize({ width, height: 844 });
    const overflow = await page.evaluate(() => {
      const panel = document.querySelector('.live-pull-requests')!;
      return panel.scrollWidth > panel.clientWidth + 1;
    });
    expect(overflow, String(width)).toBe(false);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.close();
});

it('keeps focus and values after a failed creation, without stealing focus the user moved', async () => {
  const page = await mount([]);
  let release = () => {};
  let gate = Promise.resolve();
  await page.route('**/api/actions**', async route => {
    const operationId = (route.request().postDataJSON() as { id: string }).id;
    await gate;
    await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'ACTION_NOT_APPLIED', message: 'The action was not applied.', details: { state: 'not-applied', operationId } } }) });
  });
  await page.getByRole('button', { name: 'Create draft PR', exact: true }).click();
  const submit = page.locator('.pr-draft-form').getByRole('button', { name: 'Create draft PR', exact: true });
  const failure = page.locator('.error-text').filter({ hasText: 'The action was not applied.' });
  await page.getByLabel('Title').fill('My draft');
  await submit.click();
  await browserExpect(failure).toBeVisible({ timeout: 8000 });
  await browserExpect(submit).toBeFocused();
  await browserExpect(page.getByLabel('Title')).toHaveValue('My draft');
  gate = new Promise(accept => { release = accept; });
  await submit.click();
  await browserExpect(submit).toHaveAttribute('aria-busy', 'true');
  const desc = page.getByLabel('Description');
  await desc.focus();
  release();
  await browserExpect(submit).not.toHaveAttribute('aria-busy', 'true', { timeout: 8000 });
  await browserExpect(desc).toBeFocused();
  await page.close();
});

it('does not create an unconfirmed PR twice', async () => {
  const ids: string[] = [];
  const page = await mount([]);
  await page.route('**/api/actions**', route => {
    const body = route.request().postDataJSON() as { id: string; type: string };
    if (body.type === 'link-pr') return route.fulfill({ contentType: 'application/json', body: '{}' });
    if (body.type === 'create-pr') ids.push(body.id);
    if (ids.length === 1) {
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'network timeout' } }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      commandId: body.id,
      result: { url: 'https://github.com/owner/repo/pull/99', head: headA, revision, repo: 'owner/repo' },
    }) });
  });
  await page.getByRole('button', { name: 'Create draft PR', exact: true }).click();
  await page.getByLabel('Title').fill('Idempotent PR');
  const submit = page.locator('.pr-draft-form').getByRole('button', { name: 'Create draft PR', exact: true });
  await submit.click();
  const retry = page.getByRole('button', { name: 'Retry original PR action', exact: true });
  await browserExpect(retry).toBeVisible({ timeout: 8000 });
  await browserExpect(submit).toBeDisabled();
  await retry.click();
  await expect.poll(() => ids.length, { timeout: 8000 }).toBe(2);
  expect(ids[1]).toBe(ids[0]);
  await browserExpect(retry).toHaveCount(0);
  await page.close();
});

import { afterAll, beforeAll, expect, it } from 'vitest';
import { build } from 'esbuild';
import { chromium, expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';

// Issue #1949: the Pull request and Linked pull requests surfaces must state
// their own purpose and show distinct empty-state copy.
const entry = `import { createRoot } from 'react-dom/client';
import { PullRequestsBody } from './apps/web/src/WorkspaceSurfaceBody';
const linked = new URLSearchParams(location.search).get('linked') === '1';
createRoot(document.getElementById('root')!).render(
  <PullRequestsBody base="/api" query={new URLSearchParams()} active journalKey="t:1" linked={linked} timeFormat="24h" />);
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
  head: headA, revision, canReview: false,
  checkObservation: { headOid: headA, observedAt: '2026-11-29T12:00:00Z', state: 'passed', checks: [{ name: 'build', status: 'passed' }], stale: true, attempt: 2, nextEligibleAt: '2026-11-29T12:03:00Z' },
};
async function mount(linked: boolean, items: { number: number; title: string; url: string; state: string }[], detail: unknown = null, refreshed?: string[]): Promise<Page> {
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
  await page.route('**/api/git**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ gitWrite: true, head: headA, revision, branch: 'main', files: [] }) }));
  await page.goto(`http://127.0.0.1:${port}/?linked=${linked ? 1 : 0}`);
  return page;
}

it('states each surface\'s own purpose above the toolbar notices', async () => {
  const unlinked = await mount(false, []);
  await browserExpect(unlinked.locator('.panel-note').first()).toHaveText('All open pull requests in this project’s repository.');
  await unlinked.close();
  const linked = await mount(true, []);
  await browserExpect(linked.locator('.panel-note').first()).toHaveText('Pull requests linked to this conversation for review.');
  await linked.close();
});

it('shows distinct empty-state copy instead of an empty list', async () => {
  const unlinked = await mount(false, []);
  await expect.poll(async () => unlinked.locator('.live-change-list').count(), { timeout: 10000 }).toBe(0);
  await browserExpect(unlinked.getByText('No open pull requests.')).toBeVisible();
  await unlinked.close();
  const linked = await mount(true, []);
  await expect.poll(async () => linked.locator('.live-change-list').count(), { timeout: 10000 }).toBe(0);
  await browserExpect(linked.getByText('No pull requests are linked to this conversation yet. Link one below.')).toBeVisible();
  await linked.close();
});

it('still renders the list when pull requests exist', async () => {
  const page = await mount(false, [{ number: 7, title: 'Add the thing', url: 'https://github.com/owner/repo/pull/7', state: 'OPEN' }]);
  await browserExpect(page.locator('.live-change-list li').first()).toContainText('#7 Add the thing');
  await page.close();
});

it('shows the exact source-bound check observation and keeps manual refresh explicit', async () => {
  const refreshed: string[] = [];
  const page = await mount(false, [{ number: 7, title: 'Add the thing', url: 'https://github.com/owner/repo/pull/7', state: 'OPEN' }], detailFixture, refreshed);
  await page.getByText('#7 Add the thing').click();
  await browserExpect(page.getByText(/Stale source observation/)).toBeVisible();
  await browserExpect(page.getByText(/tested aaaaaaaaaa/)).toBeVisible();
  await browserExpect(page.getByText(/retry 2/)).toBeVisible();
  await browserExpect(page.getByText(/next provider retry/)).toBeVisible();
  expect(refreshed.some(query => query.includes('refresh=1'))).toBe(false);
  await page.getByRole('button', { name: 'Refresh' }).first().click();
  await expect.poll(() => refreshed.some(query => query.includes('refresh=1')), { timeout: 10000 }).toBe(true);
  await page.waitForTimeout(200);
  expect(refreshed).toHaveLength(2);
  expect(refreshed.filter(query => query.includes('refresh=1'))).toHaveLength(1);
  await page.close();
});

it('moves focus to the Title input after keyboard and pointer activation of New draft PR', async () => {
  const page = await mount(false, []);
  const trigger = page.getByRole('button', { name: 'New draft PR', exact: true });
  await trigger.focus();
  await page.keyboard.press('Enter');
  await browserExpect(page.locator('.pr-draft-form input').first()).toBeFocused({ timeout: 8000 });
  expect(await page.evaluate(() => (document.activeElement as HTMLElement)?.closest('.pr-draft-form') !== null)).toBe(true);
  // cancel returns focus to the trigger
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await browserExpect(trigger).toBeFocused({ timeout: 8000 });
  // pointer activation lands on Title too
  await trigger.click();
  await browserExpect(page.locator('.pr-draft-form input').first()).toBeFocused({ timeout: 8000 });
  await page.close();
});

it('returns focus to New draft PR when preparation fails', async () => {
  const page = await mount(false, []);
  const trigger = page.getByRole('button', { name: 'New draft PR', exact: true });
  await browserExpect(trigger).toBeEnabled({ timeout: 8000 });
  await page.unroute('**/api/git**');
  await page.route('**/api/git**', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'boom' }) }));
  await trigger.focus();
  await page.keyboard.press('Enter');
  await browserExpect(trigger).toBeFocused({ timeout: 8000 });
  await browserExpect(page.locator('.pr-draft-form')).toHaveCount(0);
  await page.close();
});

it('wires link validation errors to the input and clears them when valid', async () => {
  const page = await mount(false, []);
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

it('keeps compact controls at least 28px high', async () => {
  const page = await mount(false, [{ number: 7, title: 'Add the thing', url: 'https://x', state: 'OPEN' }], detailFixture);
  for (const name of ['Refresh', 'New draft PR', 'Link']) {
    const box = await page.getByRole('button', { name, exact: true }).boundingBox();
    expect(box, name).not.toBeNull();
    expect(box!.height, name).toBeGreaterThanOrEqual(28);
  }
  await page.close();
});

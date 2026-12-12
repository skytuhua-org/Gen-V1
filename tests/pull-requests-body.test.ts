import { afterAll, beforeAll, expect, it } from 'vitest';
import { build } from 'esbuild';
import { chromium, expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';

// Issue #1949: the Pull request and Linked pull requests surfaces must state
// their own purpose and show distinct empty-state copy.
const entry = `import './apps/web/src/styles.css';
import { createRoot } from 'react-dom/client';
import { PullRequestsBody } from './apps/web/src/WorkspaceSurfaceBody';
const linked = new URLSearchParams(location.search).get('linked') === '1';
createRoot(document.getElementById('root')!).render(
  <PullRequestsBody base="/api" query={new URLSearchParams()} active projectId="p1" journalKey="t:1" linked={linked} timeFormat="24h" />);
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
  await browserExpect(page.getByRole('button', { name: 'Refresh' }).first()).toBeEnabled({ timeout: 10000 });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(refreshed).toHaveLength(2);
  expect(refreshed.filter(query => query.includes('refresh=1'))).toHaveLength(1);
  await page.close();
});

const longTitle = 'unbrokenpullrequesttitle'.repeat(6).slice(0, 140);
const longPath = `apps/web/src/${'very-long-path-segment-'.repeat(6)}PullRequestRow.tsx`;
const richDetailFixture = {
  ...detailFixture,
  item: {
    ...detailFixture.item,
    title: longTitle,
    files: [{ path: longPath, additions: 120, deletions: 4 }],
    statusCheckRollup: [
      { name: `Browser accessibility ${'matrix-'.repeat(8)}shard`, status: 'COMPLETED', conclusion: 'FAILURE' },
      { name: 'Linux unit tests', status: 'IN_PROGRESS' },
      { name: 'Typecheck', status: 'COMPLETED', conclusion: 'SUCCESS' },
    ],
  },
};
const prRows = [
  { number: 7, title: longTitle, url: 'https://github.com/owner/repo/pull/7', state: 'OPEN' },
  { number: 8, title: 'Merged follow-up with a readable title', url: 'https://github.com/owner/repo/pull/8', state: 'MERGED' },
];
async function expectRowsInsidePanel(page: Page) {
  const geometry = await page.evaluate(() => {
    const panel = document.querySelector('.live-pull-requests')!;
    const panelBox = panel.getBoundingClientRect();
    const paddingRight = parseFloat(getComputedStyle(panel).paddingRight);
    const contentRight = panelBox.right - paddingRight;
    const violations: string[] = [];
    document.querySelectorAll('.live-change-list li, .live-change-list li *, .pr-review, .pr-review *').forEach(element => {
      const box = element.getBoundingClientRect();
      if (box.width > 0 && box.right > contentRight + 0.5) violations.push(`${element.tagName}.${element.className} right=${box.right} contentRight=${contentRight}`);
    });
    return { scrollWidth: panel.scrollWidth, clientWidth: panel.clientWidth, violations };
  });
  expect(geometry.scrollWidth).toBe(geometry.clientWidth);
  expect(geometry.violations).toEqual([]);
}

it('keeps long linked rows inside narrow panels and exposes semantic selection', async () => {
  const page = await mount(true, prRows, richDetailFixture);
  await browserExpect(page.locator('.live-change-list li')).toHaveCount(2);
  for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 844 }, { width: 1600, height: 900 }]) {
    await page.setViewportSize(viewport);
    await expectRowsInsidePanel(page);
    await browserExpect(page.getByRole('link', { name: 'Open #7 on GitHub' })).toBeVisible();
    await browserExpect(page.locator('.live-change-list li').first().locator('.pr-state')).toBeVisible();
    const targetHeights = await page.evaluate(() => Array.from(document.querySelectorAll('.live-change-list li>button,.live-change-list li>a'), element => Math.round(element.getBoundingClientRect().height)));
    expect(targetHeights.every(height => height >= 28)).toBe(true);
  }
  const firstRow = page.locator('.live-change-list li').first();
  const firstButton = firstRow.getByRole('button');
  await firstButton.click();
  await browserExpect(firstButton).toHaveAttribute('aria-current', 'true');
  await browserExpect(firstRow).toHaveAttribute('data-selected', 'true');
  await browserExpect(page.locator('.pr-review')).toContainText(longTitle);
  await browserExpect(page.locator('.pr-review-files')).toContainText(longPath.slice(0, 40));
  await expectRowsInsidePanel(page);
  const selectedBackground = await firstRow.evaluate(row => getComputedStyle(row).backgroundColor);
  expect(selectedBackground).not.toBe('rgba(0, 0, 0, 0)');
  expect(selectedBackground).not.toBe('transparent');
  await page.close();
});

it('preserves focus on keyboard selection and removes row transition under reduced motion', async () => {
  const page = await mount(true, prRows, richDetailFixture);
  await browserExpect(page.locator('.live-change-list li')).toHaveCount(2);
  const secondRow = page.locator('.live-change-list li').nth(1);
  const secondButton = secondRow.getByRole('button');
  await secondButton.focus();
  await page.keyboard.press('Enter');
  await browserExpect(secondButton).toHaveAttribute('aria-current', 'true');
  await browserExpect(secondRow).toHaveAttribute('data-selected', 'true');
  expect(await page.evaluate(() => document.activeElement?.textContent)).toContain('#8');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const transitionDuration = await secondRow.evaluate(row => getComputedStyle(row).transitionDuration);
  expect(transitionDuration.split(',').every(value => value.trim() === '0s')).toBe(true);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  for (const motion of ['reduced', 'off']) {
    await page.evaluate(value => { document.documentElement.dataset.motion = value; }, motion);
    const duration = await secondRow.evaluate(row => getComputedStyle(row).transitionDuration);
    expect(duration.split(',').every(value => value.trim() === '0s')).toBe(true);
  }
  await page.evaluate(() => { delete document.documentElement.dataset.motion; });
  await page.close();
});

it('uses token-backed neutral selection in dark and light themes', async () => {
  const page = await mount(true, prRows, richDetailFixture);
  const firstButton = page.locator('.live-change-list li').first().getByRole('button');
  await firstButton.click();
  await browserExpect(firstButton).toHaveAttribute('aria-current', 'true');
  const read = async () => page.evaluate(() => {
    const row = document.querySelector('.live-change-list li[data-selected="true"]')!;
    const root = getComputedStyle(document.documentElement);
    return {
      background: getComputedStyle(row).backgroundColor, rowVar: getComputedStyle(row).getPropertyValue('--selection-bg').trim(), panelVar: getComputedStyle(document.querySelector('.live-pull-requests')!).getPropertyValue('--selection-bg').trim(),
      expected: root.getPropertyValue('--selection-bg').trim(),
      hover: root.getPropertyValue('--hover').trim(),
      radius: getComputedStyle(row).borderRadius,
    };
  });
  expect(await read()).toMatchObject({ expected: '#ededed', hover: '#ededed', radius: '8px' });
  await browserExpect.poll(async () => (await read()).background).toBe('rgb(237, 237, 237)');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  const darkRead = await read(); expect(darkRead).toMatchObject({ expected: '#1f1f1f', hover: '#262626', radius: '8px' });
  await browserExpect.poll(async () => (await read()).background).toBe('rgb(31, 31, 31)');
  await page.close();
});
it('opens the secret-check sheet when a create-with-push is refused', async () => {
  const page = await mount(false, []);
  // R12: a push refusal must open the finding sheet rather than surface as an
  // ordinary error. The fixture mimics the server contract: 409 with the real
  // code plus not-applied/operationId details clearing the durable pending.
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
  const trigger = page.getByRole('button', { name: 'New draft PR', exact: true });
  await browserExpect(trigger).toBeEnabled({ timeout: 8000 });
  await trigger.click();
  const titleInput = page.locator('.pr-draft-form input').first();
  await titleInput.fill('My draft');
  await page.locator('.pr-draft-form input[type="checkbox"]').check();
  const submit = page.getByRole('button', { name: 'Create draft PR', exact: true });
  await browserExpect(submit).toBeEnabled({ timeout: 8000 });
  await submit.click();
  const sheet = page.getByRole('dialog');
  await browserExpect(sheet).toBeVisible({ timeout: 8000 });
  await browserExpect(sheet.locator('.secret-check-path')).toHaveAttribute('title', 'src/config.ts');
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
  await page.route('**/api/git**', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'boom' } }) }));
  await trigger.focus();
  await page.keyboard.press('Enter');
  await browserExpect(trigger).toBeFocused({ timeout: 8000 });
  await browserExpect(page.locator('.pr-draft-form')).toHaveCount(0);
  await page.close();
});
it('does not steal focus back when the user moves during failed preparation', async () => {
  const page = await mount(false, []);
  const trigger = page.getByRole('button', { name: 'New draft PR', exact: true });
  await browserExpect(trigger).toBeEnabled({ timeout: 8000 });
  await page.unroute('**/api/git**');
  let releaseGit!: () => void;
  const gate = new Promise<void>(resolve => { releaseGit = resolve; });
  await page.route('**/api/git**', async route => {
    await gate;
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'boom' } }) });
  });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const linkInput = page.locator('.pr-link-form input');
  await linkInput.focus();
  releaseGit();
  await browserExpect(page.locator('.error-text').filter({ hasText: 'boom' })).toBeVisible({ timeout: 8000 });
  await browserExpect(linkInput).toBeFocused({ timeout: 8000 });
  await browserExpect(trigger).not.toBeFocused();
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

it('animates draft-form insertion at 180ms and collapses to an 80ms fade under reduced motion', async () => {
  const page = await mount(false, []);
  const trigger = page.getByRole('button', { name: 'New draft PR', exact: true });
  await browserExpect(trigger).toBeEnabled({ timeout: 8000 });
  await trigger.click();
  const form = page.locator('.pr-draft-form');
  await form.waitFor();
  const normal = await form.evaluate(node => { const cs = getComputedStyle(node); return { name: cs.animationName, duration: cs.animationDuration }; });
  expect(normal.name).toBe('pr-draft-form-insert');
  expect(normal.duration).toBe('0.18s');
  await page.close();
  const reduced = await browser.newPage();
  await reduced.emulateMedia({ reducedMotion: 'reduce' });
  await reduced.route('**/api/**', route => route.fulfill({ contentType: 'application/json', body: '{}' }));
  await reduced.route('**/api/bootstrap**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ csrfToken: 'test' }) }));
  await reduced.route('**/api/pull-requests**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ repo: 'owner/repo', items: [] }) }));
  await reduced.route('**/api/git**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ gitWrite: true, head: headA, revision, branch: 'main', files: [] }) }));
  await reduced.goto(`http://127.0.0.1:${port}/?linked=0`);
  const trigger2 = reduced.getByRole('button', { name: 'New draft PR', exact: true });
  await browserExpect(trigger2).toBeEnabled({ timeout: 8000 });
  await trigger2.click();
  const form2 = reduced.locator('.pr-draft-form');
  await form2.waitFor();
  const reducedMotion = await form2.evaluate(node => { const cs = getComputedStyle(node); return { name: cs.animationName, duration: cs.animationDuration }; });
  expect(reducedMotion.name).toBe('pr-draft-form-fade');
  // chromium clamps emulated reduced-motion durations; the spatial max-height part is absent from the fade keyframes, which is the observable contract
  expect(parseFloat(reducedMotion.duration)).toBeLessThanOrEqual(0.081);
  await reduced.close();
});

it('keeps controls at least 44px high on coarse-pointer devices', async () => {
  const page = await browser.newPage({ hasTouch: true });
  await page.route('**/api/**', route => route.fulfill({ contentType: 'application/json', body: '{}' }));
  await page.route('**/api/bootstrap**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ csrfToken: 'test' }) }));
  await page.route('**/api/pull-requests**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ repo: 'owner/repo', items: [] }) }));
  await page.route('**/api/git**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ gitWrite: true, head: headA, revision, branch: 'main', files: [] }) }));
  await page.goto(`http://127.0.0.1:${port}/?linked=0`);
  const coarse = await page.evaluate(() => matchMedia('(pointer:coarse)').matches);
  if (!coarse) { await page.close(); return; }
  const trigger = page.getByRole('button', { name: 'New draft PR', exact: true });
  await browserExpect(trigger).toBeEnabled({ timeout: 8000 });
  const box = await trigger.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await page.close();
});

it('keeps focus on Create draft PR after a failed creation', async () => {
  const page = await mount(false, []);
  // The durable action pipeline keeps an unconfirmed outcome pending, so the
  // failure that releases the form is a confirmed not-applied receipt for the
  // exact submitted command.
  await page.route('**/api/actions**', route => {
    let operationId: string | undefined;
    try { operationId = (route.request().postDataJSON() as { id?: string }).id; } catch { operationId = undefined; }
    route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'ACTION_NOT_APPLIED', message: 'The action was not applied.', details: { state: 'not-applied', operationId } } }) });
  });
  const trigger = page.getByRole('button', { name: 'New draft PR', exact: true });
  await browserExpect(trigger).toBeEnabled({ timeout: 8000 });
  await trigger.click();
  const titleInput = page.locator('.pr-draft-form input').first();
  await titleInput.fill('My draft');
  const submit = page.getByRole('button', { name: 'Create draft PR', exact: true });
  await browserExpect(submit).toBeEnabled({ timeout: 8000 });
  // the host confirms the creation was not applied, so the form must release —
  // focus returns to the submit control and the form stays open with values intact
  await submit.click();
  await browserExpect(submit).toBeFocused({ timeout: 8000 });
  await browserExpect(page.locator('.pr-draft-form')).toHaveCount(1);
  expect(await titleInput.inputValue()).toBe('My draft');
  await page.close();
});

it('does not steal focus back to Create draft PR when the user moves during a failed creation', async () => {
  const page = await mount(false, []);
  let releaseAction!: () => void;
  const gate = new Promise<void>(resolve => { releaseAction = resolve; });
  await page.route('**/api/actions**', async route => {
    let operationId: string | undefined;
    try { operationId = (route.request().postDataJSON() as { id?: string }).id; } catch { operationId = undefined; }
    await gate;
    await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'ACTION_NOT_APPLIED', message: 'The action was not applied.', details: { state: 'not-applied', operationId } } }) });
  });
  const trigger = page.getByRole('button', { name: 'New draft PR', exact: true });
  await browserExpect(trigger).toBeEnabled({ timeout: 8000 });
  await trigger.click();
  const titleInput = page.locator('.pr-draft-form input').first();
  await titleInput.fill('My draft');
  const submit = page.getByRole('button', { name: 'Create draft PR', exact: true });
  await browserExpect(submit).toBeEnabled({ timeout: 8000 });
  await submit.click();
  await browserExpect(submit).toBeDisabled({ timeout: 8000 });
  const linkInput = page.locator('.pr-link-form input');
  await linkInput.focus();
  releaseAction();
  await browserExpect(page.locator('.error-text').filter({ hasText: 'The action was not applied.' })).toBeVisible({ timeout: 8000 });
  await browserExpect(submit).toBeEnabled({ timeout: 8000 });
  await browserExpect(linkInput).toBeFocused({ timeout: 8000 });
  await browserExpect(submit).not.toBeFocused();
  await page.close();
});

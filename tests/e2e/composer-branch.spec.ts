import { test, expect, type Page, type Route } from '@playwright/test';
import { resolve } from 'node:path';

const now = Date.now();
const entry = (name: string, head: string, extra: Record<string, unknown> = {}) => ({
  name, head: (head + '0'.repeat(40)).slice(0, 40), subject: 'Fixture commit', committedAt: new Date(now - 86400_000).toISOString(), upstream: null, current: false, occupiedBy: null, ...extra,
});
const revision = 'a'.repeat(64);
const list = (overrides: Record<string, unknown> = {}) => ({
  current: 'main', head: 'b'.repeat(40), revision, detached: false,
  dirty: { tracked: 0, untracked: 0 }, canSwitch: true, reason: null,
  local: [entry('main', 'b', { current: true }), entry('feature/x', 'c'), entry('occupied', 'd', { occupiedBy: 'other' })],
  remote: [entry('origin/upstream-only', 'e')],
  truncated: false, ...overrides,
});
async function serveContext(page: Page, served: ReturnType<typeof list>) {
  await page.route('**/api/projects/*/context*', route => {
    const threadId = new URL(route.request().url()).searchParams.get('threadId');
    return route.fulfill({ json: {
      project: { id: 'fixture-project', name: 'Fixture project', authority: { kind: 'local' }, createdAt: new Date(now).toISOString() },
      threadId, machineName: 'Fixture', editor: { available: false, label: 'None' },
      branch: threadId === 'other-thread' ? 'next-owner' : served.current, head: served.head,
      changes: { added: 0, removed: 0, files: served.dirty.tracked + served.dirty.untracked },
      capabilities: { git: true, gitWrite: served.canSwitch, terminal: false, pullRequests: false }, lineage: [], scripts: [],
    } });
  });
}
async function mount(page: Page, branches: ReturnType<typeof list> = list(), actions?: (route: Route, body: { type?: string; payload?: Record<string, unknown> }, served: ReturnType<typeof list>) => void) {
  const path = encodeURI('/@fs/' + resolve('tests/e2e/composer-branch-fixture.tsx').replaceAll('\\', '/'));
  const served = JSON.parse(JSON.stringify(branches)) as ReturnType<typeof list>;
  await serveContext(page, served);
  const switchTo = (name: string, source: string) => {
    const short = source === 'remote' ? name.slice(name.indexOf('/') + 1) : name;
    if (!served.local.some(e => e.name === short)) served.local.push(entry(short, 'f'));
    served.current = short;
    for (const e of served.local) e.current = e.name === short;
    served.dirty = { tracked: 0, untracked: 0 };
  };
  await page.route('**/api/bootstrap*', route => route.fulfill({ json: { csrfToken: 'fixture-token' } }));
  await page.route('**/api/projects/*/branches*', route => route.fulfill({ json: served }));
  await page.route('**/api/projects/*/actions', route => {
    const body = JSON.parse(route.request().postData() ?? '{}');
    if (actions) return actions(route, body, served);
    const name = body.payload?.branch ?? body.payload?.name;
    if (body.type === 'switch-branch' || body.type === 'create-branch') switchTo(String(name), String(body.payload?.source ?? 'local'));
    route.fulfill({ json: { commandId: body.id ?? 'c', result: {} } });
  });
  await page.route('**/composer-branch-fixture?*', route => route.fulfill({ contentType: 'text/html', body: `<html data-theme="dark"><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${path}');</script></body></html>` }));
  await page.goto('/composer-branch-fixture?mount=1');
}
const chip = (page: Page) => page.getByRole('combobox', { name: /^Branch:/ });


test('chip stays clickable after a failed branch load and retries', async ({ page }) => {
  const path = encodeURI('/@fs/' + resolve('tests/e2e/composer-branch-fixture.tsx').replaceAll('\\', '/'));
  let failed = true;
  await serveContext(page, list());
  await page.route('**/api/bootstrap*', route => route.fulfill({ json: { csrfToken: 'fixture-token' } }));
  await page.route('**/api/projects/*/branches*', route => {
    if (failed) return route.fulfill({ status: 500, json: { code: 'HTTP_ERROR', message: 'boom' } });
    route.fulfill({ json: list() });
  });
  await page.route('**/composer-branch-fixture?*', route => route.fulfill({ contentType: 'text/html', body: `<html data-theme="dark"><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${path}');</script></body></html>` }));
  await page.goto('/composer-branch-fixture?mount=1');
  const trigger = chip(page);
  await expect(trigger).toBeVisible();
  await trigger.click();
  const box = page.getByRole('dialog', { name: 'Branches' });
  await expect(box.getByRole('button', { name: 'Check branch' })).toBeVisible();
  failed = false;
  await box.getByRole('button', { name: 'Check branch' }).click();
  await expect(box.getByRole('listbox').getByRole('option')).toHaveCount(4);
});

test('closed chip uses context for a detached head and dirty files', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/branches')) requests.push(request.url());
  });
  await mount(page, list({ current: '', detached: true, head: 'c'.repeat(40), dirty: { tracked: 0, untracked: 1 } }));
  const trigger = chip(page);
  await expect(trigger).toHaveAccessibleName('Branch: detached at ccccccc');
  await expect(trigger).toContainText('uncommitted changes');
  expect(requests).toHaveLength(0);
});

test('loads branches only on open and drops the previous thread selection', async ({ page }) => {
  const gets: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/branches')) gets.push(request.url());
  });
  await mount(page);
  const trigger = chip(page);
  await expect(trigger).toHaveAccessibleName('Branch: main');
  expect(gets).toHaveLength(0);
  await trigger.click();
  const search = page.getByRole('searchbox', { name: 'Search branches' });
  await search.fill('feature/x');
  await expect(page.getByRole('option')).toHaveCount(1);
  expect(gets).toHaveLength(1);

  await page.evaluate(() => (window as unknown as { composerBranchFixture: { setThreadId: (id: string) => void } }).composerBranchFixture.setThreadId('other-thread'));
  await expect(trigger).toHaveAccessibleName('Branch: next-owner');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(gets).toHaveLength(1);
  await trigger.click();
  await expect(search).toHaveValue('');
  await expect(page.getByRole('option')).toHaveCount(4);
  expect(gets).toHaveLength(2);
  expect(new URL(gets[1]).searchParams.get('threadId')).toBe('other-thread');
});

test('keyboard distinguishes local and remote branches with the same display name', async ({ page }) => {
  const name = 'origin/topic';
  const branches = list();
  branches.local.push(entry(name, 'a'));
  branches.remote.push(entry(name, 'c'));
  let sent: Record<string, unknown> | undefined;
  await mount(page, branches, (route, body) => {
    sent = body.payload;
    return route.fulfill({ json: { commandId: 'c', result: {} } });
  });
  await chip(page).click();
  const search = page.getByRole('searchbox', { name: 'Search branches' });
  await search.fill(name);
  await expect(page.getByRole('option')).toHaveCount(2);
  await expect(search).toHaveAttribute('aria-activedescendant', /-local-origin\/topic$/);
  await search.press('ArrowDown');
  await expect(search).toHaveAttribute('aria-activedescendant', /-remote-origin\/topic$/);
  await search.press('Enter');
  await expect.poll(() => sent).toMatchObject({ branch: name, source: 'remote' });
});

test('chip lists current-first local and remote branches and switches cleanly', async ({ page }) => {
  await mount(page);
  const trigger = chip(page);
  await expect(trigger).toContainText('main');
  await trigger.click();
  const options = page.getByRole('listbox', { name: 'Branches' }).getByRole('option');
  await expect(options).toHaveCount(4);
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('option', { name: /occupied/ })).toContainText('In use by another thread');
  await page.getByRole('option', { name: /feature\/x/ }).click();
  await expect(trigger).toContainText('feature/x');
});

test('search filters rows and Escape restores focus', async ({ page }) => {
  await mount(page);
  const trigger = chip(page);
  await trigger.click();
  const search = page.getByRole('searchbox', { name: 'Search branches' });
  await search.fill('upstream');
  await expect(page.getByRole('option')).toHaveCount(1);
  await search.fill('zzz');
  await expect(page.getByRole('listbox', { name: 'Branches' }).getByRole('status')).toContainText('No branches match "zzz".');
  await search.press('Escape');
  await expect(trigger).toBeFocused();
});

test('dirty working copy requires Bring changes before switching', async ({ page }) => {
  let sent: Record<string, unknown> | undefined;
  await mount(page, list({ dirty: { tracked: 1, untracked: 0 } }), (route, body, served) => {
    sent = body.payload;
    const name = String(body.payload?.branch ?? body.payload?.name ?? '');
    if (body.type === 'switch-branch' || body.type === 'create-branch') {
      const short = body.payload?.source === 'remote' ? name.slice(name.indexOf('/') + 1) : name;
      served.current = short;
      if (!served.local.some(e => e.name === short)) served.local.push(entry(short, 'f'));
      for (const e of served.local) e.current = e.name === short;
      served.dirty = { tracked: 0, untracked: 0 };
    }
    route.fulfill({ json: { commandId: 'c', result: {} } });
  });
  const trigger = chip(page);
  await trigger.click();
  await page.getByRole('option', { name: /feature\/x/ }).click();
  await expect(page.getByRole('alertdialog', { name: 'Uncommitted changes' })).toBeVisible();
  await page.getByRole('button', { name: 'Bring changes' }).click();
  await expect(trigger).toContainText('feature/x');
  expect(sent).toMatchObject({ branch: 'feature/x', source: 'local', bringChanges: true, expectedHead: 'b'.repeat(40), revision });
});

test('remote pick tracks the remote branch', async ({ page }) => {
  let sent: Record<string, unknown> | undefined;
  await mount(page, list(), (route, body, served) => {
    sent = body.payload;
    const name = String(body.payload?.branch ?? body.payload?.name ?? '');
    if (body.type === 'switch-branch' || body.type === 'create-branch') {
      const short = body.payload?.source === 'remote' ? name.slice(name.indexOf('/') + 1) : name;
      served.current = short;
      if (!served.local.some(e => e.name === short)) served.local.push(entry(short, 'f'));
      for (const e of served.local) e.current = e.name === short;
      served.dirty = { tracked: 0, untracked: 0 };
    }
    route.fulfill({ json: { commandId: 'c', result: {} } });
  });
  await chip(page).click();
  await page.getByRole('option', { name: /origin\/upstream-only/ }).click();
  expect(sent).toMatchObject({ branch: 'origin/upstream-only', source: 'remote' });
});

test('conflict refusal surfaces the error with an Open Changes action', async ({ page }) => {
  await mount(page, list(), (route) => route.fulfill({ status: 409, json: { state: 'not-applied', error: { code: 'BRANCH_CONFLICT', message: 'feature/x conflicts with local changes.', details: { operationId: 'o', state: 'not-applied' } } } }));
  await chip(page).click();
  await page.getByRole('option', { name: /feature\/x/ }).click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('conflicts with local changes');
  await alert.getByRole('button', { name: 'Open Changes' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { composerBranchFixture: { calls: string[] } }).composerBranchFixture.calls)).toContain('changes');
});

test('create-branch row expands, validates names, and posts create-branch', async ({ page }) => {
  let sent: Record<string, unknown> | undefined;
  await mount(page, list(), (route, body, served) => {
    sent = body.payload;
    const name = String(body.payload?.branch ?? body.payload?.name ?? '');
    if (body.type === 'switch-branch' || body.type === 'create-branch') {
      const short = body.payload?.source === 'remote' ? name.slice(name.indexOf('/') + 1) : name;
      served.current = short;
      if (!served.local.some(e => e.name === short)) served.local.push(entry(short, 'f'));
      for (const e of served.local) e.current = e.name === short;
      served.dirty = { tracked: 0, untracked: 0 };
    }
    route.fulfill({ json: { commandId: 'c', result: {} } });
  });
  const trigger = chip(page);
  await trigger.click();
  await page.getByRole('button', { name: 'Create branch from here' }).click();
  const input = page.getByRole('textbox', { name: 'New branch name' });
  const create = page.getByRole('button', { name: 'Create', exact: true });
  await expect(create).toBeDisabled();
  await input.fill('bad name');
  await expect(create).toBeDisabled();
  await input.fill('feature/new');
  await create.click();
  await expect(trigger).toContainText('feature/new');
  expect(sent).toMatchObject({ name: 'feature/new', revision });
});

test('IME composition in create-branch input does not submit on Enter or close on Escape', async ({ page }) => {
  let actionCount = 0;
  await mount(page, list(), (route, body, served) => {
    actionCount++;
    const name = String(body.payload?.branch ?? body.payload?.name ?? '');
    if (body.type === 'create-branch') {
      served.current = name;
      served.local.push(entry(name, 'f', { current: true }));
      for (const e of served.local) e.current = e.name === name;
    }
    route.fulfill({ json: { commandId: 'c', result: {} } });
  });
  await chip(page).click();
  await page.getByRole('button', { name: 'Create branch from here' }).click();
  const input = page.getByRole('textbox', { name: 'New branch name' });
  await input.fill('feature/ime');
  await input.evaluate(el => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }));
  });
  await expect(input).toBeVisible();
  expect(actionCount).toBe(0);
  await input.press('Enter');
  await expect(chip(page)).toContainText('feature/ime');
  expect(actionCount).toBe(1);
});

test('read-only copies allow browsing and searching branches while disabling mutations', async ({ page }) => {
  let actionCount = 0;
  await mount(page, list({ canSwitch: false, reason: 'read-only' }), (route) => {
    actionCount++;
    route.fulfill({ json: { commandId: 'c', result: {} } });
  });
  const trigger = chip(page);
  await expect(trigger).toHaveAttribute('aria-disabled', 'false');
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Branches' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('note')).toContainText('This working copy is read-only.');
  await expect(dialog.getByRole('option')).toHaveCount(4);
  await expect(dialog.getByRole('button', { name: 'Create branch from here' })).toBeDisabled();
  await dialog.getByRole('searchbox', { name: 'Search branches' }).fill('feature');
  await expect(dialog.getByRole('option')).toHaveCount(1);
  const featureOption = dialog.getByRole('option', { name: /feature\/x/ });
  await expect(featureOption).toHaveAttribute('aria-disabled', 'true');
  await featureOption.click({ force: true });
  await dialog.getByRole('searchbox', { name: 'Search branches' }).press('Enter');
  expect(actionCount).toBe(0);
});

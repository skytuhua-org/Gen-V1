import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import type { ShellSettingsReadModel, ThreadNavigationRow } from '../../packages/contracts/shell-read-models';
import type { HostCommand } from '../../packages/contracts';
import { DEFAULT_PREFERENCES, getPreferences } from '../../packages/contracts/preferences.ts';

const thread = (id: string): ThreadNavigationRow => ({ id, title: 'Archived ' + id, status: 'ready', projectName: 'Synthetic project', runId: null, createdAt: '2026-11-06T00:00:00.000Z', updatedAt: '2026-11-06T00:00:00.000Z' });
async function setup(page: Page, { archiveTotal = 125, archiveListed = archiveTotal, desktop = false }: { archiveTotal?: number; archiveListed?: number; desktop?: boolean } = {}) {
  const grants = Array.from({ length: 125 }, (_, i) => ({ id: 'r' + i, threadId: 'authorized-thread', threadTitle: 'Sign the agreement', kind: 'file' as const, label: 'Exact grant ' + i, path: 'C:/authorized/' + i, writable: false }));
  for (const index of [2, 3]) Object.assign(grants[index]!, { path: grants[1]!.path, label: grants[1]!.label });
  Object.assign(grants[3]!, { threadId: 'other-thread', threadTitle: 'Review the agreement' });
  const archives = Array.from({ length: archiveListed }, (_, i) => thread('a' + i));
  const model: ShellSettingsReadModel = {
    sequence: 7,
    settings: { theme: 'dark', modelId: 'model-one', selectedAccounts: { openai: 'account-one' }, preferences: DEFAULT_PREFERENCES },
    accounts: [
      { id: 'account-one', providerId: 'openai', label: 'First account', enabled: true, createdAt: '2026-11-06T00:00:00.000Z', updatedAt: '2026-11-06T00:00:00.000Z' },
      { id: 'account-two', providerId: 'openai', label: 'Second account', enabled: true, createdAt: '2026-11-06T00:00:00.000Z', updatedAt: '2026-11-06T00:00:00.000Z' },
    ],
    skills: [{ name: 'saved-skill', description: 'Synthetic saved skill', category: 'general', revision: 2, state: 'active', enabled: true, protected: false, origin: 'user', managed: true, author: 'user', createdAt: '2026-11-06T00:00:00.000Z', updatedAt: '2026-11-06T00:00:00.000Z', lastUsedAt: null, useCount: 4, patchCount: 1 }],
    skillProposals: [],
    learning: { supported: true, status: 'idle', lastReview: null },
    projects: [{ id: 'project', name: 'Synthetic project' }],
    resources: grants.slice(0, 100),
    resourcePage: { total: 125, nextCursor: 'resource-100' },
    counts: { threads: 205, archivedThreads: archiveTotal, artifacts: 37, resources: 125, uncertainOperations: 4 },
  };
  const commands: HostCommand[] = [];
  const reads: string[] = [];
  page.on('request', request => reads.push(new URL(request.url()).pathname + new URL(request.url()).search));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/api/bootstrap') return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (path === '/api/shell/settings') return route.fulfill({ json: model });
    if (path === '/api/shell/resources') return route.fulfill({ json: { sequence: 7, total: 125, items: grants.slice(100), nextCursor: null } });
    if (path === '/api/shell/archive') return route.fulfill({ json: { sequence: 7, total: archives.length, items: url.searchParams.has('cursor') ? archives.slice(100) : archives.slice(0, 100), nextCursor: !url.searchParams.has('cursor') && archives.length > 100 ? 'archive-100' : null } });
    if (path === '/api/models') return route.fulfill({ json: { models: [{ id: model.settings.selectedAccounts?.openai === 'account-two' ? 'model-two' : 'model-one', name: model.settings.selectedAccounts?.openai === 'account-two' ? 'Second model' : 'First model', provider: 'openai' }] } });
    if (path === '/api/commands') {
      const command = route.request().postDataJSON() as HostCommand;
      commands.push(command);
      if (command.type === 'account.select') model.settings.selectedAccounts = { openai: command.payload.accountId as string };
      if (command.type === 'settings.update') model.settings = { ...model.settings, ...command.payload, preferences: getPreferences({ preferences: { ...model.settings.preferences, ...(command.payload.preferences as Record<string, unknown> | undefined) } }) };
      if (command.type === 'thread.restore') { archives.splice(archives.findIndex(row => row.id === command.threadId), 1); model.counts.archivedThreads--; }
      return route.fulfill({ json: { commandId: command.id, seq: ++model.sequence, result: {} } });
    }
    if (path === '/api/environment') return route.fulfill({ json: { revision: 0, entries: [], secretStorageAvailable: false } });
    if (path === '/api/integrations') return route.fulfill({ json: { integrations: [] } });
    if (path === '/api/account-auth') return route.fulfill({ json: { state: 'signed-out', message: 'Synthetic readiness', identity: { availability: 'unavailable' } } });
    if (path === '/api/hooks') return route.fulfill({ json: { revision: 0, enabled: false, hooks: [], coverage: { covered: [], notCovered: [] } } });
    if (path === '/api/personal-instructions') return route.fulfill({ json: { text: '', digest: null, status: 'EMPTY' } });
    if (path === '/api/agent-file-policy') return route.fulfill({ json: { revision: 0, rules: [], explicit: false } });
    if (path === '/api/network-proxy') return route.fulfill({ json: { revision: 0, url: null, bypass: [], hasCredentials: false, mandatoryBypass: [], secretStorageAvailable: false } });
    if (path === '/api/workspace') return route.fulfill({ json: { projects: [], state: { version: 1, revision: 0, activeCanvasId: 'workspace', canvases: [{ id: 'workspace', name: 'Workspace', preset: 'workspace', version: 1, panels: [], filter: 'active', projectIds: [], viewport: { x: 0, y: 0, zoom: 1 } }], profiles: [], disabledKinds: [], integrations: {} } } });
    return route.fulfill({ status: 500, json: { error: { message: 'Unexpected fixture read: ' + path } } });
  });
  const fixture = '/@fs/' + resolve('tests/e2e/compact-settings-fixture.tsx').replaceAll('\\', '/');
  await page.route(url => url.pathname === '/compact-settings-fixture', route => route.fulfill({ contentType: 'text/html', body: `<html data-theme="dark"><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${encodeURI(fixture)}');</script></body></html>` }));
  const params = new URLSearchParams();
  if (archiveTotal > 0 && archiveListed === 0) params.set('unlisted', String(archiveTotal));
  if (desktop) params.set('desktop', 'true');
  const open = () => page.goto('/compact-settings-fixture?' + params);
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  const nav = dialog.getByRole('tablist', { name: 'Settings sections' });
  return { model, commands, reads, open, dialog, nav };
}

test('desktop Settings rail shows the five sections with one tab stop and keyboard navigation', async ({ page }) => {
  const host = await setup(page);
  await host.open();
  await expect(host.nav.getByRole('tab')).toHaveText(['General', 'Appearance', 'Accounts', 'Agent', 'About']);
  const general = host.nav.getByRole('tab', { name: 'General', exact: true });
  const appearance = host.nav.getByRole('tab', { name: 'Appearance', exact: true });
  await general.focus();
  await expect(host.nav.locator('[tabindex="0"]')).toHaveCount(1);
  await general.press('ArrowDown');
  await expect(appearance).toBeFocused();
  await expect(appearance).toHaveAttribute('aria-selected', 'true');
  await expect(host.dialog.getByRole('tabpanel', { name: 'Appearance', exact: true })).toBeVisible();
});

test('five compact sections render complete grants/archive and save appearance immediately', async ({ page }) => {
  const host = await setup(page, { desktop: true });
  await host.open();
  for (const label of ['General', 'Appearance', 'Accounts', 'Agent', 'About']) {
    await host.nav.getByRole('tab', { name: label, exact: true }).click();
    await expect(host.dialog.getByRole('heading', { level: 1, name: label, exact: true })).toBeVisible();
  }
  await host.nav.getByRole('tab', { name: 'Appearance', exact: true }).click();
  await host.dialog.getByRole('combobox', { name: 'Density', exact: true }).click();
  await page.getByRole('option', { name: 'Touch', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-density', 'touch');
  await host.dialog.getByRole('combobox', { name: 'Theme', exact: true }).click();
  await page.getByRole('option', { name: 'Light', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await host.nav.getByRole('tab', { name: 'Agent', exact: true }).click();
  await expect(host.dialog.getByText('Exact grant 124', { exact: true })).toBeVisible();
  await host.nav.getByRole('tab', { name: 'About', exact: true }).click();
  await expect(host.dialog.getByText('125 archived', { exact: true })).toBeVisible();
  await host.dialog.locator('.settings-row').filter({ has: page.getByRole('heading', { name: 'Archived a124', exact: true }) }).getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(host.dialog.getByText('124 archived', { exact: true })).toBeVisible();
  expect(host.reads.filter(path => /snapshot|\/api\/events|draft-references|\/api\/skills\//.test(path))).toEqual([]);
});

test('failed loading is explicit and retry loads real settings', async ({ page }) => {
  const host = await setup(page);
  let fail = true;
  await page.route('**/api/shell/settings', route => fail ? route.fulfill({ status: 503, json: { error: { message: 'Synthetic metadata failure' } } }) : route.fallback());
  await host.open();
  await expect(host.dialog.getByRole('alert')).toContainText('Synthetic metadata failure');
  fail = false;
  await host.dialog.getByRole('button', { name: 'Reload settings', exact: true }).click();
  await expect(host.nav).toBeVisible();
});

test('grant rows identify one thread by title and count distinct owners of shared resources', async ({ page }) => {
  const host = await setup(page);
  await host.open();
  await host.nav.getByRole('tab', { name: 'Agent', exact: true }).click();
  const row = (label: string) => host.dialog.locator('.grant-row').filter({ has: page.getByRole('button', { name: label + ' options', exact: true }) });
  await expect(row('Exact grant 0').locator('.grant-path')).toHaveAttribute('title', / · Sign the agreement$/);
  await expect(row('Exact grant 1').locator('.grant-path')).toHaveAttribute('title', / · 2 threads$/);
});

import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import type { EnvironmentMetadata } from '../../packages/core/environment-settings';

async function setup(page: Page, { secretStorageAvailable = true, projectCatalogAvailable = true } = {}) {
  const unexpected: string[] = [];
  const errors: string[] = [];
  const writes: { method: string; path: string; body: Record<string, unknown>; csrf: string | undefined }[] = [];
  const metadata: EnvironmentMetadata = {
    revision: 7,
    appliesTo: 'new-project-terminals',
    secretStorageAvailable,
    entries: [{ scope: 'device', name: 'SYNTHETIC_STORED_KEY', secret: true, configured: true, updatedAt: '2026-11-07T00:00:00.000Z' }],
  };
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== 'http://127.0.0.1:5794') { unexpected.push(request.url()); return route.abort(); }
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (request.method() !== 'GET') writes.push({ method: request.method(), path: url.pathname, body: request.postDataJSON(), csrf: request.headers()['x-harness-csrf'] });
    if (url.pathname === '/api/bootstrap') return route.fulfill({ json: { csrfToken: 'synthetic-settings-csrf' } });
    if (url.pathname === '/api/workspace' && !projectCatalogAvailable) return route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Synthetic project catalog unavailable' } } });
    if (url.pathname === '/api/workspace') {
      return route.fulfill({
        json: {
          projects: [
            { id: 'synthetic-alpha', name: 'Synthetic project Alpha', authority: { kind: 'local' }, rootPath: 'C:/synthetic/alpha', createdAt: '2026-11-07T00:00:00.000Z' },
            { id: 'synthetic-rootless', name: 'Synthetic rootless project', authority: { kind: 'local' }, createdAt: '2026-11-07T00:00:00.000Z' },
          ],
          state: { version: 1, revision: 0, activeCanvasId: 'workspace', canvases: [{ id: 'workspace', name: 'Workspace', preset: 'workspace', version: 1, panels: [], filter: 'active', projectIds: [], viewport: { x: 0, y: 0, zoom: 1 } }], profiles: [], disabledKinds: [], integrations: {} },
        },
      });
    }
    if (url.pathname === '/api/environment' && request.method() === 'GET') return route.fulfill({ json: metadata });
    if (url.pathname === '/api/environment' && request.method() === 'PUT') return route.fulfill({ json: { ...metadata, revision: 8 } });
    unexpected.push(`${request.method()} ${url.pathname}`);
    return route.fulfill({ status: 500, json: { error: { message: 'Unexpected synthetic fixture request' } } });
  });
  const fixture = '/@fs/' + resolve('tests/e2e/settings-leaf-selects-fixture.tsx').replaceAll('\\', '/');
  await page.route('**/settings-leaf-selects-fixture', route => route.fulfill({ contentType: 'text/html', body: `<html data-theme="dark"><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${encodeURI(fixture)}');</script></body></html>` }));
  await page.goto('/settings-leaf-selects-fixture');
  const scope = page.getByRole('combobox', { name: 'Applies to', exact: true });
  await expect(scope).toBeVisible();
  return { scope, writes, unexpected, errors, metadata };
}

test('scope keyboard listbox selection clears only the entered synthetic value', async ({ page }) => {
  const host = await setup(page);
  const name = page.getByLabel('Variable name', { exact: true });
  const value = page.getByLabel('Secret value', { exact: true });
  await name.fill('synthetic_next_key');
  await value.fill('synthetic-entered-value');
  await host.scope.focus();
  await host.scope.press('ArrowDown');
  const list = page.getByRole('listbox', { name: 'Applies to', exact: true });
  await expect(list).toBeVisible();
  await expect(list.getByRole('option')).toHaveText(['This device', 'Synthetic project Alpha']);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(host.scope).toContainText('Synthetic project Alpha');
  await expect(value).toHaveValue('');
  await expect(name).toHaveValue('SYNTHETIC_NEXT_KEY');
  expect(host.unexpected).toEqual([]);
  expect(host.errors).toEqual([]);
});

test('device environment editing works when the project catalog fails', async ({ page }) => {
  const host = await setup(page, { projectCatalogAvailable: false });
  await expect(page.getByText('Project scopes could not load.', { exact: true })).toBeVisible();
  await page.getByLabel('Variable name', { exact: true }).fill('DEVICE_VALUE');
  await page.getByLabel('Secret value', { exact: true }).fill('synthetic-device-value');
  await page.getByRole('button', { name: 'Save variable', exact: true }).click();
  await expect.poll(() => host.writes).toEqual([{ method: 'PUT', path: '/api/environment', csrf: 'synthetic-settings-csrf', body: { scope: 'device', name: 'DEVICE_VALUE', value: 'synthetic-device-value', secret: true, baseRevision: 7 } }]);
});

test('malformed environment metadata fails closed before rendering entries', async ({ page }) => {
  await setup(page);
  await page.route('**/api/environment', route => route.request().method() === 'GET'
    ? route.fulfill({ json: { revision: 8, secretStorageAvailable: true, appliesTo: 'new-project-terminals', entries: [{ scope: 'project:foreign', name: 'lower_case', secret: true, configured: true, updatedAt: 'not-a-date' }] } })
    : route.fallback());
  await page.reload();
  await expect(page.getByText('The environment settings response is invalid.', { exact: true })).toBeVisible();
  await expect(page.getByText('lower_case', { exact: true })).toHaveCount(0);
});

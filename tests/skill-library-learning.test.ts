import { describe, it } from 'vitest';
import { expect } from '@playwright/test';
import { bundledBrowserFixture } from './fixtures/bundled-browser.ts';

const fixture = `
window.__bootError = '';
if (!crypto.randomUUID) crypto.randomUUID = () => 'synthetic-' + Math.random();
import('./apps/web/src/SkillLibrary').then(async ({SkillLibrary}) => {
  const React = await import('react');
  const {createRoot} = await import('react-dom/client');
  window.__commands = [];
  window.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/api/bootstrap')) return new Response(JSON.stringify({csrfToken: 'fixture'}), {headers: {'Content-Type': 'application/json'}});
    if (url.includes('/api/commands')) {
      window.__commands.push(JSON.parse(init.body));
      return new Response(JSON.stringify({commandId: '1', seq: 1, result: {}}), {headers: {'Content-Type': 'application/json'}});
    }
    return new Response('{}', {status: 404});
  };
  const snapshot = {
    skills: [{name: 'release-check', description: 'Checks release steps before shipping.', category: 'general', revision: 2, state: 'active', enabled: true, protected: false, origin: 'user', managed: true, author: 'user', createdAt: '2026-11-06T00:00:00.000Z', updatedAt: '2026-11-06T00:00:00.000Z', lastUsedAt: null, useCount: 1, patchCount: 0}, {name: 'old-steps', description: 'Old steps.', category: 'general', revision: 4, state: 'archived', enabled: true, protected: false, origin: 'user', managed: true, author: 'user', createdAt: '2026-11-06T00:00:00.000Z', updatedAt: '2026-11-06T00:00:00.000Z', lastUsedAt: null, useCount: 1, patchCount: 0}],
    skillProposals: [{id: 'prop-1', createdAt: '2026-11-06T00:00:00.000Z', status: 'pending', actor: {kind: 'agent'}, targets: ['release-check']}],
  };
  const root = createRoot(document.getElementById('root'));
  root.render(React.createElement(SkillLibrary, {snapshot, refresh: async () => {}, busy: false}));
  window.__booted = true;
}).catch(error => { window.__bootError = String(error && error.stack || error); });
`;

describe('SkillLibrary plain list', () => {
  const browserFixture = bundledBrowserFixture(fixture, { closeTimeout: 45_000 });
  const open = browserFixture.open;

  it('shows name, description, switch, Delete confirmation, and Approve/Decline for pending proposals', async () => {
    const page = await open();
    await expect.poll(() => page.evaluate(() => (window as any).__booted || (window as any).__bootError), { timeout: 10000 }).toBeTruthy();
    await expect(page.getByText('release-check', { exact: true })).toBeVisible();
    await expect(page.getByText('Checks release steps before shipping.')).toBeVisible();
    await expect(page.getByRole('switch', { name: 'release-check', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Decline', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Inspect/ })).toHaveCount(0);
    await expect(page.getByText(/curator|interval|revision/i)).toHaveCount(0);
    await page.getByRole('button', { name: 'Delete release-check', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Delete release-check?' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  it('turns a skill off and restores a deleted one at their current revisions', async () => {
    const page = await open();
    await page.getByRole('switch', { name: 'release-check', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__commands[0]?.payload)).toEqual({ name: 'release-check', baseRevision: 2, enabled: false });
    await page.getByRole('button', { name: 'Restore old-steps', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__commands[1]?.payload)).toEqual({ operations: [{ action: 'restore', name: 'old-steps', baseRevision: 4 }] });
  });

  it('sends the delete only after confirmation, and decides a pending suggestion', async () => {
    const page = await open();
    await page.getByRole('button', { name: 'Delete release-check', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__commands.map((command: any) => [command.type, command.payload]))).toEqual([['skill.manage', { operations: [{ action: 'delete', name: 'release-check', baseRevision: 2 }] }]]);
    await page.getByRole('button', { name: 'Decline', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__commands[1]?.payload)).toEqual({ proposalId: 'prop-1', approve: false });
  });
});

import { describe, it } from 'vitest';
import { expect } from '@playwright/test';
import { bundledBrowserFixture } from './fixtures/bundled-browser.ts';

const fixture = `
window.__bootError = '';
import('./apps/web/src/SkillLibrary').then(async ({SkillLibrary, LearningSwitch}) => {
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
    skills: [{name: 'release-check', description: 'Checks release steps before shipping.', category: 'general', revision: 2, state: 'active', enabled: true, protected: false, origin: 'user', managed: true, author: 'user', createdAt: '2026-11-06T00:00:00.000Z', updatedAt: '2026-11-06T00:00:00.000Z', lastUsedAt: null, useCount: 1, patchCount: 0}],
    skillProposals: [{id: 'prop-1', createdAt: '2026-11-06T00:00:00.000Z', status: 'pending', actor: {kind: 'agent'}, targets: ['release-check']}],
    learning: {supported: window.__unsupported !== true, status: 'idle', lastReview: null},
  };
  const root = createRoot(document.getElementById('root'));
  window.__render = (supported = true) => root.render(
    React.createElement('div', null,
      React.createElement(SkillLibrary, {snapshot, refresh: async () => {}, busy: false}),
      React.createElement(LearningSwitch, {enabled: true, supported, busy: false, onChange: () => {}}),
    ),
  );
  window.__render(true);
  window.__booted = true;
}).catch(error => { window.__bootError = String(error && error.stack || error); });
`;

describe('SkillLibrary plain list and learning switch', () => {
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

  it('disables the Advanced learning switch when unsupported', async () => {
    const page = await open();
    await expect.poll(() => page.evaluate(() => (window as any).__booted), { timeout: 10000 }).toBeTruthy();
    const toggle = page.getByRole('switch', { name: 'Learn from finished tasks', exact: true });
    await expect(toggle).toBeEnabled();
    await page.evaluate(() => { (window as any).__render(false); });
    await expect(toggle).toBeDisabled();
    await expect(page.getByText('Unavailable.', { exact: true })).toBeVisible();
  });
});

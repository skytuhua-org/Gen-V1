import { describe, it } from 'vitest';
import { expect as pw } from '@playwright/test';
import { useBundledBrowserServer } from './fixtures/bundled-browser-server.ts';

const fixture = `
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Artifact } from './apps/web/src/Artifact';
import { taskFixture } from './tests/e2e/task-interface-fixture';

const snapshot = taskFixture({ root: 'body', elements: {
  body: { type: 'Stack', props: { gap: 'sm' }, children: ['copy', 'action'] },
  copy: { type: 'Text', props: { text: 'Focused source disclosure fixture' } },
  action: { type: 'Button', props: { label: 'Artifact body action', actionId: 'inspect' } },
} });
snapshot.artifacts[0].title = 'Focused source';

function Fixture() {
  const [current] = useState(() => structuredClone(snapshot));
  return <main><Artifact artifact={current.artifacts[0]} snapshot={current} theme="light" refresh={async () => {}} /></main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
`;

const resetJournal = `indexedDB.deleteDatabase('generative-harness-journal');`;
describe('artifact source disclosure behavior', () => {
  const browserFixture = useBundledBrowserServer(fixture, {
    scriptPath: null, htmlContentType: 'text/html; charset=utf-8', loader: { '.woff': 'empty', '.woff2': 'empty' },
    html: script => `<div id="root"></div><script>${script}</script>`,
    timeout: 120_000,
    edgeOnWindows: true,
  });

  it('exposes trigger state, closes from every control, and restores focus', async () => {
    const page = await browserFixture.browser.newPage();
    await page.addInitScript(resetJournal);
    await page.route('**/api/**', route => route.fulfill({ status: 404 }));
    await page.goto(browserFixture.origin);
    await pw(page.locator('.artifact')).not.toHaveAttribute('data-artifact-pending');

    const trigger = page.locator('.artifact-secondary-tools button').first();
    await pw(trigger).toHaveAttribute('aria-expanded', 'false');
    await pw(trigger).toHaveAttribute('aria-controls', 'artifact-source-task-surface');
    await trigger.click();
    await pw(trigger).toHaveAccessibleName('Hide artifact source');
    await pw(trigger).toHaveAttribute('aria-expanded', 'true');
    const region = page.getByRole('region', { name: 'Immutable source for Focused source, revision 1', exact: true });
    await pw(region).toBeVisible();

    const pre = page.getByLabel('Artifact source text', { exact: true });
    await pre.focus();
    await page.keyboard.press('Escape');
    await pw(trigger).toBeFocused();
    await pw(region).toBeHidden();
    await pw(trigger).toHaveAccessibleName('View artifact source');

    await trigger.click();
    await page.getByRole('button', { name: 'Close source', exact: true }).click();
    await pw(trigger).toBeFocused();
    await pw(region).toBeHidden();

    await trigger.click();
    await page.getByRole('button', { name: 'Hide artifact source', exact: true }).click();
    await pw(trigger).toBeFocused();
    await pw(region).toBeHidden();
    await pw(trigger).toHaveAttribute('aria-expanded', 'false');
    await page.close();
  }, 30_000);
});

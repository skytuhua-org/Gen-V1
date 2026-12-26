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

  it('opens source from the artifact menu, closes from every control, and restores focus', async () => {
    const page = await browserFixture.newPage();
    await page.addInitScript(resetJournal);
    await page.route('**/api/**', route => route.fulfill({ status: 404 }));
    await page.goto(browserFixture.origin);
    await pw(page.locator('.artifact')).not.toHaveAttribute('data-artifact-pending');

    const menuTrigger = page.getByRole('button', { name: 'Artifact actions', exact: true });
    await pw(menuTrigger).toBeVisible();
    await menuTrigger.click();
    await page.getByRole('menuitem', { name: 'View source', exact: true }).click();
    const region = page.getByRole('region', { name: 'Immutable source for Focused source, revision 1', exact: true });
    await pw(region).toBeVisible();

    const pre = page.getByLabel('Artifact source text', { exact: true });
    await pre.focus();
    await page.keyboard.press('Escape');
    await pw(menuTrigger).toBeFocused();
    await pw(region).toBeHidden();

    await menuTrigger.click();
    await page.getByRole('menuitem', { name: 'View source', exact: true }).click();
    await page.getByRole('button', { name: 'Close source', exact: true }).click();
    await pw(menuTrigger).toBeFocused();
    await pw(region).toBeHidden();

    await menuTrigger.click();
    await page.getByRole('menuitem', { name: 'View source', exact: true }).click();
    await pw(region).toBeVisible();
    await menuTrigger.click();
    await page.getByRole('menuitem', { name: 'Hide source', exact: true }).click();
    await pw(menuTrigger).toBeFocused();
    await pw(region).toBeHidden();
  }, 30_000);
});

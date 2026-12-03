import { afterAll, beforeAll, describe, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { chromium, expect as pw, type Browser } from '@playwright/test';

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
let browser: Browser, server: Server, base: string;

describe('artifact source disclosure behavior', () => {
  beforeAll(async () => {
    const script = (await build({ stdin: { contents: fixture, resolveDir: process.cwd(), loader: 'tsx' }, loader: { '.css': 'empty', '.woff': 'empty', '.woff2': 'empty' }, bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })).outputFiles[0]!.text;
    server = createServer((_request, response) => { response.setHeader('content-type', 'text/html; charset=utf-8'); response.end(`<div id="root"></div><script>${script}</script>`); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    browser = await chromium.launch({ headless: true, ...(process.platform === 'win32' ? { channel: 'msedge' } : {}) });
  }, 120_000);
  afterAll(async () => { await browser?.close(); server?.close(); });

  it('exposes trigger state, closes from every control, and restores focus', async () => {
    const page = await browser.newPage();
    await page.addInitScript(resetJournal);
    await page.route('**/api/**', route => route.fulfill({ status: 404 }));
    await page.goto(base);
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

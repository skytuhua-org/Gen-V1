import { it } from 'vitest';
import { expect } from '@playwright/test';
import { bundledBrowserFixture } from './fixtures/bundled-browser.ts';

// M07/T04 acceptance evidence: the visible edit-preview surface and the
// operation-approval confirmation, mounted real in Chromium with route-mocked
// host API responses. Covers the visible-state lanes the server integration
// tests cannot: state notes, Not-applied badges, digest display, and keyboard
// operability of the actionable confirmation.
const fixture = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { CodeIntelligencePanel } from './apps/web/src/CodeIntelligencePanel.tsx';
import { OperationDecision } from './apps/web/src/ConversationPanels.tsx';

const operation = {
  id: 'op-1', threadId: 'thread-a', revision: 1, kind: 'file.replace',
  description: 'Replace exact content in src/a.ts', args: { resourceId: 'res-1', path: 'src/a.ts', content: 'after' },
  resourceIds: ['res-1'], preconditions: { sha256: 'x' }, status: 'prepared', approved: false,
  createdAt: new Date().toISOString(),
};

function Fixture() {
  const query = new URLSearchParams({ threadId: 'thread-a' });
  return <div>
    <CodeIntelligencePanel base="/api/projects/project-1" query={query} active={true} />
    <OperationDecision operation={operation} refresh={async () => {}} />
  </div>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
`;

const open = bundledBrowserFixture(fixture, { timeout: 60000, ...(process.env.GEN_TEST_CHROMIUM_EXECUTABLE ? { launch: { executablePath: process.env.GEN_TEST_CHROMIUM_EXECUTABLE } } : {}) }).open;

const capability = { intelligence: true, rename: false, debugger: false, languageServers: { typescript: true, javascript: true, python: false }, executionBackend: 'available', debuggerBackend: false };
const preview = (state: string) => ({
  version: 1, previewId: 'pv-1', owner: 'owner-a', schemaDigest: 'a'.repeat(64), finalArgumentsDigest: 'b'.repeat(64),
  targetFiles: [{ path: 'src/a.ts', identity: null, beforeDigest: 'c'.repeat(64), proposedDigest: 'd'.repeat(64) }],
  state,
});

async function mockHost(page: any, state: string, commands?: string[]) {
  // about:blank is not a secure context; the harness supplies the randomUUID
  // the platform otherwise gates behind one. Test infrastructure only.
  await page.evaluate(() => { const c: any = crypto; if (typeof c.randomUUID !== 'function') Object.defineProperty(c, 'randomUUID', { value: () => '00000000-0000-4000-8000-' + String(Math.floor(Math.random() * 1e12)).padStart(12, '0'), configurable: true }); });
  await page.route('**/api/bootstrap', (route: any) => route.fulfill({ json: { csrfToken: 't', widgetOrigin: 'http://localhost:1' } }));
  await page.route('**/api/projects/project-1/intelligence/capability*', (route: any) => route.fulfill({ json: capability }));
  await page.route('**/api/projects/project-1/intelligence/problems*', (route: any) => route.fulfill({ json: { problems: [] } }));
  await page.route('**/api/projects/project-1/previews*', (route: any) => route.fulfill({ json: { previews: [preview(state)] } }));
  await page.route('**/api/commands', (route: any) => {
    if (commands) commands.push(JSON.parse(route.request().postData() ?? '{}').type);
    return route.fulfill({ json: { id: 'cmd-1', status: 'accepted', type: 'operation.approve', result: {} } });
  });
}

it('visible preview states render exact notes, badges and digests in a real browser', async () => {
  for (const [state, note] of [
    ['STREAMING_UNAPPLIED', 'Streaming arguments; approval is unavailable until complete arguments are validated.'],
    ['READY_UNAPPLIED', 'Approval requires validated final arguments and current preimages in the conversation.'],
    ['INVALID', 'Preview invalidated; rebuild a fresh preview before approval.'],
    ['CONFLICT', 'Target file changed after preview; prepare a fresh exact edit preview.'],
    ['APPLIED', 'Applied through a confirmed approved write.'],
  ] as const) {
    const page = await open({ html: '<html><head><base href="http://gen.test/"></head><body><div id="root"></div></body></html>', beforeScript: (page: any) => mockHost(page, state) });
    await expect(page.getByText(note)).toBeVisible();
    if (state === 'STREAMING_UNAPPLIED' || state === 'READY_UNAPPLIED') {
      await expect(page.getByText('Not applied')).toBeVisible();
    } else {
      await expect(page.getByText('Not applied')).toHaveCount(0);
    }
    if (state !== 'STREAMING_UNAPPLIED') {
      // Complete parsed targets only: streaming never displays partial target content.
      await expect(page.locator('code', { hasText: 'src/a.ts' })).toBeVisible();
      await expect(page.getByText(/before cccccccccccc/)).toBeVisible();
    } else {
      await expect(page.locator('code', { hasText: 'src/a.ts' })).toHaveCount(0);
    }
    await page.close();
  }
});

it('the actionable confirmation is keyboard-operable and dispatches operation.approve exactly once', async () => {
  const commands: string[] = [];
  const page = await open({ html: '<html><head><base href="http://gen.test/"></head><body><div id="root"></div></body></html>', beforeScript: (page: any) => mockHost(page, 'READY_UNAPPLIED', commands) });
  const approve = page.getByRole('button', { name: /Approve operation/ });
  await expect(approve).toBeVisible();
  await expect(approve).toBeEnabled();
  await approve.focus();
  await expect(approve).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => commands.filter(type => type === 'operation.approve').length).toBe(1);
  const decline = page.getByRole('button', { name: /Decline operation/ });
  await expect(decline).toBeVisible();
  // The approve dispatch flips the decision into its busy state, which disables
  // both buttons until the command settles; a disabled element cannot take
  // focus, so wait out the transition before exercising keyboard custody.
  await expect(decline).toBeEnabled();
  await decline.focus();
  await expect(decline).toBeFocused();
  // Focus custody: the confirmation control is a native button — tabbable,
  // focusable, activatable — never a click-only surrogate.
  expect(await decline.evaluate((el: any) => el.tagName)).toBe('BUTTON');
});

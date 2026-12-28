import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { chromium, expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';

// Acceptance proofs for worker P tool-panel overhaul:
// 1. Commit runs the secret check and is blocked by a finding.
// 2. Discard asks first and says a checkpoint is saved. The host side of the backup is proven in workspace-m08-routes.test.ts.
// 3. An unsaved file edit survives closing (unmounting) and reopening the Files panel.
// 4. Reopening the terminal reuses its session ID.
// 5. An unconfirmed pull request is not created twice (retries the original command ID).
const entry = `
import './apps/web/src/styles.css';
import './apps/web/src/workspace-tools.css';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ChangesBody } from './apps/web/src/DiffPanel';
import { PullRequestsBody } from './apps/web/src/PullRequestsPanel';
import { ProjectFiles } from './apps/web/src/files/ProjectFiles';
import { TerminalBody } from './apps/web/src/TerminalBody';
import { DEFAULT_PREFERENCES } from './packages/contracts/preferences';

let root = null;
const query = new URLSearchParams({ threadId: 't1' });
const mode = new URLSearchParams(location.search).get('mode');
const render = () => {
  const el = document.getElementById('root');
  if (!root) root = createRoot(el);
  if (mode === 'changes') {
    root.render(<ChangesBody base="/api/projects/p1" projectId="p1" query={query} active preferences={DEFAULT_PREFERENCES} onOpenTool={kind => { window.__opened = kind; }} />);
  } else if (mode === 'files') {
    root.render(<ProjectFiles base="/api/projects/p1" query="threadId=t1" active fallback={<p>fallback</p>} preferences={DEFAULT_PREFERENCES} />);
  } else if (mode === 'terminal') {
    root.render(<TerminalBody projectId="p1" threadId="t1" active />);
  } else if (mode === 'pr') {
    root.render(<PullRequestsBody base="/api/projects/p1" projectId="p1" query={query} threadId="t1" journalKey="proof-pr:t1" active timeFormat="24h" />);
  }
};
window.__proof = {
  mount: render,
  unmount: () => { if (root) { root.unmount(); root = null; } },
};
render();
`;

const headA = 'a'.repeat(40), revision = 'b'.repeat(64), sha1 = 'c'.repeat(64);
let browser: Browser, server: Server, port: number;
beforeAll(async () => {
  const bundle = await build({
    stdin: { contents: entry, resolveDir: resolve('.'), loader: 'tsx' },
    bundle: true, write: false, outfile: 'proof.js', format: 'iife', platform: 'browser', jsx: 'automatic', jsxImportSource: 'react',
    loader: { '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '';
  server = createServer((req, res) => {
    if (req.url === '/proof.js') { res.setHeader('content-type', 'text/javascript'); res.end(js); }
    else if (req.url === '/proof.css') { res.setHeader('content-type', 'text/css'); res.end(css); }
    else { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><meta charset="utf-8"><div id="root"></div><link rel="stylesheet" href="/proof.css"><script src="/proof.js"></script>'); }
  });
  await new Promise<void>(accept => server.listen(0, '127.0.0.1', accept));
  port = (server.address() as { port: number }).port;
  browser = await chromium.launch({ headless: true, ...(process.env.GEN_TEST_CHROMIUM_EXECUTABLE ? { executablePath: process.env.GEN_TEST_CHROMIUM_EXECUTABLE } : {}) });
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

async function openPage(): Promise<Page> {
  const page = await browser.newPage();
  await page.route('**/api/**', route => route.fulfill({ contentType: 'application/json', body: '{}' }));
  await page.route('**/api/bootstrap**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ csrfToken: 'proof-csrf' }) }));
  await page.route('**/api/projects/p1/checkpoints/capability?*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ available: true, restore: true, owner: { projectId: 'p1', threadId: 't1', workingCopyId: 'w1', binding: 'd'.repeat(64) } }) }));
  await page.route('**/api/projects/p1/git/stashes?*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ stashRevision: revision, entries: [], total: 0, gitWrite: true }) }));
  return page;
}

describe('tool panel overhaul proofs', () => {
  it('commit runs the secret check and is blocked by a finding', async () => {
    const page = await openPage();
    const actions: { type: string; payload: Record<string, unknown> }[] = [];
    await page.route('**/api/projects/p1/git?*', route => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        head: headA, branch: 'main', revision, gitWrite: true,
        files: [{ path: 'src/secrets.ts', index: 'M', worktree: ' ', staged: true, binary: false, untracked: false, added: 1, removed: 0 }],
        diff: '',
        stagedDiff: 'diff --git a/src/secrets.ts b/src/secrets.ts\n--- a/src/secrets.ts\n+++ b/src/secrets.ts\n@@ -1 +1 @@\n-export const key = "";\n+export const key = "sk-live-secret";\n',
      }),
    }));
    await page.route('**/api/projects/p1/git/sync?*', route => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ branch: 'main', head: headA, revision, remote: null, upstream: null, ahead: 0, behind: 0, state: 'no-remote', lastFetchedAt: null, blockers: ['NO_REMOTE'] }),
    }));
    await page.route('**/api/projects/p1/actions', route => {
      const body = route.request().postDataJSON() as { id: string; type: string; payload: Record<string, unknown> };
      actions.push(body);
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'SECRET_DETECTED',
            message: 'Possible secrets found in this commit.',
            details: {
              scanId: 'scan-commit-1',
              result: {
                version: 1, rulesVersion: 2, scope: 'commit',
                findings: [{ id: 'f1', ruleId: 'generic-api-key', ruleLabel: 'Generic API key', confidence: 'high', path: 'src/secrets.ts', line: 1, preview: 'sk-…cret', fingerprint: '1'.repeat(32) }],
                skipped: [], incomplete: false,
              },
            },
          },
        }),
      });
    });
    await page.goto(`http://127.0.0.1:${port}/?mode=changes`);
    await browserExpect(page.locator('.diff-file-toggle').filter({ hasText: 'src/secrets.ts' })).toBeVisible({ timeout: 8000 });
    await page.getByLabel('Commit message').fill('Add config');
    await page.getByRole('button', { name: 'Commit', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await browserExpect(dialog).toBeVisible({ timeout: 8000 });
    await browserExpect(dialog.locator('.secret-check-path')).toHaveAttribute('title', 'src/secrets.ts');
    await browserExpect(dialog.getByRole('button', { name: 'Commit anyway' })).toBeDisabled();
    expect(actions).toHaveLength(1);
    expect(actions[0]!.type).toBe('commit');
    expect(await page.getByLabel('Commit message').inputValue()).toBe('Add config');
    // Approving retries with the approval; a second refusal keeps the sheet open instead of closing it.
    await page.route('**/api/projects/p1/secret-scan/approve', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ approvalId: 'approval-1', expiresAt: '2030-01-01T00:00:00Z' }) }));
    await dialog.getByRole('checkbox').check();
    await dialog.getByRole('button', { name: 'Commit anyway' }).click();
    await expect.poll(() => actions.length, { timeout: 8000 }).toBe(2);
    expect(actions[1]!.payload.secretApprovalId).toBe('approval-1');
    await browserExpect(dialog).toBeVisible();
    await page.close();
  });

  it('discard confirms checkpoint backup and invokes the host discard action', async () => {
    const page = await openPage();
    const actions: { type: string; payload: Record<string, unknown> }[] = [];
    await page.route('**/api/projects/p1/git?*', route => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        head: headA, branch: 'main', revision, gitWrite: true,
        files: [{ path: 'src/app.ts', index: ' ', worktree: 'M', staged: false, binary: false, untracked: false, added: 2, removed: 1 }],
        diff: 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-old\n+new\n',
        stagedDiff: '',
      }),
    }));
    await page.route('**/api/projects/p1/git/sync?*', route => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ branch: 'main', head: headA, revision, remote: null, upstream: null, ahead: 0, behind: 0, state: 'no-remote', lastFetchedAt: null, blockers: ['NO_REMOTE'] }),
    }));
    await page.route('**/api/projects/p1/actions', route => {
      const body = route.request().postDataJSON() as { type: string; payload: Record<string, unknown> };
      actions.push(body);
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    });
    await page.goto(`http://127.0.0.1:${port}/?mode=changes`);
    await browserExpect(page.locator('.diff-file-toggle').filter({ hasText: 'src/app.ts' })).toBeVisible({ timeout: 8000 });
    await page.getByRole('button', { name: 'More changes actions' }).click();
    await page.getByRole('menuitem', { name: 'Discard' }).click();
    const dialog = page.getByRole('dialog');
    await browserExpect(dialog).toBeVisible({ timeout: 8000 });
    await browserExpect(dialog).toContainText('A checkpoint of the current file is saved first');
    await dialog.getByRole('button', { name: 'Discard changes' }).click();
    await expect.poll(() => actions.length, { timeout: 8000 }).toBe(1);
    expect(actions[0]).toMatchObject({ type: 'discard', payload: { paths: ['src/app.ts'], revision, expectedHead: headA } });
    await page.close();
  });

  it('commit needs a staged file, and a typed message survives a look at History', async () => {
    const page = await openPage();
    let staged = false;
    const actions: { type: string; payload: Record<string, unknown> }[] = [];
    await page.route('**/api/projects/p1/git?*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      head: headA, branch: 'main', revision, gitWrite: true, diff: '', stagedDiff: '',
      files: [{ path: 'src/app.ts', index: staged ? 'M' : ' ', worktree: staged ? ' ' : 'M', staged, binary: false, untracked: false, added: 2, removed: 1 }],
    }) }));
    await page.route('**/api/projects/p1/actions', route => {
      const body = route.request().postDataJSON() as { type: string; payload: Record<string, unknown> };
      actions.push(body); staged = body.type === 'stage';
      return route.fulfill({ contentType: 'application/json', body: '{}' });
    });
    await page.goto(`http://127.0.0.1:${port}/?mode=changes`);
    await page.getByLabel('Commit message').fill('Tidy up');
    const commit = page.getByRole('button', { name: 'Commit', exact: true });
    await browserExpect(commit).toBeDisabled();
    await page.getByRole('button', { name: 'More changes actions' }).click();
    await page.getByRole('menuitem', { name: 'Stage selected' }).click();
    await browserExpect(commit).toBeEnabled({ timeout: 8000 });
    await page.getByRole('button', { name: 'More changes actions' }).click();
    await page.getByRole('menuitem', { name: 'History' }).click();
    await browserExpect(page.locator('.panel-toolbar-title', { hasText: 'Git history' })).toBeVisible();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await browserExpect(page.getByLabel('Commit message')).toHaveValue('Tidy up');
    await commit.click();
    await browserExpect(page.getByLabel('Commit message')).toHaveValue('', { timeout: 8000 });
    expect(actions.map(action => action.type)).toEqual(['stage', 'commit']);
    expect(actions[1]!.payload).toEqual({ message: 'Tidy up', expectedHead: headA, revision });
    await page.close();
  });

  it('asks to resolve a conflict before a commit, and an old sync error goes away on Refresh', async () => {
    const page = await openPage();
    await page.route('**/api/projects/p1/git?*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      head: headA, branch: 'main', revision, gitWrite: true, stagedDiff: '',
      diff: 'diff --cc src/app.ts\nindex 1,2..0\n--- a/src/app.ts\n+++ b/src/app.ts\n@@@ -1,1 -1,1 +1,2 @@@\n++<<<<<<< HEAD\n',
      files: [{ path: 'src/app.ts', index: 'U', worktree: 'U', staged: true, binary: false, untracked: false, added: 2, removed: 1 }, { path: 'src/b.ts', index: 'M', worktree: ' ', staged: true, binary: false, untracked: false, added: 1, removed: 1 }],
    }) }));
    await page.route('**/api/projects/p1/git/sync?*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      branch: 'main', head: headA, revision, remote: { name: 'origin', repo: 'owner/repo' }, upstream: { ref: 'refs/remotes/origin/main', short: 'origin/main', oid: headA }, lastFetchedAt: null, state: 'ahead', ahead: 2, behind: 0, blockers: ['AHEAD_ONLY'],
    }) }));
    await page.route('**/api/projects/p1/actions', route => route.fulfill({ status: 504, contentType: 'application/json', body: JSON.stringify({ error: { code: 'FETCH_TIMEOUT', message: 'slow' } }) }));
    await page.goto(`http://127.0.0.1:${port}/?mode=changes`);
    const row = page.locator('.diff-file-item').first();
    await browserExpect(row.locator('.live-change-status')).toHaveText('Conflict');
    await browserExpect(row.locator('.changes-staged-badge')).toHaveCount(0);
    await browserExpect(row.locator('pre')).toContainText('<<<<<<< HEAD');
    await browserExpect(row.locator('pre')).not.toContainText('index 1,2');
    await page.getByLabel('Commit message').fill('Merge');
    await browserExpect(page.locator('.changes-commit-status')).toHaveText('Resolve 1 conflict first');
    await browserExpect(page.getByRole('button', { name: 'Commit', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Fetch', exact: true }).click();
    // The failure stays although the panel reads the state again by itself.
    await browserExpect(page.getByText('Fetch timed out.')).toBeVisible();
    await page.waitForTimeout(300);
    await browserExpect(page.getByText('Fetch timed out.')).toBeVisible();
    await page.getByRole('button', { name: 'Refresh changes' }).click();
    await browserExpect(page.getByText('Fetch timed out.')).toHaveCount(0);
    await page.close();
  });

  it('offers Push when ahead, and Pull when behind', async () => {
    const page = await openPage();
    let sync: Record<string, unknown> = { state: 'ahead', ahead: 2, behind: 0, blockers: ['AHEAD_ONLY'] };
    const actions: string[] = [];
    await page.route('**/api/projects/p1/git?*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ head: headA, branch: 'main', revision, gitWrite: true, files: [], diff: '', stagedDiff: '' }) }));
    await page.route('**/api/projects/p1/git/sync?*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      branch: 'main', head: headA, revision, remote: { name: 'origin', repo: 'owner/repo' }, upstream: { ref: 'refs/remotes/origin/main', short: 'origin/main', oid: headA }, lastFetchedAt: null, ...sync,
    }) }));
    await page.route('**/api/projects/p1/actions', route => {
      const body = route.request().postDataJSON() as { id: string; type: string };
      actions.push(body.type);
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ commandId: body.id, eventSeq: 1, result: { operationId: body.id, operation: body.type, state: 'confirmed' } }) });
    });
    await page.goto(`http://127.0.0.1:${port}/?mode=changes`);
    await page.getByRole('button', { name: 'Push', exact: true }).click();
    expect(await page.evaluate(() => (window as unknown as { __opened: string }).__opened)).toBe('pull-request');
    sync = { state: 'behind', ahead: 0, behind: 3, blockers: [] };
    await page.getByRole('button', { name: 'Fetch', exact: true }).click();
    await page.getByRole('button', { name: 'Pull 3', exact: true }).click();
    await expect.poll(() => actions, { timeout: 8000 }).toEqual(['fetch', 'pull']);
    await page.close();
  });

  it('an unsaved file edit survives closing and reopening the Files panel', async () => {
    const page = await openPage();
    await page.route('**/api/projects/p1/files?*', route => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ bindingId: 'bind-1', entries: [{ name: 'note.txt', path: 'note.txt', kind: 'file', bytes: 12 }] }),
    }));
    await page.route('**/api/projects/p1/file?*', route => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ bindingId: 'bind-1', text: 'hello world\n', binary: false, sha256: sha1, edit: { editable: true, bom: false, lineSeparator: 'lf' } }),
    }));
    await page.route('**/api/projects/p1/file/edit-capability?*', route => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ available: true, checkpoints: true }),
    }));
    await page.goto(`http://127.0.0.1:${port}/?mode=files`);
    await page.getByRole('button', { name: /^note\.txt(?:\s|$)/ }).click();
    await page.getByRole('button', { name: 'Edit file' }).click();
    const editor = page.locator('.cm-content');
    await browserExpect(editor).toBeVisible({ timeout: 8000 });
    await editor.click();
    await page.keyboard.press('End');
    await page.keyboard.type('UNSAVED-DRAFT');
    await page.waitForTimeout(800);
    await page.evaluate(() => (window as unknown as { __proof: { unmount: () => void; mount: () => void } }).__proof.unmount());
    await page.evaluate(() => (window as unknown as { __proof: { unmount: () => void; mount: () => void } }).__proof.mount());
    await page.getByRole('button', { name: /^note\.txt(?:\s|$)/ }).click();
    await page.getByRole('button', { name: 'Edit file' }).click();
    await browserExpect(page.locator('.cm-content')).toContainText('UNSAVED-DRAFT', { timeout: 8000 });
    await page.close();
  });

  it('reopening the terminal reuses its session id', async () => {
    const page = await openPage();
    const started: string[] = [];
    await page.route('**/api/terminals', route => {
      const body = route.request().postDataJSON() as { terminalId: string; projectId: string; threadId?: string };
      started.push(body.terminalId);
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ id: body.terminalId, projectId: body.projectId, threadId: body.threadId, start: 0, cursor: 0, output: '', exited: false, exitCode: null, name: null, nameRevision: 0 }),
      });
    });
    await page.route('**/api/terminals/*', route => {
      const id = started[0] ?? 'missing';
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ id, projectId: 'p1', threadId: 't1', start: 0, cursor: 0, output: '', exited: false, exitCode: null, name: null, nameRevision: 0 }),
      });
    });
    await page.goto(`http://127.0.0.1:${port}/?mode=terminal`);
    await expect.poll(() => started.length, { timeout: 8000 }).toBe(1);
    await page.evaluate(() => (window as unknown as { __proof: { unmount: () => void; mount: () => void } }).__proof.unmount());
    await page.evaluate(() => (window as unknown as { __proof: { unmount: () => void; mount: () => void } }).__proof.mount());
    await expect.poll(() => started.length, { timeout: 8000 }).toBe(2);
    expect(started[1]).toBe(started[0]);
    await page.close();
  });

  it('retrying an unconfirmed terminal start reuses its id, and a running shell is never replaced', async () => {
    const page = await openPage();
    const started: string[] = [];
    await page.route('**/api/terminals', route => {
      const body = route.request().postDataJSON() as { terminalId: string; projectId: string; threadId?: string };
      started.push(body.terminalId);
      if (started.length === 1) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'lost response' } }) });
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ id: body.terminalId, projectId: body.projectId, threadId: body.threadId, start: 0, cursor: 0, output: '', exited: false, exitCode: null, name: null, nameRevision: 0 }) });
    });
    await page.route('**/api/terminals/*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ id: started[0], projectId: 'p1', threadId: 't1', start: 0, cursor: 0, output: '', exited: false, exitCode: null, name: null, nameRevision: 0 }) }));
    await page.goto(`http://127.0.0.1:${port}/?mode=terminal`);
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await browserExpect(page.getByText('Running', { exact: true })).toBeVisible({ timeout: 8000 });
    expect(started).toEqual([started[0], started[0]]);
    await browserExpect(page.getByRole('button', { name: 'New terminal' })).toHaveCount(0);
    await page.close();
  });

  it('an unconfirmed pull request is not created twice', async () => {
    const page = await openPage();
    const ids: string[] = [], linked: number[] = [];
    await page.route('**/api/projects/p1/pull-requests?*', route => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ repo: 'owner/repo', items: [] }),
    }));
    await page.route('**/api/projects/p1/git?*', route => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ gitWrite: true, head: headA, revision, branch: 'feat/proof', files: [] }),
    }));
    await page.route('**/api/projects/p1/actions', route => {
      const body = route.request().postDataJSON() as { id: string; type: string; payload?: { number?: number } };
      if (body.type === 'link-pr') { linked.push(body.payload!.number!); return route.fulfill({ contentType: 'application/json', body: '{}' }); }
      if (body.type === 'create-pr') ids.push(body.id);
      if (ids.length === 1) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'lost response' } }) });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ commandId: body.id, result: { url: 'https://github.com/owner/repo/pull/42', head: headA, revision, repo: 'owner/repo' } }),
      });
    });
    await page.goto(`http://127.0.0.1:${port}/?mode=pr`);
    await page.getByRole('button', { name: 'Create draft PR', exact: true }).click();
    await page.getByLabel('Title').fill('No duplicates');
    const submit = page.locator('.pr-draft-form').getByRole('button', { name: 'Create draft PR', exact: true });
    await submit.click();
    const retry = page.getByRole('button', { name: 'Retry original PR action', exact: true });
    await browserExpect(retry).toBeVisible({ timeout: 8000 });
    await browserExpect(submit).toBeDisabled();
    await retry.click();
    await expect.poll(() => ids.length, { timeout: 8000 }).toBe(2);
    expect(ids[1]).toBe(ids[0]);
    await expect.poll(() => linked, { timeout: 8000 }).toEqual([42]);
    await page.close();
  });
});

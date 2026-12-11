import { useState } from 'react';
import { renderFixture } from './fixture-render';
import { WorkspaceSurfaceBody } from '../../apps/web/src/WorkspaceSurfaceBody';
import { taskFixture } from './task-interface-fixture';
import { Toaster } from '../../packages/ui-shell/Toast';
import '@fontsource-variable/inter';
import '../../apps/web/src/styles.css';
import '../../apps/web/src/shell.css';

// Patch-export browser fixture (#1604 T05): mounts the real Changes panel with
// synthetic git state. Query params steer the lane:
//   ?empty — no changed files (disabled toolbar buttons + reason titles)
//   ?stale — the first /git/patch request fails 409 STALE_REVISION, then the
//            reloaded revision differs and the retry succeeds
//   ?mismatch — the patch payload carries a forged sha256 (client must reject)
//   ?slow — the patch response is delayed beyond the 150ms busy affordance
//   ?binary — the single changed file is binary (skipped summary in output)
const query = new URLSearchParams(location.search);

const snapshot = taskFixture({ root: 'text', elements: { text: { type: 'Text', props: { text: 'Synthetic example' } } } });
const thread = { ...snapshot.threads[0], id: 'thread-a', title: 'Patch export fixture', projectId: 'project-one', modelId: 'fixture/model' };
snapshot.threads = [thread];
snapshot.activeThreadId = 'thread-a';

const HEAD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const REVISION = 'rev-0001';
const PATCH_TEXT = 'diff --git a/src/layout.ts b/src/layout.ts\nindex 0000000..1111111 100644\n--- a/src/layout.ts\n+++ b/src/layout.ts\n@@ -1 +1 @@\n-old live value\n+new live value\n';
const patchBytes = new TextEncoder().encode(PATCH_TEXT);
const base64 = (bytes: Uint8Array) => { let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte); return btoa(binary); };
const sha256 = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer))).map(byte => byte.toString(16).padStart(2, '0')).join('');

declare global {
  interface Window {
    __patchRequests: string[];
    __patchDigest: string;
    __releaseSlow?: () => void;
  }
}
window.__patchRequests = [];

const statusPayload = (revision: string) => ({
  projectId: 'project-one', threadId: 'thread-a', workingCopyId: 'copy-a',
  head: HEAD, revision, branch: 'work/layout', gitWrite: true,
  files: query.has('empty') ? [] : [{ path: 'src/layout.ts', index: ' ', worktree: 'M', added: 1, removed: 1, staged: false, ...(query.has('binary') ? { binary: true } : {}) }],
  diff: '--- a/src/layout.ts\n+++ b/src/layout.ts\n-old live value\n+new live value',
  stagedDiff: '',
});

let patchCalls = 0;
const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, options?: RequestInit): Promise<Response> => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.origin);
  if (url.pathname === '/api/bootstrap') return Response.json({ csrfToken: 'synthetic-only' });
  if (url.pathname === '/api/projects/project-one/git') return Response.json(statusPayload(patchCalls > 0 && query.has('stale') ? 'rev-0002' : REVISION));
  if (url.pathname === '/api/projects/project-one/git/patch') {
    window.__patchRequests.push(url.searchParams.toString());
    patchCalls++;
    if (query.has('stale') && patchCalls === 1) return Response.json({ error: { code: 'STALE_REVISION', message: 'The working copy changed since this view loaded.' } }, { status: 409 });
    if (query.has('slow')) await new Promise<void>(resolve => { window.__releaseSlow = () => resolve(); setTimeout(resolve, 5000); });
    const digest = query.has('mismatch') ? '0'.repeat(64) : await sha256(patchBytes);
    return Response.json({
      scope: url.searchParams.get('scope') ?? 'worktree', revision: REVISION, head: HEAD, branch: 'work/layout',
      paths: url.searchParams.get('path') ? [url.searchParams.get('path')] : ['src/layout.ts'],
      skipped: query.has('binary') ? [{ path: 'src/layout.ts', reason: 'binary' }] : [],
      bytes: patchBytes.length, sha256: digest, contentBase64: base64(patchBytes),
    });
  }
  if (url.pathname.includes('/checkpoints/capability')) return Response.json({ available: false, restore: false });
  if (url.pathname === '/api/projects/project-one/git/sync') return Response.json({ branch: 'work/layout', head: HEAD, revision: REVISION, remote: null, upstream: null, ahead: 0, behind: 0, state: 'no-remote', lastFetchedAt: '2026-11-23T12:00:00+00:00', blockers: ['NO_REMOTE'] });
  if (url.pathname.includes('/code-intelligence')) return Response.json({});
  console.warn('fixture passthrough:', url.pathname);
  return realFetch(input, options);
};

function Fixture() {
  const [, setTick] = useState(0);
  return <main>
    <Toaster />
    <WorkspaceSurfaceBody kind="diff" binding={{ authority: { kind: 'local' }, threadId: 'thread-a', projectId: 'project-one' }} snapshot={snapshot} refresh={async () => setTick(tick => tick + 1)} />
  </main>;
}

renderFixture(Fixture);

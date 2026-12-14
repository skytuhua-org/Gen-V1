import { afterEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ command: vi.fn() }));
vi.mock('../apps/web/src/api.ts', () => {
  const read = async (response: Response) => {
    if (response.ok) return response.json();
    throw new Error('Request failed');
  };
  return {
    authenticated: (send: () => Promise<Response>) => send(),
    command: fixture.command,
    read,
    getJson: (url: string, signal?: AbortSignal) => fetch(url, { credentials: 'same-origin', cache: 'no-store', ...(signal ? { signal } : {}) }).then(read),
  };
});

import {
  getCaptureMessages,
  getSessionBranchOverview,
  inspectPoint,
  commitImport,
} from '../apps/web/src/session-branch-api.ts';

const digest = 'a'.repeat(64);
const overview = {
  enabled: { branch: true, import: true },
  capabilities: { inspect: 'SUPPORTED', quote: 'SUPPORTED', nativeFork: 'UNSUPPORTED', adapters: [] },
  captures: [], branch: null, children: [], imports: [],
};
const capturePage = {
  captureId: 'capture', sourceThreadId: 'thread',
  sourceCut: { sequence: 1, messageCount: 1, revisionDigest: digest },
  coverage: 'COMPLETE', truncated: 0, incompleteSource: [], snapshotUpperSequence: 1,
  messages: [{ id: 'message', role: 'user', createdAt: '2026-01-01T00:00:00Z', runId: null, revision: digest, content: 'text' }],
  nextCursor: null,
};

afterEach(() => {
  vi.unstubAllGlobals();
  fixture.command.mockReset();
});

it('accepts a well-formed overview and capture page', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(overview)));
  await expect(getSessionBranchOverview('thread')).resolves.toEqual(overview);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(capturePage)));
  await expect(getCaptureMessages('capture')).resolves.toEqual(capturePage);
});

it('rejects malformed overview and capture responses instead of rendering them', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...overview, enabled: { branch: 'yes', import: true } })));
  await expect(getSessionBranchOverview('thread')).rejects.toThrow('The session branch overview response was malformed.');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...capturePage, coverage: 'MOSTLY_COMPLETE' })));
  await expect(getCaptureMessages('capture')).rejects.toThrow('The capture message response was malformed.');
});

it('validates branch and import command outcomes before use', async () => {
  const branchOutcome = {
    intent: 'INSPECT',
    request: {
      version: 1, sourceThreadId: 'thread',
      sourceCut: { sequence: 1, messageCount: 1, revisionDigest: digest },
      nativeCheckpointRef: null, requestedModelBinding: null, intent: 'INSPECT',
    },
    capture: {
      captureId: 'capture',
      sourceCut: { sequence: 1, messageCount: 1, revisionDigest: digest },
      coverage: 'COMPLETE', truncated: 0, incompleteSource: [],
      owner: { threadId: 'thread', projectId: null, accountId: null, kind: 'main', sideParentId: null },
    },
    branch: null,
    thread: { id: 'thread', extraThreadField: 'retained host shape' },
    capabilities: { inspect: 'SUPPORTED', quote: 'SUPPORTED', nativeFork: 'UNSUPPORTED' },
  };
  fixture.command.mockResolvedValueOnce({ result: branchOutcome });
  await expect(inspectPoint('thread')).resolves.toEqual(branchOutcome);

  fixture.command.mockResolvedValueOnce({ result: { ...branchOutcome, capabilities: { ...branchOutcome.capabilities, nativeFork: 'PROBABLY' } } });
  await expect(inspectPoint('thread')).rejects.toThrow('The session branch command response was malformed.');

  const receipt = {
    version: 1, receiptId: 'owner:' + digest, importId: 'import', ownerKey: 'owner', threadId: 'thread', projectId: null,
    digest, conversations: 1, messageCount: 1, committedAt: '2026-01-01T00:00:00Z',
  };
  fixture.command.mockResolvedValueOnce({ result: { receipt: { ...receipt, digest: 'not-a-digest' }, conversations: [], deduplicated: false } });
  await expect(commitImport('thread', 'import')).rejects.toThrow('The import commit response was malformed.');
});

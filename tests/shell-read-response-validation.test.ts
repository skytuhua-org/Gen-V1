import { describe, expect, it } from 'vitest';
import { draftTransferReferencesSchema, shellNavigationPageSchema, shellResourcePageSchema, shellSettingsReadModelSchema, threadNavigationRowSchema } from '../packages/contracts/shell-read-models.ts';
import { DEFAULT_PREFERENCES } from '../packages/contracts/preferences.ts';

const iso = '2026-11-06T00:00:00.000Z';
const row = { id: 'thread-1', title: 'Thread', projectName: null, createdAt: iso, updatedAt: iso, status: 'ready', runId: null, threadRevision: 'revision' };
const page = { sequence: 1, total: 1, items: [row], nextCursor: null, order: 'created-desc', stats: { pinned: 0, working: 0, waiting: 0, settled: 0, minOrder: 0, maxOrder: 0 } };
const resource = { id: 'resource-1', threadId: 'thread-1', kind: 'file', label: 'File', writable: false, path: 'C:/project/file.txt' };

describe('shell read response validation', () => {
  it('accepts canonical navigation and resource pages', () => {
    expect(threadNavigationRowSchema.safeParse(row).success).toBe(true);
    expect(shellNavigationPageSchema.safeParse(page).success).toBe(true);
    expect(shellResourcePageSchema.safeParse({ sequence: 1, total: 1, items: [resource], nextCursor: null }).success).toBe(true);
  });

  it('accepts valid ISO timestamps with explicit offsets', () => {
    const offset = '2000-01-01T00:00:00+00:00';
    expect(threadNavigationRowSchema.safeParse({...row, createdAt: offset, updatedAt: offset}).success).toBe(true);
  });

  it('rejects malformed navigation evidence and foreign private fields', () => {
    expect(threadNavigationRowSchema.safeParse({ ...row, status: 'host-controlled' }).success).toBe(false);
    expect(threadNavigationRowSchema.safeParse({ ...row, sessionPath: 'C:/private/session' }).success).toBe(false);
    expect(shellNavigationPageSchema.safeParse({ ...page, items: Array.from({ length: 101 }, () => row) }).success).toBe(false);
    expect(shellNavigationPageSchema.safeParse({ ...page, stats: { ...page.stats, working: -1 } }).success).toBe(false);
  });

  it('accepts canonical settings metadata and rejects foreign credential or transcript evidence', () => {
    const settings = { sequence: 1, settings: { theme: 'dark', modelId: null, selectedAccounts: {}, preferences: DEFAULT_PREFERENCES }, accounts: [], skills: [], skillProposals: [], learning: { supported: false, status: 'idle', lastReview: null }, projects: [], resources: [resource], resourcePage: { total: 1, nextCursor: null }, counts: { threads: 1, archivedThreads: 0, artifacts: 0, resources: 1, uncertainOperations: 0 } };
    expect(shellSettingsReadModelSchema.safeParse(settings).success).toBe(true);
    expect(shellSettingsReadModelSchema.safeParse({ ...settings, messages: [] }).success).toBe(false);
    expect(shellSettingsReadModelSchema.safeParse({ ...settings, accounts: [{ id: 'a', providerId: 'openai', label: 'A', enabled: true, createdAt: iso, updatedAt: iso, credential: 'secret' }] }).success).toBe(false);
  });

  it('accepts canonical draft references and rejects oversized or foreign reference evidence', () => {
    const references = { threads: [{ id: 'thread-1' }], skills: [{ name: 'skill', revision: 1 }], userStates: [{ id: 'state', revision: 2 }], requests: [{ id: 'request', revision: 3, presentation: true, responseSchema: { type: 'string' } }] };
    expect(draftTransferReferencesSchema.safeParse(references).success).toBe(true);
    expect(draftTransferReferencesSchema.safeParse({ ...references, requests: [{ ...references.requests[0], prompt: 'private prompt' }] }).success).toBe(false);
    expect(draftTransferReferencesSchema.safeParse({ ...references, requests: [{ ...references.requests[0], responseSchema: { type: 'string', padding: 'x'.repeat(65 * 1024) } }] }).success).toBe(false);
  });
});

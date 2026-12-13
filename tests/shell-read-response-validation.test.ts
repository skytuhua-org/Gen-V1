import { describe, expect, it } from 'vitest';
import { draftTransferReferencesSchema, shellNavigationPageSchema, shellResourcePageSchema, shellSettingsReadModelSchema, threadNavigationRowSchema } from '../packages/contracts/shell-read-models.ts';
import { artifactAuthoritySchema, durableArtifactRecordSchema, durableThreadSchema, runtimeUsagePatchSchema, threadOwnerAuthoritySchema, type ArtifactAuthority, type ThreadOwnerAuthority } from '../packages/contracts/durable-entities.ts';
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

  it('accepts completionAlertsMuted, partial preference patches, canonical runtime usage fields, and planning-question presentation (#3782 T01)', () => {
    expect(threadNavigationRowSchema.safeParse({ ...row, presentation: { pinned: true, completionAlertsMuted: true } }).success).toBe(true);
    expect(threadNavigationRowSchema.safeParse({ ...row, presentation: { completionAlertsMuted: 'yes' } }).success).toBe(false);

    const partialSettings = {
      sequence: 2,
      settings: { theme: 'dark', modelId: null, selectedAccounts: {}, preferences: { density: 'compact', keybindings: { search: 'Ctrl+P' } } },
      accounts: [], skills: [], skillProposals: [],
      learning: {
        supported: true, status: 'idle',
        lastReview: {
          sourceThreadId: 'thread-1', sourceRunId: 'run-1', modelId: 'gpt-5', accountId: null,
          status: 'completed', startedAt: iso, toolCalls: 1, inputBytes: 128, appliedChanges: 0,
          usage: {
            contextTokens: 1000, contextWindow: 128000, inputTokens: 800, outputTokens: 200,
            cacheReadTokens: 400, cacheWriteTokens: 50,
            lastRequest: { threadId: 'thread-1', runId: 'run-1', epoch: 1, sequence: 2, promptBytes: 128, knownInputs: 1, visibility: 'OPAQUE_NATIVE_CONTEXT', source: 'hermes' },
            hostProjection: { threadId: 'thread-1', runId: 'run-1', epoch: 1, sourceCutDigest: 'a'.repeat(64), measurement: 'BYTE_ONLY', sources: [], omittedSources: 0 },
            compaction: { version: 1, candidates: [], accounting: { attempts: 0, failed: 0, discarded: 0, costBytes: 0 } },
          },
        },
      },
      projects: [], resources: [resource], resourcePage: { total: 1, nextCursor: null },
      counts: { threads: 1, archivedThreads: 0, artifacts: 0, resources: 1, uncertainOperations: 0 },
    };
    expect(shellSettingsReadModelSchema.safeParse(partialSettings).success).toBe(true);
    expect(shellSettingsReadModelSchema.safeParse({ ...partialSettings, settings: { ...partialSettings.settings, preferences: { density: 'huge' } } }).success).toBe(false);
    expect(runtimeUsagePatchSchema.safeParse({ cacheReadTokens: -1 }).success).toBe(false);
    expect(runtimeUsagePatchSchema.safeParse({ lastRequest: { visibility: 'INVALID' } }).success).toBe(false);

    const canonicalPlanningPresentation = {
      options: [{ id: 'a', label: 'Option A' }, { id: 'b', label: 'Option B' }],
      allowCustom: true,
    };
    expect(draftTransferReferencesSchema.safeParse({
      threads: [{ id: 'thread-1' }], skills: [], userStates: [],
      requests: [{ id: 'req-1', revision: 1, presentation: canonicalPlanningPresentation, responseSchema: { type: 'object' } }],
    }).success).toBe(true);
    expect(draftTransferReferencesSchema.safeParse({
      threads: [{ id: 'thread-1' }], skills: [], userStates: [],
      requests: [{ id: 'req-1', revision: 1, presentation: { kind: 'arbitrary' }, responseSchema: { type: 'object' } }],
    }).success).toBe(false);
  });

  it('validates canonical durable Thread and Artifact authority schemas and rejects missing required authority fields (#3782 T01)', () => {
    const validThread = {
      id: 'thread-1', title: 'Task', projectName: null, createdAt: iso, updatedAt: iso,
      status: 'ready', epoch: 3, runId: 'run-1', modelId: 'gpt-5', sessionPath: null,
      projectId: 'proj-1', workspaceId: 'ws-1', accountId: null,
      presentation: { completionAlertsMuted: false },
    };
    expect(durableThreadSchema.safeParse(validThread).success).toBe(true);
    const ownerAuthority: ThreadOwnerAuthority = threadOwnerAuthoritySchema.parse({
      id: 'thread-1', epoch: 3, runId: 'run-1', modelId: 'gpt-5', sessionPath: null,
    });
    expect(ownerAuthority.epoch).toBe(3);
    // Missing required epoch or invalid timestamp must fail closed.
    expect(threadOwnerAuthoritySchema.safeParse({ id: 'thread-1', runId: null, modelId: null, sessionPath: null }).success).toBe(false);
    expect(durableThreadSchema.safeParse({ ...validThread, createdAt: 'not-a-timestamp' }).success).toBe(false);

    const validArtifact = {
      id: 'art-1', threadId: 'thread-1', messageId: 'msg-1', title: 'Widget', purpose: 'Demo',
      kind: 'widget', revision: 1, spec: null,
      widget: { hash: 'a'.repeat(64), html: '<div>ok</div>', inputSchema: {}, eventSchema: {}, stateSchema: {}, stateSchemaVersion: 1 },
      bindings: {}, actions: {}, stateId: 'state-1', lifecycle: 'active', placement: 'inline', pinned: false,
      catalogVersion: '1', createdAt: iso, updatedAt: iso,
    };
    expect(durableArtifactRecordSchema.safeParse(validArtifact).success).toBe(true);
    const artifactAuthority: ArtifactAuthority = artifactAuthoritySchema.parse({
      id: 'art-1', threadId: 'thread-1', kind: 'widget', revision: 1, spec: null,
      widget: validArtifact.widget, stateId: 'state-1', lifecycle: 'active',
    });
    expect(artifactAuthority.lifecycle).toBe('active');
    expect(artifactAuthoritySchema.safeParse({
      id: 'art-1', threadId: 'thread-1', kind: 'widget', revision: -1, spec: null,
      widget: null, stateId: 'state-1', lifecycle: 'active',
    }).success).toBe(false);
  });
});

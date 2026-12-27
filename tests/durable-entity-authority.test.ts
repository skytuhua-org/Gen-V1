import { describe, expect, it } from 'vitest';
import { artifactAuthoritySchema, durableArtifactRecordSchema, durableThreadSchema, runtimeUsagePatchSchema, threadOwnerAuthoritySchema, threadPresentationSchema, type ArtifactAuthority, type ThreadOwnerAuthority } from '../packages/contracts/durable-entities.ts';
import { preferencePatchSchema } from '../packages/contracts/preferences.ts';

const iso = '2026-11-06T00:00:00.000Z';

describe('durable entity validation', () => {
  it('validates completion alerts, partial preferences and runtime usage (#3782 T01)', () => {
    expect(threadPresentationSchema.safeParse({ pinned: true, completionAlertsMuted: true }).success).toBe(true);
    expect(threadPresentationSchema.safeParse({ completionAlertsMuted: 'yes' }).success).toBe(false);
    expect(preferencePatchSchema.safeParse({ density: 'compact', keybindings: { search: 'Ctrl+P' } }).success).toBe(true);
    expect(preferencePatchSchema.safeParse({ density: 'huge' }).success).toBe(false);
    expect(runtimeUsagePatchSchema.safeParse({
      contextTokens: 1000, contextWindow: 128000, inputTokens: 800, outputTokens: 200,
      cacheReadTokens: 400, cacheWriteTokens: 50,
      lastRequest: { threadId: 'thread-1', runId: 'run-1', epoch: 1, sequence: 2, promptBytes: 128, knownInputs: 1, visibility: 'OPAQUE_NATIVE_CONTEXT', source: 'hermes' },
      hostProjection: { threadId: 'thread-1', runId: 'run-1', epoch: 1, sourceCutDigest: 'a'.repeat(64), measurement: 'BYTE_ONLY', sources: [], omittedSources: 0 },
      compaction: { version: 1, candidates: [], accounting: { attempts: 0, failed: 0, discarded: 0, costBytes: 0 } },
    }).success).toBe(true);
    expect(runtimeUsagePatchSchema.safeParse({ cacheReadTokens: -1 }).success).toBe(false);
    expect(runtimeUsagePatchSchema.safeParse({ lastRequest: { visibility: 'INVALID' } }).success).toBe(false);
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

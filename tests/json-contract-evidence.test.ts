import { describe, expect, it } from 'vitest';
import { AgentWorkAdmissionV1Schema } from '../packages/contracts/agent-work.ts';
import { controlActionV1Schema } from '../packages/contracts/interactive-control.ts';
import { archiveV1DocumentSchema, importedConversationV1Schema } from '../packages/contracts/session-branch.ts';

const admission = {
  commandId: 'command-1', workId: 'work-1', role: 'QA', childThreadId: 'child-1', prompt: 'inspect',
  expectedOutputSchema: { type: 'object' }, grantSubset: [], budget: { tokens: 10, ms: null },
};
const action = {
  actionId: 'a1', grantId: 'g1',
  target: { kind: 'BROWSER_TAB', creationIdentity: 'browser-target', sessionIdentity: 'browser-session', origin: 'https://app.example' },
  action: 'CLICK', redactedParameters: { x: 12, y: 40 }, preObservationRef: null, postObservationRef: null, effectReceipt: null,
};
const message = { id: 'm1', parentId: null, role: 'user', text: 'hello', sourceTimestamp: '2026-01-01T00:00:00Z', attachmentRefs: [] };
const archive = {
  version: 1, sourceProduct: 'fixture', exportedAt: '2026-01-01T00:00:00Z',
  conversations: [{ externalId: 'external-1', messages: [message] }], provenance: { importer: 'fixture' },
};
const imported = {
  version: 1, conversationId: 'conversation-1', importId: 'import-1', externalId: 'external-1',
  owner: { threadId: 'thread-1', projectId: null }, sourceProduct: 'fixture', exportedAt: '2026-01-01T00:00:00Z',
  messages: [message], attachmentOmissions: 0, commitSequence: 0, provenance: { importer: 'fixture' },
};

describe('exact JSON contract evidence', () => {
  it('accepts canonical JSON evidence', () => {
    expect(AgentWorkAdmissionV1Schema.safeParse(admission).success).toBe(true);
    expect(controlActionV1Schema.safeParse(action).success).toBe(true);
    expect(archiveV1DocumentSchema.safeParse(archive).success).toBe(true);
    expect(importedConversationV1Schema.safeParse(imported).success).toBe(true);
  });

  it('rejects non-JSON schema and parameter evidence', () => {
    const circular: Record<string, unknown> = { type: 'object' };
    circular.self = circular;
    expect(AgentWorkAdmissionV1Schema.safeParse({ ...admission, expectedOutputSchema: { type: 'object', properties: { bad: { const: undefined } } } }).success).toBe(false);
    expect(AgentWorkAdmissionV1Schema.safeParse({ ...admission, expectedOutputSchema: circular }).success).toBe(false);
    expect(controlActionV1Schema.safeParse({ ...action, redactedParameters: { x: Number.NaN } }).success).toBe(false);
    expect(controlActionV1Schema.safeParse({ ...action, redactedParameters: { x: undefined } }).success).toBe(false);
  });

  it('rejects non-JSON archive provenance evidence', () => {
    expect(archiveV1DocumentSchema.safeParse({ ...archive, provenance: { bad: 1n } }).success).toBe(false);
    expect(importedConversationV1Schema.safeParse({ ...imported, provenance: { bad: Number.POSITIVE_INFINITY } }).success).toBe(false);
  });
});

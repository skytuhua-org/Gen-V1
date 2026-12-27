import { describe, expect, it } from 'vitest';
import { AgentWorkAdmissionV1Schema } from '../packages/contracts/agent-work.ts';
import { controlActionV1Schema } from '../packages/contracts/interactive-control.ts';

const admission = {
  commandId: 'command-1', workId: 'work-1', role: 'QA', childThreadId: 'child-1', prompt: 'inspect',
  expectedOutputSchema: { type: 'object' }, grantSubset: [], budget: { tokens: 10, ms: null },
};
const action = {
  actionId: 'a1', grantId: 'g1',
  target: { kind: 'BROWSER_TAB', creationIdentity: 'browser-target', sessionIdentity: 'browser-session', origin: 'https://app.example' },
  action: 'CLICK', redactedParameters: { x: 12, y: 40 }, preObservationRef: null, postObservationRef: null, effectReceipt: null,
};

describe('exact JSON contract evidence', () => {
  it('accepts canonical JSON evidence', () => {
    expect(AgentWorkAdmissionV1Schema.safeParse(admission).success).toBe(true);
    expect(controlActionV1Schema.safeParse(action).success).toBe(true);
  });

  it('rejects non-JSON schema and parameter evidence', () => {
    const circular: Record<string, unknown> = { type: 'object' };
    circular.self = circular;
    expect(AgentWorkAdmissionV1Schema.safeParse({ ...admission, expectedOutputSchema: { type: 'object', properties: { bad: { const: undefined } } } }).success).toBe(false);
    expect(AgentWorkAdmissionV1Schema.safeParse({ ...admission, expectedOutputSchema: circular }).success).toBe(false);
    expect(controlActionV1Schema.safeParse({ ...action, redactedParameters: { x: Number.NaN } }).success).toBe(false);
    expect(controlActionV1Schema.safeParse({ ...action, redactedParameters: { x: undefined } }).success).toBe(false);
  });
});

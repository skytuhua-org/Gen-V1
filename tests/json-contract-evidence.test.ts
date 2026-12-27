import { describe, expect, it } from 'vitest';
import { controlActionV1Schema } from '../packages/contracts/interactive-control.ts';

const action = {
  actionId: 'a1', grantId: 'g1',
  target: { kind: 'BROWSER_TAB', creationIdentity: 'browser-target', sessionIdentity: 'browser-session', origin: 'https://app.example' },
  action: 'CLICK', redactedParameters: { x: 12, y: 40 }, preObservationRef: null, postObservationRef: null, effectReceipt: null,
};

describe('exact JSON contract evidence', () => {
  it('accepts canonical JSON evidence', () => {
    expect(controlActionV1Schema.safeParse(action).success).toBe(true);
  });

  it('rejects non-JSON parameter evidence', () => {
    expect(controlActionV1Schema.safeParse({ ...action, redactedParameters: { x: Number.NaN } }).success).toBe(false);
    expect(controlActionV1Schema.safeParse({ ...action, redactedParameters: { x: undefined } }).success).toBe(false);
  });
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserConsentHost, ControlDriverRegistry } from '../packages/core/browser-consent.ts';
import { __setCapabilityFlagForTests } from '../packages/core/capability-flags.ts';
import { CONTROL_PARAMETER_MASK, redactControlParameters } from '../packages/core/control-redaction.ts';
import { ControlRuntime } from '../packages/core/control-runtime.ts';
import type { ControlDriverOperations } from '../packages/core/desktop-control.ts';
import { classifyControlAction, type ControlDriverRegistrationV1, type ControlTargetIdentityV1 } from '../packages/contracts/interactive-control.ts';
import type { ToolOwner } from '../packages/contracts/tool-effects.ts';
import { Store } from '../packages/storage/store.ts';

describe('redactControlParameters', () => {
  it('passes ordinary typed text and nested JSON-shaped data through unchanged in shape', () => {
    const input = { text: 'hello ordinary world', nested: { items: ['alpha', { count: 2 }], absent: null } };
    const output = redactControlParameters(input);
    expect(output).toEqual(input);
    expect(output).not.toBe(input);
    expect(output.nested).not.toBe(input.nested);
    expect(input).toEqual({ text: 'hello ordinary world', nested: { items: ['alpha', { count: 2 }], absent: null } });
  });

  it('masks credential-named keys at any depth without removing the keys', () => {
    expect(redactControlParameters({
      password: 'hunter2',
      nested: { apiToken: 'token-value', values: [{ pin: 1234, visible: 'kept' }] },
    })).toEqual({
      password: CONTROL_PARAMETER_MASK,
      nested: { apiToken: CONTROL_PARAMETER_MASK, values: [{ pin: CONTROL_PARAMETER_MASK, visible: 'kept' }] },
    });
  });

  it('masks occurrences of registered secret values', () => {
    expect(redactControlParameters(
      { text: 'prefix registered-secret-value suffix' },
      { secrets: ['registered-secret-value'] },
    )).toEqual({ text: 'prefix [REDACTED] suffix' });
  });

  it('masks high-confidence credential shapes inside otherwise ordinary strings', () => {
    const github = 'ghp_' + 'a'.repeat(24);
    expect(redactControlParameters({ text: `token ${github} end` })).toEqual({ text: `token ${CONTROL_PARAMETER_MASK} end` });
  });

  it('rejects cyclic or non-plain objects instead of traversing unboundedly', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => redactControlParameters(cyclic)).toThrowError(/bounded acyclic JSON data/);
    expect(() => redactControlParameters({ when: new Date(0) })).toThrowError(/bounded acyclic JSON data/);
    expect(() => redactControlParameters(null as never)).toThrowError(/bounded acyclic JSON data/);
    expect(() => redactControlParameters([] as never)).toThrowError(/bounded acyclic JSON data/);
  });

  it('keeps prototype-named keys as data', () => {
    const input = JSON.parse('{"__proto__":{"password":"hunter2"},"visible":"kept"}') as Record<string, unknown>;
    const output = redactControlParameters(input);
    expect(Object.hasOwn(output, '__proto__')).toBe(true);
    expect(Object.getOwnPropertyDescriptor(output, '__proto__')?.value).toMatchObject({ password: CONTROL_PARAMETER_MASK });
    expect(Object.getPrototypeOf(output)).toBe(Object.prototype);
  });

  it('leaves the classification denial path unchanged', () => {
    expect(classifyControlAction('TYPE', { password: CONTROL_PARAMETER_MASK })).toBe('DENY');
    expect(classifyControlAction('TYPE', { text: 'enter my password here' })).toBe('DENY');
    const assignment = redactControlParameters({ text: 'password=hunter2secret' });
    expect(assignment).toEqual({ text: `password=${CONTROL_PARAMETER_MASK}` });
    expect(classifyControlAction('TYPE', assignment)).toBe('DENY');
    expect(classifyControlAction('TYPE', { text: 'hello' })).toBe('CONSENTED');
  });
});

const owner: ToolOwner = { threadId: 'thread-redaction', runId: null, epoch: 1, projectId: 'p1', workspaceId: null, accountBinding: null };
const target: ControlTargetIdentityV1 = { kind: 'BROWSER_TAB', creationIdentity: 'tab:redaction@1', sessionIdentity: 'nav|0|geo|0|0|400|300|dpi|1', origin: 'https://public.example' };
const registration: ControlDriverRegistrationV1 = {
  driverId: 'gen-v1-windows-control-bridge:browser-tab', packageDigest: 'c'.repeat(64), apiProtocol: 'browser-tab',
  backendProofRef: 'electron/test', targetIdentityFormat: 'gen-v1.control-target.v1',
  captureBounds: { maxWidth: 8192, maxHeight: 8192, maxBytes: 33554432 },
  supportsInputCancellation: true, stopRoute: 'HOST_CANCEL',
};
const cleanups: Array<() => void> = [];
afterEach(() => {
  __setCapabilityFlagForTests('control.consentedBrowserV1', false);
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function runtimeHarness(dispatch: ControlDriverOperations['dispatch']) {
  const dir = mkdtempSync(join(tmpdir(), 'control-redaction-'));
  const store = new Store(dir);
  const registry = new ControlDriverRegistry();
  const consent = new BrowserConsentHost(store, { registry });
  const runtime = new ControlRuntime(store, consent, { registry, device: { deviceId: 'device-test', sessionId: 'session-test' }, artifactRoot: dir });
  const driver: ControlDriverOperations = {
    candidates: async () => [{ target, title: 'Example' }],
    pickTarget: async () => null,
    observe: async () => ({ observationId: 'obs-redaction', target, geometry: { x: 0, y: 0, width: 400, height: 300, dpiScale: 1 }, observedAtMs: Date.now() }),
    capture: async () => ({ data: new Uint8Array(), width: 1, height: 1, mimeType: 'image/png' }),
    dispatch,
    cancelInput: async () => {},
  };
  registry.register(registration);
  runtime.attachDriver(driver);
  __setCapabilityFlagForTests('control.consentedBrowserV1', true);
  const request = consent.requestConsent(owner, { mode: 'CONSENTED_EXISTING_TAB', observe: true, operations: ['CLICK'], allowedOrigins: ['https://public.example'] });
  cleanups.push(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { store, runtime, request, driver };
}

describe('ControlRuntime durable parameter redaction', () => {
  it('stores masks only in the settled controlAction record', async () => {
    const dispatch = vi.fn<ControlDriverOperations['dispatch']>().mockResolvedValue({ receipt: 'receipt-1' });
    const { store, runtime, request, driver } = runtimeHarness(dispatch);
    const offer = await runtime.targets('CONSENTED_EXISTING_TAB', owner.threadId, request.consentId);
    runtime.recordTargetOffer(owner.threadId, offer);
    const grant = runtime.grant(request.consentId, owner, target);
    const observation = await driver.observe(target);
    const github = 'ghp_' + 'b'.repeat(24);
    const executable = {
      x: 5,
      y: 5,
      note: `token ${github}`,
      nested: { password: 'hunter2', values: ['visible', `Bearer ${'c'.repeat(24)}`] },
    };
    const result = await runtime.action(owner.threadId, owner, {
      grantId: grant.grantId,
      action: 'CLICK',
      parameters: executable,
      observation,
    });

    expect(result.outcome).toBe('DISPATCHED');
    const expected = {
      x: 5,
      y: 5,
      note: `token ${CONTROL_PARAMETER_MASK}`,
      nested: { password: CONTROL_PARAMETER_MASK, values: ['visible', CONTROL_PARAMETER_MASK] },
    };
    expect(result.action.redactedParameters).toEqual(expected);
    const stored = store.get<{ redactedParameters: Record<string, unknown> }>('controlAction', result.action.actionId);
    expect(stored?.redactedParameters).toEqual(expected);
    expect(JSON.stringify(stored)).not.toContain(github);
    expect(JSON.stringify(stored)).not.toContain('hunter2');
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ redactedParameters: expected }), executable);
  });
});

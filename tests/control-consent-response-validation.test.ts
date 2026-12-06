import { expect, it } from 'vitest';
import { controlCaptureResponseSchema, controlSurfaceResponseSchema, controlTargetsResponseSchema } from '../packages/contracts/interactive-control.ts';

const owner = { threadId: 'thread-1', runId: null, epoch: 0, projectId: null, workspaceId: null, accountBinding: null };
const target = { kind: 'BROWSER_TAB', creationIdentity: 'tab-1', sessionIdentity: 'nav-1', origin: 'https://approved.example' };
const grant = {
  grantId: 'grant-1', owner, deviceIdentity: { deviceId: 'device-1', sessionId: 'session-1' }, mode: 'CONSENTED_EXISTING_TAB', target,
  permittedOperations: [], allowedOrigins: ['https://approved.example'], capturePermission: true, issuedAtMs: 1, expiresAtMs: 600001, revocationGeneration: 0,
};
const control = {
  state: 'active', liveControlActive: true,
  modes: [{ mode: 'CONSENTED_EXISTING_TAB', available: true, reason: null }],
  permissions: { observe: true, interact: false }, expiryMs: 600000, activeGrant: grant, pendingConsent: null, stopAvailable: true, reason: null,
};
const capture = {
  artifactId: 'capture-1', target, timestampMs: 1, frameDimensions: { width: 1, height: 1 }, sourceOwner: 'thread-1',
  captureScope: { kind: 'TAB', region: null }, artifactRef: 'control-captures/thread-1/capture-1.png', sha256: 'a'.repeat(64), mimeType: 'image/png',
};

it('accepts canonical bounded control consent responses', () => {
  expect(controlSurfaceResponseSchema.parse({ seq: 1, control })).toMatchObject({ control: { state: 'active' } });
  expect(controlTargetsResponseSchema.parse({ seq: 1, candidates: [{ target, title: 'Tab' }], control })).toMatchObject({ candidates: [{ title: 'Tab' }] });
  expect(controlCaptureResponseSchema.parse({ seq: 1, capture, artifactRef: capture.artifactRef })).toMatchObject({ capture: { artifactId: 'capture-1' } });
});

it('rejects malformed or foreign control consent response evidence', () => {
  expect(controlSurfaceResponseSchema.safeParse({ seq: 1, control: { ...control, activeGrant: { ...grant, executablePath: 'C:/private/host.exe' } } }).success).toBe(false);
  expect(controlTargetsResponseSchema.safeParse({ seq: 1, candidates: [{ target, title: 'Tab', processPath: 'C:/private/app.exe' }], control }).success).toBe(false);
  expect(controlCaptureResponseSchema.safeParse({ seq: 1, capture: { ...capture, sha256: 'not-a-digest' }, artifactRef: capture.artifactRef }).success).toBe(false);
  expect(controlCaptureResponseSchema.safeParse({ seq: 1, capture, artifactRef: capture.artifactRef, hostPath: 'C:/private' }).success).toBe(false);
});

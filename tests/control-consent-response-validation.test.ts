import { expect, it } from 'vitest';
import {
  CONTROL_ACTION_PARAMETERS_MAX_BYTES,
  CONTROL_ALLOWED_ORIGINS_MAX,
  consentRequestV1Schema,
  controlActionV1Schema,
  controlCaptureResponseSchema,
  controlDriverManifestV1Schema,
  controlSurfaceResponseSchema,
  controlTargetsResponseSchema,
  interactiveGrantV1Schema,
} from '../packages/contracts/interactive-control.ts';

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

const action = {
  actionId: 'action-1', grantId: grant.grantId, target, action: 'TYPE', redactedParameters: { text: 'hello' },
  preObservationRef: 'observation-before', postObservationRef: 'observation-after', effectReceipt: 'gen-v1-browser:action-1',
};
const consent = {
  consentId: 'consent-1', owner, mode: 'CONSENTED_EXISTING_TAB', requestedObserve: true,
  requestedOperations: ['CLICK', 'TYPE'], allowedOrigins: ['https://approved.example'], state: 'PENDING', reason: null,
  createdAtMs: 1, resolvedAtMs: null,
};
const digest = 'b'.repeat(64);
const manifest = {
  driverId: 'driver-1', artifact: '/host/control-bridge.node', artifactSha256: digest,
  adapterModule: '/host/app.asar', adapterModuleSha256: digest, apiProtocols: ['browser-tab', 'native-window'],
  backendProofRef: 'electron/test', targetIdentityFormat: 'gen-v1.control-target.v1',
  captureBounds: { maxWidth: 8192, maxHeight: 8192, maxBytes: 33_554_432 }, stopRoute: 'HOST_CANCEL',
};

it('accepts canonical bounded identities, operations, origins and typed input evidence', () => {
  const unicodeIdentity = '€'.repeat(341);
  expect(interactiveGrantV1Schema.safeParse({
    ...grant,
    target: { ...target, creationIdentity: unicodeIdentity },
    permittedOperations: ['CLICK', 'TYPE', 'KEYPRESS', 'UPLOAD', 'DOWNLOAD', 'NAVIGATE'],
    allowedOrigins: Array.from({ length: CONTROL_ALLOWED_ORIGINS_MAX }, (_, index) => `https://origin-${index}.example`),
  }).success).toBe(true);
  expect(controlTargetsResponseSchema.safeParse({ seq: 1, candidates: [{ target, title: '' }], control }).success).toBe(true);
  expect(controlActionV1Schema.safeParse({ ...action, redactedParameters: { text: '\u0001'.repeat(2000) } }).success).toBe(true);
  expect(controlDriverManifestV1Schema.safeParse(manifest).success).toBe(true);
});

it('rejects overlong interactive-control identities, origins, receipts and parameter bytes', () => {
  expect(interactiveGrantV1Schema.safeParse({ ...grant, target: { ...target, creationIdentity: '€'.repeat(342) } }).success).toBe(false);
  expect(interactiveGrantV1Schema.safeParse({ ...grant, target: { ...target, origin: `https://${'a'.repeat(2048)}` } }).success).toBe(false);
  expect(interactiveGrantV1Schema.safeParse({ ...grant, allowedOrigins: Array.from({ length: CONTROL_ALLOWED_ORIGINS_MAX + 1 }, (_, index) => `https://origin-${index}.example`) }).success).toBe(false);
  expect(controlActionV1Schema.safeParse({ ...action, effectReceipt: 'r'.repeat(1025) }).success).toBe(false);
  expect(controlActionV1Schema.safeParse({ ...action, preObservationRef: 'o'.repeat(1025) }).success).toBe(false);
  expect(controlActionV1Schema.safeParse({ ...action, redactedParameters: { text: 'x'.repeat(CONTROL_ACTION_PARAMETERS_MAX_BYTES) } }).success).toBe(false);
});

it('rejects duplicate-overflow enum lists, unsafe times and unbounded capture claims', () => {
  expect(interactiveGrantV1Schema.safeParse({ ...grant, permittedOperations: Array(7).fill('CLICK') }).success).toBe(false);
  expect(interactiveGrantV1Schema.safeParse({ ...grant, issuedAtMs: -1 }).success).toBe(false);
  expect(interactiveGrantV1Schema.safeParse({ ...grant, revocationGeneration: Number.MAX_SAFE_INTEGER + 1 }).success).toBe(false);
  expect(consentRequestV1Schema.safeParse({ ...consent, requestedOperations: Array(7).fill('TYPE') }).success).toBe(false);
  expect(consentRequestV1Schema.safeParse({ ...consent, reason: 'x'.repeat(1025) }).success).toBe(false);
  expect(controlDriverManifestV1Schema.safeParse({ ...manifest, apiProtocols: ['browser-tab', 'browser-tab', 'native-window'] }).success).toBe(false);
  expect(controlDriverManifestV1Schema.safeParse({ ...manifest, captureBounds: { ...manifest.captureBounds, maxWidth: 8192.5 } }).success).toBe(false);
  expect(controlDriverManifestV1Schema.safeParse({ ...manifest, captureBounds: { ...manifest.captureBounds, maxBytes: 33_554_433 } }).success).toBe(false);
  expect(controlCaptureResponseSchema.safeParse({ seq: 1, capture: { ...capture, frameDimensions: { width: 8192, height: 8192 } }, artifactRef: capture.artifactRef }).success).toBe(true);
  expect(controlCaptureResponseSchema.safeParse({ seq: 1, capture: { ...capture, frameDimensions: { width: 8193, height: 8192 } }, artifactRef: capture.artifactRef }).success).toBe(false);
  expect(controlCaptureResponseSchema.safeParse({ seq: 1, capture: { ...capture, frameDimensions: { width: 8192, height: 8193 } }, artifactRef: capture.artifactRef }).success).toBe(false);
  expect(controlSurfaceResponseSchema.safeParse({ seq: 1, control: { ...control, expiryMs: -1 } }).success).toBe(false);
  expect(controlSurfaceResponseSchema.safeParse({ seq: 1, control: { ...control, expiryMs: Number.MAX_SAFE_INTEGER + 1 } }).success).toBe(false);
  expect(controlSurfaceResponseSchema.safeParse({ seq: 1, control: { ...control, expiryMs: null } }).success).toBe(true);
});

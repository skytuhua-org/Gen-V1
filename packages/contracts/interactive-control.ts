import { z } from 'zod';
import { Sha256Hex } from './hashing.ts';
import { toolOwnerSchema } from './tool-effects.ts';
import { serializedJsonBytes, utf8ByteLength } from './json-evidence.ts';

/** M16 consented browser and desktop actions — contract layer.
 * A grant authorizes exactly one user-selected target for at most 10 minutes.
 * Capture permission and interact permission are independent: a screenshot is
 * private task data, never authority to act. No approved driver exists yet, so
 * every live path fails closed with DRIVER_UNAVAILABLE before any OS or
 * browser call. Fixture evidence stays CORE only and can never satisfy a
 * platform proof. */

export const CONTROL_GRANT_TTL_MS = 600_000;
export const CONTROL_MIN_DISPATCH_INTERVAL_MS = 200;
export const CONTROL_QUEUE_CAP = 16;
export const CONTROL_MAX_OBSERVATION_AGE_MS = 2_000;
/** Serialized input-parameter evidence stays below the action endpoint's
 * 16 KiB body budget, including the canonical 2,000-character typed-text
 * payload even when every character requires a JSON escape. */
export const CONTROL_ACTION_PARAMETERS_MAX_BYTES = 12 * 1024;
export const CONTROL_ALLOWED_ORIGINS_MAX = 32;

const CONTROL_EVIDENCE_TEXT_MAX_BYTES = 1024;
const CONTROL_ORIGIN_TEXT_MAX_BYTES = 2048;
const CONTROL_CAPTURE_MAX_BYTES = 33_554_432;
const CONTROL_CAPTURE_DIMENSION_MAX = 8192;

const boundedString = (maxBytes: number) => z.string().max(maxBytes)
  .refine(value => utf8ByteLength(value) <= maxBytes, `Must be at most ${maxBytes} UTF-8 bytes`);
const boundedText = (maxBytes: number) => z.string().min(1).max(maxBytes)
  .refine(value => utf8ByteLength(value) <= maxBytes, `Must be at most ${maxBytes} UTF-8 bytes`);
const evidenceText = boundedText(CONTROL_EVIDENCE_TEXT_MAX_BYTES);
const displayText = boundedString(CONTROL_EVIDENCE_TEXT_MAX_BYTES);
const pathText = boundedText(4096);
const originText = boundedText(CONTROL_ORIGIN_TEXT_MAX_BYTES);
const timestampMs = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const sha256 = Sha256Hex;

/** D01/S01: three separately named modes. Only the first may reuse M06 QA
 * defaults; an existing session never inherits access from a visible
 * screenshot. */
export const CONTROL_TARGET_CANDIDATES_MAX = 32;

export const controlModeSchema = z.enum(['FRESH_VERIFICATION_BROWSER', 'CONSENTED_EXISTING_TAB', 'SELECTED_DESKTOP_APPLICATION']);
export type ControlMode = z.infer<typeof controlModeSchema>;

const controlTargetKindSchema = z.enum(['APPLICATION', 'BROWSER_TAB']);

/** Interact operations. CAPTURE is deliberately absent: observation is a
 * separate permission from input (D03). */
const controlInteractOperationSchema = z.enum(['CLICK', 'TYPE', 'KEYPRESS', 'UPLOAD', 'DOWNLOAD', 'NAVIGATE']);
export type ControlInteractOperation = z.infer<typeof controlInteractOperationSchema>;

const controlActionKindSchema = z.enum(['CAPTURE', 'CLICK', 'TYPE', 'KEYPRESS', 'UPLOAD', 'DOWNLOAD', 'NAVIGATE']);
export type ControlActionKind = z.infer<typeof controlActionKindSchema>;

const controlApiProtocolSchema = z.enum(['browser-tab', 'native-window']);

const controlGeometryV1Schema = z.strictObject({
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
  dpiScale: z.number().positive(),
});

/** Exact selected target identity. `creationIdentity` is a non-reused
 * process/session creation identity issued by the approved driver (a browser
 * target/session id or an OS creation token). A title, PID or screen
 * coordinate is display metadata and can never authorize an action (C01). */
export const controlTargetIdentityV1Schema = z.strictObject({
  kind: controlTargetKindSchema,
  creationIdentity: evidenceText,
  sessionIdentity: evidenceText,
  origin: originText.nullable(),
});
export type ControlTargetIdentityV1 = z.infer<typeof controlTargetIdentityV1Schema>;

/** Minimal display metadata for the approved target picker (S02). Never used
 * for authorization and never enumerates unrelated windows or profiles. */
export const controlTargetCandidateV1Schema = z.strictObject({
  target: controlTargetIdentityV1Schema,
  // Display metadata can reflect an arbitrarily long page/window title. It is
  // never authority, so this schema does not invent a fidelity limit.
  title: z.string().nullable(),
});
export type ControlTargetCandidateV1 = z.infer<typeof controlTargetCandidateV1Schema>;

/** C01: the consent grant. Fixed expiry is 10 minutes with no automatic
 * extension. `revocationGeneration` is bumped by user Stop and by target
 * invalidation before queued actions are cancelled (S04/D06). */
export const interactiveGrantV1Schema = z.strictObject({
  grantId: evidenceText,
  owner: toolOwnerSchema,
  deviceIdentity: z.strictObject({ deviceId: evidenceText, sessionId: evidenceText }),
  mode: controlModeSchema,
  target: controlTargetIdentityV1Schema,
  permittedOperations: z.array(controlInteractOperationSchema).max(controlInteractOperationSchema.options.length),
  allowedOrigins: z.array(originText).max(CONTROL_ALLOWED_ORIGINS_MAX),
  capturePermission: z.boolean(),
  issuedAtMs: timestampMs,
  expiresAtMs: timestampMs,
  revocationGeneration: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
export type InteractiveGrantV1 = z.infer<typeof interactiveGrantV1Schema>;

/** A fresh observation bound to the recorded target geometry and DPI. An
 * observation older than CONTROL_MAX_OBSERVATION_AGE_MS, or whose geometry,
 * DPI or target identity no longer matches, invalidates queued input — a new
 * observation is requested instead of rescaling an old click (S06/D04). */
export const targetObservationV1Schema = z.strictObject({
  observationId: evidenceText,
  target: controlTargetIdentityV1Schema,
  geometry: controlGeometryV1Schema,
  observedAtMs: timestampMs,
});
export type TargetObservationV1 = z.infer<typeof targetObservationV1Schema>;

/** C02: a queued control action. Coordinates may be redacted; the parameters
 * stored here are never the authority — dispatch revalidates the current
 * grant, generation and observation. */
export const controlActionV1Schema = z.strictObject({
  actionId: evidenceText,
  grantId: evidenceText,
  target: controlTargetIdentityV1Schema,
  action: controlActionKindSchema,
  redactedParameters: z.record(z.string(), z.unknown()).refine(value => {
    const bytes = serializedJsonBytes(value);
    return bytes !== null && bytes <= CONTROL_ACTION_PARAMETERS_MAX_BYTES;
  }, 'Redacted parameters must be exact bounded JSON data'),
  preObservationRef: evidenceText.nullable(),
  postObservationRef: evidenceText.nullable(),
  effectReceipt: evidenceText.nullable(),
});
export type ControlActionV1 = z.infer<typeof controlActionV1Schema>;

/** Typed input is exact bounded text. The host never coerces malformed or
 * object-shaped TYPE parameters into driver input. */
export const controlTypeParametersV1Schema = z.strictObject({
  text: z.string().min(1).max(2000),
});

/** C03: a user-scoped capture artifact. No automatic password detection or
 * complete redaction is guaranteed in this version; visible content may
 * include private data (S05). */
const captureScopeV1Schema = z.strictObject({
  kind: z.enum(['WINDOW', 'TAB', 'REGION']),
  region: controlGeometryV1Schema.nullable(),
});

export const captureV1Schema = z.strictObject({
  artifactId: evidenceText,
  target: controlTargetIdentityV1Schema,
  timestampMs,
  frameDimensions: z.strictObject({ width: z.number().int().positive().max(CONTROL_CAPTURE_DIMENSION_MAX), height: z.number().int().positive().max(CONTROL_CAPTURE_DIMENSION_MAX) }),
  sourceOwner: evidenceText,
  captureScope: captureScopeV1Schema,
});

/** D02: approved driver registration. A driver must name one immutable
 * executable/package digest, its API protocol, backend/profile proof, the
 * physical target identity format, capture bounds, an input-cancellation
 * operation and a tested stop route. Zero or ambiguous registrations produce
 * DRIVER_UNAVAILABLE — never an implementer's choice. */
export const controlDriverRegistrationV1Schema = z.strictObject({
  driverId: evidenceText,
  packageDigest: sha256,
  apiProtocol: evidenceText,
  backendProofRef: evidenceText,
  targetIdentityFormat: evidenceText,
  captureBounds: z.strictObject({
    maxWidth: z.number().int().positive().max(CONTROL_CAPTURE_DIMENSION_MAX),
    maxHeight: z.number().int().positive().max(CONTROL_CAPTURE_DIMENSION_MAX),
    maxBytes: z.number().int().positive().max(CONTROL_CAPTURE_MAX_BYTES),
  }),
  supportsInputCancellation: z.literal(true),
  stopRoute: z.enum(['DRIVER_STOP', 'KEYBOARD', 'HOST_CANCEL']),
});
export type ControlDriverRegistrationV1 = z.infer<typeof controlDriverRegistrationV1Schema>;

/** Build manifest shipped beside the first-party control bridge artifact.
 * The manifest binds the exact built binary: `packageDigest` is the SHA-256
 * of the immutable artifact named by `artifact`, and `backendProofRef`
 * identifies which backend/profile produced it (D02). The manifest itself is
 * data — the host recomputes the artifact digest before registering, so a
 * stale or edited manifest cannot qualify a different binary. */
export const controlDriverManifestV1Schema = z.strictObject({
  driverId: evidenceText,
  artifact: pathText,
  artifactSha256: sha256,
  adapterModule: pathText.nullable(),
  adapterModuleSha256: sha256.nullable(),
  apiProtocols: z.array(controlApiProtocolSchema).min(1).max(controlApiProtocolSchema.options.length),
  backendProofRef: evidenceText,
  targetIdentityFormat: evidenceText,
  captureBounds: controlDriverRegistrationV1Schema.shape.captureBounds,
  stopRoute: controlDriverRegistrationV1Schema.shape.stopRoute,
});

/** Stored capture record (store kind 'controlCapture'). Extends CaptureV1
 * with the host-owned artifact location and content digest; the image bytes
 * live only under the host artifact root and never leave it (S05/S08). */
export const storedCaptureV1Schema = captureV1Schema.extend({
  artifactRef: evidenceText,
  sha256: sha256,
  mimeType: z.literal('image/png'),
});
export type StoredCaptureV1 = z.infer<typeof storedCaptureV1Schema>;

/** D05/S07: host-classified effect risk for a control action. CAPTURE is
 * observation, admitted by the separate capture permission. CLICK and
 * KEYPRESS are consent-admitted input. TYPE is consent-admitted only when its
 * parameters carry no credential material — credentials go through the
 * existing secure human handoff, never a model-visible value (S07).
 * UPLOAD/DOWNLOAD/NAVIGATE are consequential and retain the existing
 * exact-approval flow (U03). Anything not explicitly classified denies —
 * effect risk is never inferred harmless from page or model text (D05). */
export type ControlActionClassification = 'CONSENTED' | 'REQUIRE_APPROVAL' | 'DENY';

export const CREDENTIAL_PARAMETER = /pass|secret|credential|token|pin|otp|2fa|cvv|card/i;
export function classifyControlAction(action: ControlActionKind, redactedParameters: Record<string, unknown>): ControlActionClassification {
  if (action === 'CAPTURE' || action === 'CLICK' || action === 'KEYPRESS') return 'CONSENTED';
  if (action === 'TYPE') {
    for (const key of Object.keys(redactedParameters)) if (CREDENTIAL_PARAMETER.test(key)) return 'DENY';
    if (!controlTypeParametersV1Schema.safeParse(redactedParameters).success) return 'DENY';
    const text = redactedParameters.text;
    if (typeof text !== 'string' || CREDENTIAL_PARAMETER.test(text)) return 'DENY';
    return 'CONSENTED';
  }
  if (action === 'UPLOAD' || action === 'DOWNLOAD' || action === 'NAVIGATE') return 'REQUIRE_APPROVAL';
  return 'DENY';
}

/** Consent request record (store kind 'controlConsent'). A pending request is
 * what makes the disabled capability presentation visible; it grants nothing
 * by itself. */
const consentRequestStateSchema = z.enum(['PENDING', 'GRANTED', 'DENIED', 'UNAVAILABLE', 'EXPIRED']);

export const consentRequestV1Schema = z.strictObject({
  consentId: evidenceText,
  owner: toolOwnerSchema,
  mode: controlModeSchema,
  requestedObserve: z.boolean(),
  requestedOperations: z.array(controlInteractOperationSchema).max(controlInteractOperationSchema.options.length),
  allowedOrigins: z.array(originText).max(CONTROL_ALLOWED_ORIGINS_MAX),
  state: consentRequestStateSchema,
  reason: displayText.nullable(),
  createdAtMs: timestampMs,
  resolvedAtMs: timestampMs.nullable(),
});
export type ConsentRequestV1 = z.infer<typeof consentRequestV1Schema>;

/** G: the capability surface the UI binds to. `state` keeps disabled,
 * consent-pending and active presentations distinct; 'unavailable' means no
 * live control is active and names the current capability reason. */
export const controlSurfaceModelV1Schema = z.strictObject({
  state: z.enum(['unavailable', 'consent', 'active']),
  liveControlActive: z.boolean(),
  modes: z.array(z.strictObject({ mode: controlModeSchema, available: z.boolean(), reason: displayText.nullable() })).max(controlModeSchema.options.length),
  permissions: z.strictObject({ observe: z.boolean(), interact: z.boolean() }),
  expiryMs: timestampMs.nullable(),
  activeGrant: interactiveGrantV1Schema.nullable(),
  pendingConsent: consentRequestV1Schema.nullable(),
  stopAvailable: z.boolean(),
  reason: displayText.nullable(),
});
export type ControlSurfaceModelV1 = z.infer<typeof controlSurfaceModelV1Schema>;

const responseSeq = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const controlSurfaceResponseSchema = z.strictObject({ seq: responseSeq, control: controlSurfaceModelV1Schema });
export const controlTargetsResponseSchema = z.strictObject({
  seq: responseSeq,
  candidates: z.array(controlTargetCandidateV1Schema).max(CONTROL_TARGET_CANDIDATES_MAX),
  control: controlSurfaceModelV1Schema,
});
export const controlCaptureResponseSchema = z.strictObject({
  seq: responseSeq,
  capture: storedCaptureV1Schema,
  artifactRef: evidenceText,
});
export const controlCommandResultSchema = z.strictObject({ control: controlSurfaceModelV1Schema });

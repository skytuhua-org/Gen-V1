import { z } from 'zod';
import { Sha256Hex } from './hashing.ts';

/** M17 paired clients and bounded read synchronization — contract layer.
 * A device grant authorizes read-only synchronization of the host's public
 * task/evidence projections for approved projects. The host stays the only
 * Store writer and permission authority; pairing metadata, a presented code
 * or an old URL never authorizes access. The first deployment exposes
 * VIEW_TASKS only: VIEW_EVIDENCE needs separate explicit consent and
 * SUBMIT_INPUT is reserved, denied and default-off until its independent
 * M09/M02 integration tests pass. Remote transport requires explicit
 * configured TLS plus client authentication — absent that configuration no
 * listener exists and there is no insecure fallback. */

const nonEmpty = z.string().min(1);
const boundedId = nonEmpty.max(200);
const isoDate = z.string().datetime();
const safePositiveInteger = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const safeNonnegativeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const PAIRING_CHALLENGE_BYTES = 32;
export const PAIRING_CHALLENGE_TTL_MS = 600_000;
export const PAIRING_MAX_FAILED_ATTEMPTS = 5;
export const PAIRING_FAILED_ATTEMPT_WINDOW_MS = 60_000;
export const PAIRING_MAX_PENDING = 100;
export const DEVICE_TOKEN_BYTES = 32;
export const DEVICE_GRANT_TTL_MS = 180 * 24 * 60 * 60 * 1000;
export const SYNC_PAGE_MAX_EVENTS = 1_000;
export const SYNC_PAGE_MAX_BYTES = 1024 * 1024;
export const SYNC_CURSOR_SCHEMA_VERSION = 1;
/** Conservative wire bound; the largest canonical v1 signed cursor is below 700 characters. */
export const SYNC_CURSOR_MAX_CHARS = 1024;

/** The pseudo project scope for tasks that belong to no workspace project.
 * An approvedProjects entry may name it explicitly; it is never implied. */
export const PERSONAL_PROJECT_SCOPE = 'personal';

/** C01/D03: allowed device scope names. SUBMIT_INPUT is reserved and denied
 * in this phase; it is listed so a recorded request is honest, never so it
 * can be exercised. */
export const deviceScopeSchema = z.enum(['VIEW_TASKS', 'VIEW_EVIDENCE', 'SUBMIT_INPUT']);
export type DeviceScope = z.infer<typeof deviceScopeSchema>;

/** Claimed device identity. Display metadata only: a fingerprint is shown to
 * the approving user, never treated as hardware attestation (C01). */
export const deviceIdentityV1Schema = z.strictObject({
  deviceId: nonEmpty.max(200),
  label: z.string().max(160).nullable(),
  fingerprint: z.string().max(200).nullable(),
});
export type DeviceIdentityV1 = z.infer<typeof deviceIdentityV1Schema>;

/** C03: the host-protected pairing request. `verifier` is SHA-256 over the
 * one-time challenge — the challenge bytes themselves are returned once to
 * the issuer and never persisted. A presented code is not sufficient without
 * authenticated approval on the controlling host. */
const pairingRequestStateSchema = z.enum(['ISSUED', 'PENDING_APPROVAL', 'CONSUMED', 'DENIED', 'EXPIRED']);
const syncProjectListSchema = z.array(boundedId).max(1000);

export const pairingRequestV1Schema = z.strictObject({
  pairingId: boundedId,
  verifier: Sha256Hex,
  deviceIdentity: deviceIdentityV1Schema.nullable(),
  requestedScopes: z.array(deviceScopeSchema).max(3),
  requestedProjects: syncProjectListSchema,
  state: pairingRequestStateSchema,
  createdAt: isoDate,
  expiresAt: isoDate,
  claimedAt: isoDate.nullable(),
  consumedAt: isoDate.nullable(),
});
export type PairingRequestV1 = z.infer<typeof pairingRequestV1Schema>;

/** C01: the device grant. `userBinding` records the authenticated host
 * session identity that approved pairing; `approverSessionDigest` binds the
 * grant to the approving session without retaining the session token.
 * `grantGeneration` is bumped on revocation so previously issued cursors and
 * sessions die with the old generation. `deviceTokenDigest` is SHA-256 over
 * the bearer credential; the token bytes leave the host only in the single
 * confirmation response. */
export const deviceGrantV1Schema = z.strictObject({
  grantId: boundedId,
  deviceId: boundedId,
  deviceIdentity: deviceIdentityV1Schema,
  userBinding: nonEmpty.max(200),
  approverSessionDigest: Sha256Hex,
  scopes: z.array(deviceScopeSchema).min(1).max(3),
  approvedProjects: syncProjectListSchema,
  issuedAt: isoDate,
  expiresAt: isoDate.nullable(),
  revokedAt: isoDate.nullable(),
  grantGeneration: safePositiveInteger,
  deviceTokenDigest: Sha256Hex,
  lastSeenAt: isoDate.nullable(),
});
export type DeviceGrantV1 = z.infer<typeof deviceGrantV1Schema>;

/** Host management-surface read model. It intentionally omits verifier,
 * device-token digest, user binding and approver session digest while retaining
 * disclosure-safe fingerprint/scope state. */
export const deviceSurfaceRowSchema = z.strictObject({
  grantId: nonEmpty.max(200),
  deviceId: nonEmpty.max(200),
  label: z.string().max(160).nullable(),
  fingerprint: z.string().max(200).nullable(),
  scopes: z.array(deviceScopeSchema).min(1).max(3),
  approvedProjects: syncProjectListSchema,
  issuedAt: isoDate,
  expiresAt: isoDate.nullable(),
  revokedAt: isoDate.nullable(),
  lastSeenAt: isoDate.nullable(),
  grantGeneration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  state: z.enum(['active', 'expired', 'revoked']),
});
export type DeviceSurfaceRow = z.infer<typeof deviceSurfaceRowSchema>;
export const deviceSurfacePendingSchema = z.strictObject({
  pairingId: nonEmpty.max(200),
  deviceIdentity: deviceIdentityV1Schema.nullable(),
  requestedScopes: z.array(deviceScopeSchema).max(3),
  requestedProjects: syncProjectListSchema,
  claimedAt: isoDate.nullable(),
  expiresAt: isoDate,
});
export type DeviceSurfacePending = z.infer<typeof deviceSurfacePendingSchema>;
export const deviceSurfaceSchema = z.strictObject({
  devices: z.array(deviceSurfaceRowSchema).max(1000),
  pending: z.array(deviceSurfacePendingSchema).max(PAIRING_MAX_PENDING),
  readOnly: z.literal(true),
  submitInputAvailable: z.boolean(),
});
export type DeviceSurface = z.infer<typeof deviceSurfaceSchema>;
export const devicePairingChallengeResponseSchema = z.strictObject({
  pairingId: nonEmpty.max(200),
  challenge: z.string().length(PAIRING_CHALLENGE_BYTES * 2).regex(/^[0-9a-f]+$/),
  expiresAt: isoDate,
});
export type DevicePairingChallengeResponse = z.infer<typeof devicePairingChallengeResponseSchema>;

/** C02: the signed sync cursor payload. `owner` is the grant identity the
 * cursor was issued under; `filterDigest` commits the exact scope/project
 * filter; `snapshotUpperSeq` is the immutable upper source sequence of this
 * snapshot cut and `afterSeq` the last scanned source sequence inside it. */
export const syncCursorV1Schema = z.strictObject({
  owner: boundedId,
  deviceGrantGeneration: safePositiveInteger,
  filterDigest: Sha256Hex,
  schemaVersion: safePositiveInteger,
  snapshotUpperSeq: safeNonnegativeInteger,
  afterSeq: safeNonnegativeInteger,
  keyId: z.string().regex(/^[a-f0-9]{16}$/),
});
export type SyncCursorV1 = z.infer<typeof syncCursorV1Schema>;

/** Public task projection delta. Public fields of the canonical thread only —
 * never transcript bodies, credentials or native session data (S04/S09). */
const syncTaskDeltaV1Schema = z.strictObject({
  threadId: boundedId,
  title: z.string(),
  status: nonEmpty,
  epoch: safeNonnegativeInteger,
  projectId: boundedId.nullable(),
  projectName: z.string().nullable(),
  kind: nonEmpty.nullable(),
  updatedAt: isoDate,
});
export type SyncTaskDeltaV1 = z.infer<typeof syncTaskDeltaV1Schema>;

/** Public evidence projection delta: artifact summaries for a thread, never
 * artifact bytes or private logs. */
const syncEvidenceDeltaV1Schema = z.strictObject({
  artifactId: boundedId,
  threadId: boundedId,
  title: z.string(),
  kind: nonEmpty,
  revision: safePositiveInteger,
  lifecycle: nonEmpty,
  updatedAt: isoDate,
});
export type SyncEvidenceDeltaV1 = z.infer<typeof syncEvidenceDeltaV1Schema>;

/** One ordered public projection delta inside a bounded page. `seq` is the
 * source sequence that caused the emission; gaps mean excluded records, not
 * missing ones. */
const syncDeltaV1Schema = z.strictObject({
  seq: safeNonnegativeInteger,
  threadId: boundedId,
  kind: z.enum(['task', 'evidence']),
  task: syncTaskDeltaV1Schema.nullable(),
  evidence: z.array(syncEvidenceDeltaV1Schema).nullable(),
});
export type SyncDeltaV1 = z.infer<typeof syncDeltaV1Schema>;

/** A bounded read page. `complete` means afterSeq reached snapshotUpperSeq;
 * `sourceTimestamp` is the host time of the snapshot cut for the remote
 * view's source display (U02). */
export const syncPageV1Schema = z.strictObject({
  authority: z.literal('personal'),
  deltas: z.array(syncDeltaV1Schema).max(SYNC_PAGE_MAX_EVENTS),
  nextCursor: z.string().max(SYNC_CURSOR_MAX_CHARS).nullable(),
  complete: z.boolean(),
  snapshotUpperSeq: safeNonnegativeInteger,
  afterSeq: safeNonnegativeInteger,
  sourceTimestamp: isoDate,
});
export type SyncPageV1 = z.infer<typeof syncPageV1Schema>;

const remoteInputIdSchema = z.string().uuid();

/** S08/T04: remote input admission wire contract. `inputId` is the exact
 * idempotent host-command ID across retries; the device never receives a
 * broad approval or ambient control authority. Source selections stay outside
 * this first remote-input surface. */
export const remoteInputSubmitV1Schema = z.strictObject({
  inputId: remoteInputIdSchema,
  threadId: nonEmpty.max(200),
  content: z.string().min(1).max(64 * 1024),
  modelId: nonEmpty.max(300),
  thinkingLevel: z.string().max(100).nullable().optional(),
  sendMode: z.enum(['NOW', 'AFTER_CURRENT']).optional(),
});
export type RemoteInputSubmitV1 = z.infer<typeof remoteInputSubmitV1Schema>;

/** S08: exact prepared-operation approval. The immutable operation ID and
 * revision are the whole approval; possession of this route never approves an
 * unrelated operation. */
export const remoteOperationApprovalV1Schema = z.strictObject({
  inputId: remoteInputIdSchema,
  threadId: nonEmpty.max(200),
  operationId: nonEmpty.max(200),
  revision: safePositiveInteger,
});
export type RemoteOperationApprovalV1 = z.infer<typeof remoteOperationApprovalV1Schema>;

/** S01/D07: explicit remote transport configuration. Every field is supplied
 * by deployment configuration; nothing is invented and no default listener
 * exists. `clientAuth` requires a presented device credential. */
export const remoteTransportConfigV1Schema = z.strictObject({
  host: nonEmpty,
  port: z.number().int().min(1).max(65535),
  tls: z.strictObject({ certPath: nonEmpty, keyPath: nonEmpty }),
  clientAuth: z.literal(true),
});

/** U02/S07: remote view status. OFFLINE means the host is unavailable or the
 * transport is unauthenticated; RESYNCING means a verified gap is being
 * repaired — never an apparently current dashboard (U03). STALE means the
 * last accepted cut is older than the freshness bound. */
const remoteViewStatusSchema = z.enum(['OFFLINE', 'RESYNCING', 'SYNCED', 'STALE']);
export type RemoteViewStatus = z.infer<typeof remoteViewStatusSchema>;

/** Typed pairing/sync failure codes surfaced to callers (D02 denies without
 * disclosing pending records). */
export const PAIRING_DENIED = 'PAIRING_DENIED';
export const PAIRING_EXPIRED = 'PAIRING_EXPIRED';
export const PAIRING_CONSUMED = 'PAIRING_CONSUMED';
export const PAIRING_SCOPE_CHANGED = 'PAIRING_SCOPE_CHANGED';
export const PAIRING_RATE_LIMITED = 'PAIRING_RATE_LIMITED';
export const DEVICE_GRANT_REVOKED = 'DEVICE_GRANT_REVOKED';
export const REMOTE_INPUT_DISABLED = 'REMOTE_INPUT_DISABLED';
export const REMOTE_TRANSPORT_DISABLED = 'REMOTE_TRANSPORT_DISABLED';
export const CURSOR_KEY_UNAVAILABLE = 'CURSOR_KEY_UNAVAILABLE';

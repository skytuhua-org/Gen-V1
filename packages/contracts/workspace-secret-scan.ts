import { z } from 'zod';
import { Sha256Hex } from './hashing.ts';

// Secret-scan contracts (issue #1331, plan r1 §4). Patterns copied from
// workspace-action-outcomes.ts: bounded identifiers, oid/revision regexes and
// the unicode refinement. Nothing here ever carries raw secret material —
// only masked previews and HMAC fingerprints.
const identifier = z.string().regex(/^[a-zA-Z0-9:_.-]{1,200}$/);
const revision = Sha256Hex,
  oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const unicode = (value: string) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(new TextEncoder().encode(value)) === value;
const bounded = (max: number) => z.string().max(max).refine((value) => !value.includes('\0') && unicode(value));

export const secretFindingV1Schema = z.strictObject({
  id: z.string().min(1).max(64),
  ruleId: z.string().min(1).max(64),
  ruleLabel: z.string().min(1).max(120),
  confidence: z.enum(['high', 'medium']),
  path: bounded(1024),
  line: z.number().int().positive().max(100000000),
  preview: z.string().max(32),
  fingerprint: z.string().regex(/^[0-9a-f]{32}$/),
  commit: z.strictObject({ sha: z.string().regex(/^[a-f0-9]{40}$/), subject: z.string().max(80) }).optional(),
});

export const secretScanResultV1Schema = z.strictObject({
  version: z.literal(1),
  rulesVersion: z.literal(1),
  scope: z.enum(['commit', 'push']),
  findings: z.array(secretFindingV1Schema).max(500),
  skipped: z.array(z.strictObject({ path: bounded(1024), reason: z.enum(['binary', 'not-utf8', 'too-large']) })).max(500),
  incomplete: z.union([
    z.literal(false),
    z.strictObject({ reasons: z.array(z.enum(['file-cap', 'total-cap', 'commit-cap', 'unreadable', 'long-line-truncated'])).min(1).max(8) }),
  ]),
});

export const secretScanPreflightRequestSchema = z.strictObject({
  threadId: identifier,
  scope: z.enum(['commit', 'push']),
  revision: revision.optional(),
  head: oid.optional(),
});

export const secretScanPreflightResponseSchema = z.strictObject({
  scanId: identifier.nullable(),
  result: secretScanResultV1Schema,
});

export const secretApprovalRequestSchema = z.strictObject({
  threadId: identifier,
  scanId: identifier,
  fingerprints: z.array(z.string().regex(/^[0-9a-f]{32}$/)).max(500),
  acknowledgedHigh: z.boolean(),
});

export const secretApprovalResponseSchema = z.strictObject({
  approvalId: identifier,
  expiresAt: z.string(),
});

export interface SecretScanErrorDetails {
  scanId: string | null;
  result: z.infer<typeof secretScanResultV1Schema>;
}

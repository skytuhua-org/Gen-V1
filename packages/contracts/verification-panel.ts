import {z} from 'zod';
import {rootRelativePathSchema,sha256HexSchema} from './execution-profile.ts';

const boundedText=(maximum:number)=>z.string().min(1).max(maximum);
const timestamp=z.string().datetime();
const sha1=z.string().regex(/^[a-f0-9]{40}$/);
const freshnessSchema=z.enum(['CURRENT','STALE','INDETERMINATE']);
const verificationPhaseSchema=z.enum(['BOOTSTRAP','BUILD','TEST','START','READINESS','BROWSER','TEARDOWN']);
const verificationCheckOutcomeSchema=z.enum(['PASS','FAIL','BLOCKED','CANCELLED','UNKNOWN','UNVERIFIED']);
const observationKindSchema=z.enum(['process','readiness','browser','visual','cleanup','review-advisory']);
const verificationRepairStopSchema=z.enum(['PASSED','UNCHANGED_FAILURE','BUDGET','REVOKED','CONFLICT','BLOCKED','CANCELLED']);

const verificationVisualDetailsSchema=z.strictObject({
 checklistItemId:boundedText(200),
 actionTraceId:boundedText(200),
 origin:boundedText(2048),
 viewport:z.strictObject({width:z.number().int().positive().max(32768),height:z.number().int().positive().max(32768)}),
 assertion:boundedText(2000),
 observed:boundedText(2000),
 screenshotDigest:sha256HexSchema.nullable(),
});

export const verificationCheckDetailsResponseSchema=z.strictObject({
 argv:z.array(z.string().max(4096)).max(64),
 cwdIdentity:boundedText(4096),
 codeDigest:sha256HexSchema,
 dependencyDigest:sha256HexSchema,
 recipeDigest:sha256HexSchema,
 environmentId:boundedText(200),
 startedAt:timestamp,
 endedAt:timestamp,
 exitCode:z.number().int().nullable(),
 observationKind:observationKindSchema,
 detail:z.string().max(2000).nullable(),
 visual:verificationVisualDetailsSchema.nullable(),
});

export const verificationPanelRowSchema=z.strictObject({
 requirement:z.string().min(1).max(200),
 checkId:boundedText(200).nullable(),
 check:z.string().max(200),
 phase:verificationPhaseSchema.nullable(),
 sourceRevision:z.string().min(1).max(40),
 outcome:verificationCheckOutcomeSchema,
 freshness:freshnessSchema.nullable(),
 verifier:boundedText(200).nullable(),
 evidence:z.array(boundedText(1000)).max(64),
 missing:z.array(z.string().min(1).max(500)).max(64),
 details:verificationCheckDetailsResponseSchema.optional(),
});

const verificationWorkflowRepairSchema=z.strictObject({
 planId:boundedText(160),
 revision:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
 attempts:z.number().int().nonnegative().max(3),
 maxAttempts:z.literal(3),
 state:z.enum(['AWAITING_APPROVAL','RUNNING','READY','BLOCKED','STOPPING','STOPPED']),
 remainingTokens:z.number().int().nonnegative().max(300000),
 reservedTokens:z.number().int().nonnegative().max(900000),
 remainingMs:z.number().int().nonnegative().max(1800000),
 deadline:timestamp,
 stopped:verificationRepairStopSchema.nullable(),
 stopDetail:z.string().max(500).nullable(),
 unavailableReason:z.string().max(500).nullable(),
 canContinue:z.boolean(),
 canStop:z.boolean(),
});

export const verificationWorkflowViewSchema=z.strictObject({
 ownerKey:boundedText(200),
 executionId:boundedText(200),
 recipeId:boundedText(100),
 qa:z.boolean(),
 canRerun:z.boolean(),
 canStartRepair:z.boolean(),
 unavailableReason:z.string().max(500).nullable(),
 suggestedBudget:z.strictObject({tokens:z.number().int().min(0).max(300000),ms:z.number().int().min(1000).max(1800000)}),
 repair:verificationWorkflowRepairSchema.nullable(),
});

export const verificationFindingRowSchema=z.strictObject({
 findingId:boundedText(200),
 path:rootRelativePathSchema,
 line:z.number().int().positive().nullable(),
 blobRevision:z.string().regex(/^[a-f0-9]{12}$/),
 sourceState:z.enum(['CURRENT','STALE','UNAVAILABLE','INDETERMINATE']),
 authorizedScope:boundedText(500),
 observation:boundedText(2000),
 impact:boundedText(1000),
 status:z.enum(['OPEN','MITIGATED','ACCEPTED','FALSE_POSITIVE']),
 reproductionRecorded:z.boolean(),
 evidenceQuality:z.literal('ADVISORY'),
 updatedAt:timestamp,
});

const securityFindingViewSchema=z.strictObject({
 version:z.literal(1),
 findingId:boundedText(200),
 source:z.strictObject({path:rootRelativePathSchema,blobSha:sha1,line:z.number().int().positive().nullable()}),
 authorizedScope:boundedText(500),
 observation:boundedText(2000),
 impact:boundedText(1000),
 status:z.enum(['OPEN','MITIGATED','ACCEPTED','FALSE_POSITIVE']),
 reproduction:boundedText(2000).nullable(),
 evidenceQuality:z.enum(['ADVISORY','EXECUTED','UNVERIFIED']),
 freshness:freshnessSchema,
 scopeAuthority:z.enum(['HOST_RECORDED','UNVERIFIED']),
 executionId:boundedText(200).nullable(),
 createdAt:timestamp,
 updatedAt:timestamp,
});

export const verificationPanelModelResponseSchema=z.strictObject({
 workflow:verificationWorkflowViewSchema.nullable().optional(),
 label:z.enum(['VERIFIED','COMPLETED_UNVERIFIED','FAILED','BLOCKED']).nullable(),
 staleBanner:z.boolean(),
 summary:z.strictObject({
  verified:z.number().int().nonnegative().max(128),
  failed:z.number().int().nonnegative().max(128),
  unverified:z.number().int().nonnegative().max(128),
  blocked:z.number().int().nonnegative().max(128),
  missing:z.array(z.string().min(1).max(500)).max(8192),
 }),
 rows:z.array(verificationPanelRowSchema).max(8192),
 rowsOmitted:z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
 findings:z.strictObject({rows:z.array(verificationFindingRowSchema).max(50),omitted:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)}),
 securityFindings:z.strictObject({items:z.array(securityFindingViewSchema).max(50),truncated:z.boolean(),invalid:z.number().int().nonnegative().max(50)}).optional(),
});

export const verificationPanelResponseSchema=z.strictObject({
 seq:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
 verification:verificationPanelModelResponseSchema,
});

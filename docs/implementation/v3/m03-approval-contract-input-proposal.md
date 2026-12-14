# M03 final-evidence approval-contract input proposal

Status: **non-authorizing design proposal only**. This document approves nothing, reviews nothing, provisions no keys, changes no schema, and does not activate `security.executionProfilesV1`, `security.projectTrustV1`, or `security.secretRefsV1`.

Issue: #774. Worker: `devin-win-m03-kqei2r`. Claim: issue comment `7707626836`. Base: `main@898d4990e033fef2509def5f603665cb7eb49e88`.

## Purpose

The final M03 controller currently holds at `HOLD_CONTRACT_SHAPE` because `ImplementationEvidenceV3` is intentionally evidence-only: its `reviewerApproval` field is the literal `false`, and the schema has no place for independent-review or operator-source-lock identity. That is a correct fail-closed property, not a defect to weaken.

This proposal defines the smallest contract direction that preserves that property:

1. keep `ImplementationEvidenceV3` unchanged as falsifiable evidence;
2. add a separate, externally signed release-authorization input;
3. let a future controller verify that input cryptographically and recompute every bound value before accepting the evidence bundle;
4. keep activation as a separate explicit decision even after evidence acceptance.

No implementation is included here. The exact schema, key custody, authoritative review references, and host-scope decision require maintainer approval before code changes.

## Current state being addressed

The merged final-evidence publication for proof base `9c306c07a246f0275f140b257a8591cd6944636b` already records passing technical evidence: repository native proof, packaged-launcher proof, host wiring/live revocation receipts, and validation commands including unfiltered browser validation. The controller still reports `PARTIAL` and `accepted=false` because the review phase is blocked by the missing approval contract.

Relevant current behavior:

- `ImplementationEvidenceV3.reviewerApproval` is always `false`; self-reported approval is never accepted.
- `scripts/m03-final-evidence-controller.ts` recomputes evidence from pinned inputs and does not trust prose status fields.
- `reviewPhase` always adds `HOLD_CONTRACT_SHAPE` because independent review/operator approval identity is not representable in the evidence schema.
- The existing `ApprovalRecord` verifier already implements strict RFC 8785 canonical encoding, dual-role Ed25519 signatures, HKLM trust-anchor checks, validity windows, revocation, rollback floor, host binding, optional ledger audit, and fail-closed composition for `windows-appcontainer-v1`.
- That existing `ApprovalRecord` is a runtime-composition approval input. It binds the native proof artifact, launcher, selected source blobs, operator configuration digest, OS release, and host binding. It does **not** bind the final M03 input manifest, source lock, packaged proof digest, validation receipts, or review report identity.

Therefore the missing piece is not “make `reviewerApproval` true.” The missing piece is a cryptographically independent authorization object bound to the exact inputs from which the final evidence bundle is rederived.

## Design principles

1. **Evidence remains evidence.** `ImplementationEvidenceV3` stays unchanged and `reviewerApproval` remains literal `false`.
2. **No self-authorization.** The party producing the proof or operator configuration cannot authorize it. Authorization requires distinct `securityReview` and `operatorSourceLock` keys whose public keys are provisioned in the administrator-owned HKLM trust anchor.
3. **Sign inputs, not circular outputs.** The signers must not sign the final evidence bundle bytes, because the final bundle cannot be published before authorization and its remaining-gate text may change after authorization exists. They sign the exact final-input manifest and evidence artifacts from which the bundle is deterministically rederived.
4. **Recompute everything.** Verification compares signed fields with values recomputed from pinned bytes and current bound sources. It never trusts a digest or status merely because it appears in the signed object.
5. **Refuse ambiguity.** Unknown fields, non-canonical bytes, duplicate keys, missing references, unknown key ids, same-key roles, expired/superseded/revoked statements, evidence-scope mismatch, and unverifiable ledger state fail closed.
6. **Acceptance is not activation.** Even a valid authorization only permits evidence acceptance. It does not enable host-owned flags or authorize production use.

## Proposed artifact: `M03FinalEvidenceReleaseAuthorizationV1`

The proposed object is separate from both `ImplementationEvidenceV3` and the existing runtime `ApprovalRecord`. It authorizes only acceptance of the exact evidence inputs. It is not the host-specific runtime-composition approval: actual composition still requires the existing `ApprovalRecord` path to bind the live machine/user host, operator configuration, HKLM anchor, revocation state, and launcher before any launch. This separation avoids incorrectly copying the runtime privileged-token refusal into offline evidence verification.

### Outer object

| Field | Requirement |
| --- | --- |
| `schemaVersion` | Literal `1`. |
| `kind` | Literal `M03_FINAL_EVIDENCE_RELEASE_AUTHORIZATION`. |
| `statement` | Exact RFC 8785 canonical JSON text signed by both roles. |
| `signatures.securityReview` | `{ keyId, signature }`, Ed25519, using the trust-anchor key registered only for `securityReview`. |
| `signatures.operatorSourceLock` | `{ keyId, signature }`, Ed25519, using a different trust-anchor key registered only for `operatorSourceLock`. |

The signature bytes are the role-specific domain separator followed by the exact canonical statement bytes, matching the existing approval-verifier pattern.

### Signed statement fields

| Field | Binding purpose |
| --- | --- |
| `schemaVersion` | Literal `1`. |
| `statementKind` | Literal `M03_FINAL_EVIDENCE_RELEASE`. |
| `backendId` | Literal `windows-appcontainer-v1`. |
| `executionProfileId` | Literal `WORKSPACE_EXECUTE_NO_NETWORK`. |
| `baseSha` | Exact integrated source commit whose proof inputs are being authorized. |
| `sourceLockSha256` | SHA-256 of the exact `SourceLockV3` bytes consumed by the controller. |
| `finalInputsSha256` | SHA-256 of the exact final-input manifest bytes. This is the central anti-circularity binding. |
| `nativeProofSha256` | SHA-256 of the pinned native proof artifact bytes. |
| `packagedProofSha256` | SHA-256 of the pinned packaged proof artifact bytes. |
| `launcherSha256` | SHA-256 of the exact launcher executable bytes proved by both lanes. |
| `launcherSourceBlobSha` | Git blob SHA of `packages/core/windows-appcontainer-launcher.cs`. |
| `backendSourceBlobSha` | Git blob SHA of `packages/core/windows-appcontainer-backend.ts`. |
| `proofScriptBlobSha` | Git blob SHA of `scripts/prove-windows-appcontainer-backend.ts`. |
| `packagedHarnessBlobSha` | Git blob SHA of `scripts/prove-windows-appcontainer-packaged.ts`. |
| `hostConfigBlobSha` | Git blob SHA of `packages/core/windows-appcontainer-host-config.ts`. |
| `hostRuntimeBlobs` | Canonical ordered list of `{ path, blobSha }` for every controller-bound host runtime source. |
| `osRelease` | Exact Windows OS release represented by the proof. The pinned proof artifact digests already bind the complete recorded host facts. |
| `hostScope` | Literal `single-host-proof` unless maintainers define a multi-host contract. This is evidence-scope labeling only; it is not a live machine/user authorization. |
| `securityReviewRef` | Immutable reference to the complete independent security review report, including findings, exceptions and source hashes. The referenced bytes must be preserved in an append-only/content-addressed artifact before signing; a mutable issue or comment URL alone is insufficient. |
| `securityReviewReportSha256` | SHA-256 of the exact review-report bytes, so later edits or substitution are detected. |
| `operatorSourceLockRef` | Immutable reference to the operator source-lock decision, with the same append-only/content-addressed preservation requirement. |
| `operatorSourceLockReportSha256` | SHA-256 of the exact operator decision bytes. |
| `supersessionEpoch` | Rollback floor, checked against the HKLM `MinimumEpoch`. |
| `notBefore` / `notAfter` | UTC validity window, maximum 30 days. |
| `statementId` | UUID used for revocation and optional ledger audit. |

Unknown fields are rejected. Floating-point numbers are rejected. The statement is valid only as canonical JSON bytes.

## Verification algorithm required of a future implementation

A future controller/input verifier should follow this order:

1. Parse the authorization object strictly; reject unknown fields and non-canonical statement bytes.
2. Read the administrator-owned HKLM trust anchor and revocation state using the existing ownership/DACL rules. The verifier must run in a maintainer-controlled release-evaluation environment; this evidence-verification step does not itself grant runtime execution authority.
3. Require two distinct configured role key ids, distinct public keys, exact role registration, and no key reuse across roles.
4. Verify both Ed25519 signatures over their role-separated canonical bytes.
5. Recompute and compare every statement binding:
   - final-input manifest bytes;
   - source-lock bytes;
   - native and packaged proof bytes;
   - launcher executable bytes;
   - current Git blob identities of every bound source;
   - proof OS release and declared evidence host scope;
   - immutable review/operator report bytes.
6. Re-run the existing final-evidence evaluation from the pinned inputs. Technical phases must pass without stale source, altered logs, dirty worktrees, missing receipts, self-approval claims, or shape issues.
7. Enforce validity window, revocation, key removal/rotation, and `supersessionEpoch >= MinimumEpoch`.
8. Consult the optional append-only statement ledger only after all other checks pass. A conflicting replay fails; unaudited state remains explicit.
9. Only then treat the `independent-security-review` phase input as present. The evidence bundle itself still carries `reviewerApproval: false`.
10. Publish only append-only final evidence. Do not rewrite the legacy `M03-verification.json` or earlier bundles.
11. Report activation as still unauthorized unless a separate activation decision exists.

Any missing input or mismatch is `BLOCKED`, never inferred.

## Why this does not weaken `ImplementationEvidenceV3`

`ImplementationEvidenceV3` remains a public evidence manifest, not an authorization token. Its inability to express reviewer identity is preserved. The authorization object is external input to a release-evaluation process, and the controller must recompute the evidence rather than trust the authorization object's claims.

This also avoids a circular dependency: signers authorize exact evidence inputs and artifact digests, while the final evidence bundle is rederived afterward. The signed object never needs to contain the digest of a bundle that cannot yet exist.

## Security properties and limits

### Properties

- A proof author cannot approve their own proof merely by editing JSON.
- A source, launcher, proof, receipt, review report, source lock, or input-manifest alteration after signing causes a digest mismatch.
- Key rotation or revocation prevents new acceptance and can lapse runtime composition through the existing fence when wired.
- The pinned proof digests prevent host-fact substitution inside the evidence artifacts, while the separate runtime `ApprovalRecord` remains responsible for live machine/user host binding before launch.
- Distinct role keys enforce cryptographic separation of duty, but only if organizational custody is real.

### Limits the cryptography cannot prove

- Distinct keys do not by themselves prove distinct people or independent organizations. Key issuance and custody remain organizational decisions.
- A signature does not prove that the security review was competent or complete; the immutable review report must carry precise findings, exceptions, and source hashes.
- Single-host proof does not become multi-host proof. `hostScope: single-host-proof` must remain visible unless maintainers define and satisfy a broader contract.
- Network allowlist/browser lanes remain unsupported unless separately proven; this proposal does not certify them.
- Acceptance does not activate host-owned flags.

## Maintainer decisions required before implementation

1. Whether this separate release-authorization object is the desired contract, or whether maintainers require a different contract.
2. Exact field list and versioning policy for `M03FinalEvidenceReleaseAuthorizationV1`.
3. Whether single-host evidence scope is sufficient for M03 acceptance, or multi-host evidence is mandatory before acceptance.
4. Which immutable artifacts are authoritative for `securityReviewRef` and `operatorSourceLockRef`.
5. Who controls the two signing keys, how they are stored/rotated/revoked, and which organizational identities they represent.
6. Whether the existing statement ledger is required for release authorization or remains optional audit.
7. How the activation decision artifact is represented after evidence acceptance; this proposal intentionally does not define activation.

## Recommended implementation order if maintainers approve the direction

1. Add strict schema/verifier tests with synthetic keys and no production trust anchor.
2. Implement the authorization verifier as a separate input consumer, reusing RFC 8785, distinct-role, revocation, supersession, and ledger mechanics without weakening existing verifier behavior.
3. Extend final-evidence evaluation so the review phase can pass only when the external authorization verifies and every recomputed binding matches.
4. Generate a synthetic end-to-end fixture proving that valid dual-role input is required, self-authored input fails, mutation fails, revocation fails closed, and `reviewerApproval` remains `false`.
5. Only after real organizational keys, independent review, and operator source-lock approval exist, evaluate the real final inputs.
6. Keep runtime composition approval and activation as separate explicit decisions.

## Validation required for any future implementation

Minimum tests before use:

- valid synthetic dual-role authorization passes only against exact unmodified inputs;
- missing either role fails;
- same key or same key id for both roles fails;
- mutation of every signed field fails;
- mutation of final-input bytes, source lock, proof artifact, launcher, source blob, review report, or operator report fails;
- non-canonical JSON, duplicate keys, unknown fields and floating-point values fail;
- expired, not-yet-valid, over-long, revoked, rotated-away, and superseded statements fail;
- conflicting ledger replay fails;
- absence of HKLM administrator ownership/DACL invariants fails;
- runtime-composition tests separately retain the existing privileged/unknown host-token refusal and live host binding requirements;
- final bundle still contains `reviewerApproval: false` and activation remains false.

These are design requirements only. They are not executed validation for this document.

## Truth boundary

This proposal is not independent review, not operator approval, not signer custody, not a production HKLM trust anchor, not evidence acceptance, and not activation. It only records a concrete contract direction for maintainer decision.

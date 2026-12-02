# M03 windows-appcontainer-v1 approval verifier: design (not implemented)

Status: **plan only.** There is no verifier, no trust anchor, no signer and no
approval. `defaultWindowsAppContainerHostIo.verifyApproval` returns `false`, so
production composition always holds with `APPROVAL_RECORD_ABSENT` or
`APPROVAL_RECORD_UNVERIFIED`. Nothing in this document approves anything.

## Problem

The operator config (`HARNESS_M03_APPCONTAINER_CONFIG`) is written by one
party. Its `approvalRecord` must not be able to authorize itself. A digest, git
blob id or JSON field that the same author can also produce is not an approval.

## Requirements

1. **Trust anchors are outside the operator config.** Public keys come from:
   - a machine policy location that only administrators can write, for example
     `HKLM\SOFTWARE\Policies\Gen\M03\AppContainerApprovalKeys`; or
   - a key set pinned in the signed desktop release, whose digest is recorded in
     `build-manifest.json`.

   The config may name a key id, never a key.
2. **Two distinct signers:**
   - a security reviewer, who attests the independent security review;
   - an operator, who attests the source-lock.

   The two signatures must use different keys from different anchor roles. One
   key holding both roles is rejected.
3. **Signed statement.** Each signer signs canonical JSON (sorted keys, UTF-8,
   no insignificant whitespace) with exactly these fields:
   - `schemaVersion`, `statementKind: "M03_APPCONTAINER_APPROVAL"`, `role`
   - `backendId: "windows-appcontainer-v1"`
   - `evidenceSha256`: the native proof artifact
   - `launcherSha256`, `launcherSourceBlobSha`, `backendSourceBlobSha`,
     `proofScriptBlobSha`
   - `osRelease`
   - `workerEntrySha256` and `nodeSha256` (or explicit `null` when there is no
     worker binding)
   - `configurationSha256`: canonical digest of the operator config with
     `approvalRecord` removed
   - `securityReviewRef` or `operatorSourceLockRef`
   - `notBefore`, `notAfter`, `statementId`
4. **Algorithm:** Ed25519 through `node:crypto` `verify(null, data, key, sig)`,
   with no new dependency. Any other algorithm, any unknown field, or a
   non-canonical encoding is rejected.
5. **Binding check.** The verifier recomputes every bound value from what the
   host actually composed and compares it. It never takes these values from the
   record:
   - evidence digest
   - launcher digest
   - the running source blobs
   - `os.release()`
   - worker digests
   - config digest
6. **Validity and revocation:**
   - Statements outside `notBefore`/`notAfter` are rejected.
   - A revocation list of statement ids and key ids is read from the same
     administrator-owned policy location. Revocation holds even while a
     statement is still valid.
7. **Fail closed:** a missing anchor, an unreadable policy, a clock outside the
   validity window or any mismatch composes no backend.

## Not solved by this design

- Who the signers are, and how keys are issued, stored and rotated. That is an
  organizational decision.
- Whether a security review actually happened. The signature only proves that a
  key holder signed.

## Implementation tasks (future, separate claims)

- **V1:** `verifyApproval` implementation and canonical encoder, with synthetic
  key tests. Tests cover: wrong role, same key for both roles, each bound field
  mutated, expiry, revocation, unknown field and non-canonical JSON.
- **V2:** policy-location reader with ACL/ownership checks (administrator-owned,
  not writable by the host user).
- **V3:** packaged-runtime evidence that a real signed record composes a backend
  and that revocation removes it on restart.

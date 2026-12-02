# M03 windows-appcontainer-v1 approval verifier: design (not implemented)

Status: **plan only.** Nothing in this document approves anything.
- There is no verifier, no trust anchor, no signer and no approval.
- `defaultWindowsAppContainerHostIo.verifyApproval` returns `false`, so
  production composition always holds with `APPROVAL_RECORD_ABSENT` or
  `APPROVAL_RECORD_UNVERIFIED`.

Revision 2 applies the corrections from the independent review of #3201.

## Problem

One party writes the operator config (`HARNESS_M03_APPCONTAINER_CONFIG`).
- Its `approvalRecord` must not be able to authorize itself.
- A digest, git blob id or JSON field is not an approval when the same author
  can also produce it.
- The same applies to anything that the host user, or any non-administrator
  process running as that user, can write.

## Requirements

1. **Administrator-owned trust anchor only.**
   - **Key location:** public keys are read only from
     `HKLM\SOFTWARE\Policies\Gen\M03\AppContainerApprovalKeys`.
   - **Anchor check:** the key, its parents and its values must be owned by
     `BUILTIN\Administrators` or `NT AUTHORITY\SYSTEM`. Their DACLs must grant
     write access to no other principal. Any other owner or writer makes the
     anchor invalid.
   - **No release-pinned key set:** revision 1 allowed a key set pinned in the
     desktop release. That option is removed. A per-user, unsigned install is
     writable by the same user, so it could authorize itself.
   - The config may name a key id, never a key.
2. **Refuse an administrator or elevated host.** The anchor's integrity relies
   on the host user being unable to write HKLM policy. Composition therefore
   holds with `HOST_TOKEN_PRIVILEGED` in any of these cases:
   - the host token is elevated;
   - the host token is a member of `BUILTIN\Administrators`, including as a
     deny-only group under UAC filtering;
   - the host token has High or System integrity.
3. **Two distinct role signatures.** The approval record contains exactly two
   signatures:
   - `securityReview`: the security reviewer attests the independent security
     review;
   - `operatorSourceLock`: the operator attests the source-lock.

   Each anchor key is registered for exactly one role. Two signatures from the
   same key, the same key id, or a key registered for both roles are rejected.
   The approval interface is:

   ```ts
   interface ApprovalRecord {
     statement: ApprovalStatement;           // the bound values, see 4
     signatures: {
       securityReview: {keyId: string; signature: string /* base64 Ed25519 */};
       operatorSourceLock: {keyId: string; signature: string};
     };
   }
   interface ApprovalVerifierInput {        // recomputed by the host, see 6
     evidenceSha256: string; launcherSha256: string;
     launcherSourceBlobSha: string; backendSourceBlobSha: string; proofScriptBlobSha: string;
     osRelease: string; workerEntrySha256: string | null; nodeSha256: string | null;
     configurationSha256: string; hostBinding: string; now: Date;
   }
   ```
4. **Signed statement.** Both signers sign the same statement, prefixed with a
   per-role domain separator (`"M03_APPCONTAINER_APPROVAL/" + role + "\n"`).
   The statement has exactly these fields:
   - `schemaVersion`, `statementKind: "M03_APPCONTAINER_APPROVAL"`
   - `backendId: "windows-appcontainer-v1"`
   - `evidenceSha256`: digest of the native proof artifact
   - `launcherSha256`, `launcherSourceBlobSha`, `backendSourceBlobSha`,
     `proofScriptBlobSha`
   - `osRelease`
   - `workerEntrySha256` and `nodeSha256`, or explicit `null` when there is no
     worker binding
   - `configurationSha256`: digest of the operator config with
     `approvalRecord` removed, canonicalized as in 5
   - `hostBinding`: SHA-256 of the machine SID and the host user SID. This
     binding stops a record from being replayed on another machine or account.
   - `securityReviewRef`, `operatorSourceLockRef`
   - `notBefore`, `notAfter`, `statementId` (a UUID)
5. **Canonical encoding.**
   - Statements and the config digest use RFC 8785 (JSON Canonicalization
     Scheme): sorted keys, ES number serialization, UTF-8 with no
     insignificant whitespace.
   - The verifier re-encodes the parsed statement and requires byte equality
     with the signed bytes.
   - Duplicate keys, unknown fields, non-canonical input and floating-point
     numbers are rejected.
   - The algorithm is Ed25519 through `node:crypto`
     `verify(null, data, key, sig)`, with no new dependency. Any other
     algorithm is rejected.
6. **Binding check.** The verifier compares every bound value with a value the
   host recomputed itself from what it actually composed. It never takes these
   values from the record:
   - evidence digest
   - launcher digest
   - running source blobs
   - `os.release()`
   - worker digests
   - config digest
   - host binding
7. **Validity.**
   - Statements outside `notBefore`/`notAfter` are rejected.
   - `notAfter - notBefore` must not exceed 30 days. Longer statements are
     rejected, not truncated.
8. **Revocation.**
   - **Revocation list:** a list of revoked statement ids and key ids is read
     from `HKLM\SOFTWARE\Policies\Gen\M03\AppContainerApprovalRevocations`. It
     is subject to the same ownership checks as the anchor.
   - **When it applies:** the host reads the anchor and the revocation list at
     composition only. Revocation therefore takes effect at the next host
     restart, and this must be stated in operator documentation. Live
     revocation of a running generation is out of scope for V1.
9. **Statement ledger.**
   - **Records:** each accepted `statementId` is appended with its
     `hostBinding` and first-use time. The ledger lives in an
     administrator-owned location (`%ProgramData%\Gen\M03\approval-ledger`)
     that the host can append to only through a broker. If no broker exists, V1
     holds instead of writing to a user-writable ledger.
   - **Rejections:** a statement id already recorded with a different binding
     or config digest is rejected.
10. **Fail closed.** No backend is composed in any of these cases:
    - a missing or mis-owned anchor;
    - an unreadable policy or ledger;
    - a privileged host token;
    - a clock outside the validity window;
    - a validity window longer than allowed;
    - a revoked id;
    - a replayed statement;
    - any mismatch.

## Not solved by this design

- Who the signers are, and how keys are issued, stored and rotated. That is an
  organizational decision.
- Whether a security review actually happened. A signature only proves that a
  key holder signed.
- The ledger broker's design, and whether V1 ships without the ledger and
  holds.

## Implementation tasks (future, separate claims)

- **V1:** `verifyApproval` and an RFC 8785 encoder, tested with synthetic keys.
  Tests cover:
  - wrong role;
  - the same key for both roles;
  - each bound field mutated, including `hostBinding`;
  - expiry and over-long validity;
  - revocation;
  - replay against the ledger;
  - unknown and duplicate fields;
  - non-canonical JSON;
  - a privileged host token.
- **V2:** an HKLM policy reader with ownership and DACL checks
  (administrator/SYSTEM-owned, not writable by the host user), and the
  privileged-token refusal.
- **V3:** packaged-runtime evidence that a real signed record composes a
  backend and that revocation removes it on restart.

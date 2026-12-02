# M03 windows-appcontainer-v1 approval verifier: design

Status: **V1 mechanics and V2 host infrastructure implemented; no keys, not wired.**
Nothing in this document approves anything.
- There is no trust anchor, no signer and no approval. See the V1 and V2
  status sections below.
- `defaultWindowsAppContainerHostIo.verifyApproval` returns `false`, so
  production composition always holds with `APPROVAL_RECORD_ABSENT` or
  `APPROVAL_RECORD_UNVERIFIED`.

Revision 2 applies the corrections from the independent review of #3201.
Revision 3 applies the review of #3211 (see the Revision 3 section at the end).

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

## V1 implementation status (synthetic keys only)

`packages/core/windows-appcontainer-approval-verifier.ts` implements the V1
mechanics. It is **not wired** into `composeWindowsAppContainerHost`:
`defaultWindowsAppContainerHostIo.verifyApproval` still returns `false`. No
real key, trust anchor, signer or approval exists. Tests in
`tests/windows-appcontainer-approval-verifier.test.ts` generate throwaway
Ed25519 keys per run. A passing synthetic verification is not an
organizational approval.

**Implemented:**
- `canonicalJson`: RFC 8785 for the statement's JSON subset. Floating point,
  unsafe integers and non-plain values are rejected.
- `parseCanonicalJson`: re-encodes the input and requires byte equality. This
  rejects duplicate keys, whitespace, key order, escapes, a BOM and invalid
  UTF-8.
- `verifyWindowsAppContainerApproval` checks, in order:
  1. host token
  2. host binding
  3. trust anchor, where each key id maps to one role and one public key (V2:
     configurable ids replaced the V1 `sha256(public key)` id rule)
  4. exact record and statement schemas
  5. canonical form
  6. every bound field against the host-recomputed `ApprovalVerifierInput`,
     and `hostBinding`
  7. validity window, at most 30 days
  8. statement and key revocation
  9. distinct role keys
  10. Ed25519 signatures with per-role domain prefixes
  11. the statement ledger, called only after everything else verifies
- `approvalConfigurationSha256` and `hostBindingSha256` helpers.

**Deviations from the interface sketch in 3:**
- `ApprovalRecord.statement` is the exact canonical JSON text both roles
  signed, not a parsed object. This lets the verifier require byte equality.
- `hostBinding` and `now` come from the injected dependencies, not from
  `ApprovalVerifierInput`.

**Defaults refuse.** Each dependency is an injected interface whose default in
`unavailableApprovalVerifierDeps` refuses, so the default verifier can never
succeed. V2 below implements Windows versions of all four:

| Interface | Default result | Missing |
| --- | --- | --- |
| `inspectHostToken` | `HOST_TOKEN_UNKNOWN` | privileged-token inspection (V2) |
| `hostBinding` | `HOST_BINDING_UNAVAILABLE` | machine/user SID reader |
| `readTrustAnchor` | `TRUST_ANCHOR_UNAVAILABLE` | HKLM reader with owner/DACL checks (V2) |
| `recordStatement` | unaudited (r3: optional audit; was `LEDGER_UNAVAILABLE`) | administrator-provisioned ledger directory |

Wiring the verifier into composition (with `ApprovalVerifierInput` recomputed
from the composed backend) is a separate task after V2. It must not use the
synthetic-test dependencies.

## V2 host infrastructure status (no keys, not wired)

`packages/core/windows-appcontainer-approval-host.ts` implements the Windows
dependencies. `createWindowsApprovalVerifierDeps()` returns them on Windows and
`unavailableApprovalVerifierDeps` elsewhere. It is still **not wired** into
composition, and it provisions nothing: no key, no policy, no ledger
directory. On a host without administrator-provisioned policy every path
fails closed.

**Role key ids** are configurable. `verifyWindowsAppContainerApproval` takes a
`roleKeyIds` argument that defaults to `DEFAULT_APPROVAL_ROLE_KEY_IDS`
(`security-review-v1`, `operator-source-lock-v1`). Each role's signature must
use its configured id (`KEY_ID_NOT_CONFIGURED` otherwise), the two ids must
differ, and the anchor must map each id to exactly one role and one public key.
No public key may appear under two ids. Revocation may name the id or the key
fingerprint (sha256 of the raw public key). This replaces V1's "key id must be
sha256(public key)" rule. Who holds these keys remains an organizational input.

**Trust anchor reader** (`readWindowsTrustAnchor`):
- Reads `HKLM\SOFTWARE\Policies\Gen\M03\AppContainerApprovalKeys\<keyId>`
  (`Role` and `PublicKey`, both REG_SZ) and
  `HKLM\SOFTWARE\Policies\Gen\M03\AppContainerApprovalRevocations`
  (`StatementIds` and `KeyIds`, both REG_MULTI_SZ; empty means nothing
  revoked, but the values must exist).
- `Policies`, `Gen`, `M03`, both keys and every key subkey must be owned by
  SYSTEM, Administrators or TrustedInstaller. Any allow ACE for another
  principal may grant only KEY_READ. Any other value kind, a malformed id,
  role or key, a missing revocation key, or a read error gives
  `TRUST_ANCHOR_UNAVAILABLE`.

**Privileged-token refusal** (`inspectWindowsHostToken`, from `whoami /user /groups`):
- `PRIVILEGED` for SYSTEM, any Administrators (S-1-5-32-544), local admin
  account (S-1-5-114) or Domain/Enterprise Admins group, including deny-only
  membership, and for High or System integrity.
- `UNPRIVILEGED` only for a single Medium label (S-1-16-8192).
- Anything else, including Low integrity or an unreadable token, is `UNKNOWN`.

**Host binding** (`windowsHostBinding`): `hostBindingSha256(machineSid,
userSid)`. The machine SID is the account domain of the built-in RID-500
account and the user SID comes from the token. A malformed value gives null,
and the verifier returns `HOST_BINDING_UNAVAILABLE`.

### Ledger: service-less, administrator-provisioned

No service is installed. An administrator provisions
`%ProgramData%\Gen\M03\approval-ledger` with:

| Path | Owner | Non-admin access |
| --- | --- | --- |
| `Gen`, `M03` | Administrators | read and execute only; inheritance removed |
| `approval-ledger` | Administrators | Authenticated Users: read and add-file on the directory itself; read (inherit-only) on files |

The host checks those three directories on every call. It rejects a non-admin
owner, a reparse point, any CREATOR OWNER ACE, and any non-admin right beyond
read, except add-file on the ledger directory itself.

`recordStatement(id, binding, config)` then:
1. Creates `<id>.json` exclusively, containing the canonical
   `{configurationSha256, hostBinding, statementId}`.
2. Locks the new file with a protected DACL: SYSTEM and Administrators full,
   Authenticated Users and OWNER RIGHTS (S-1-3-4) read. The OWNER RIGHTS ACE
   removes the creator's implicit WRITE_DAC and READ_CONTROL-owner rights.
3. Requires a regular file with exactly one link, the locked DACL and no
   non-admin writer. Otherwise it returns `UNAVAILABLE` (since r3 the verifier
   then reports `audit: UNRECORDED` instead of failing).
4. Returns `ACCEPTED` for identical content and `REPLAY` for anything else.

**Standard-user evidence.** This was a manual run on Windows Server 2022, not CI.
- Setup: a temporary Users-group account, profile loaded via seclogon, running
  this module bundled with esbuild against a provisioned
  `C:\ProgramData\GenLedgerProof\Gen\M03\approval-ledger`. The account,
  profile and directory were deleted afterwards.
- Token and anchor: the token check reported `UNPRIVILEGED`, the binding
  resolved, and the absent HKLM anchor gave `UNAVAILABLE`.
- Ledger results: the first record was `ACCEPTED`, a repeat was `ACCEPTED`,
  and a different configuration gave `REPLAY`.
- Tampering: against the locked entry, overwrite, append, delete, rename and
  chmod all failed with EPERM. `icacls /grant`, `/reset` and `/setowner`
  were denied (exit 5), and `takeown` failed. Creating a subdirectory failed
  with EPERM. The entry's content was unchanged and still `ACCEPTED`.
- Planting: the user could plant an unlocked entry and a hard link to a
  user-owned file. Both were rejected as `UNAVAILABLE`.

**Threat analysis.**

| Attack by the host user | Result |
| --- | --- |
| Replay a statement under another binding or configuration | `REPLAY`. Entries cannot be deleted or rewritten. |
| Rewrite, delete, re-permission or take ownership of an entry | Denied (see the evidence above). |
| Hard link or plant an entry before first use | Ledger `UNAVAILABLE`: unaudited since r3 (was a hold). |
| Plant and lock an entry with wrong content for a future id | `REPLAY`, so it holds (denial of service only). Planting the correct content is identical to the honest write. |
| Fill the volume | Holds (denial of service only). |
| Weaken the directory ACL | Requires administrator rights; detected on every call. |

**Residuals:**
- The ledger cannot authorize anything; at worst it refuses.
- It protects against replay by the unmodified, administrator-installed host
  binary. A user who can replace or debug the host process is outside this
  model, as with every check in this design.
- Provisioning instructions and a signed provisioning script are not written.
  Until an administrator provisions the directory, the ledger is `UNAVAILABLE`
  (unaudited since r3).

### Live revocation: mechanism implemented, integration is a blocking gate

Restart-only revocation is **not sufficient for M03**. #774 requires
rollback/profile revocation to prevent new launches and terminate only owned
children, and T05 requires no owned-child leak and no new dispatch after
revoke.

Implemented in the verifier module:
- An accepted verification returns `currentness` (statement id, `notAfter`,
  both role keys).
- `checkApprovalCurrentness` returns `REVOKED` when:
  - the statement is revoked;
  - a key is revoked, by id or by fingerprint;
  - a key is removed or rotated;
  - the statement has expired.
  It returns `UNKNOWN` when the anchor cannot be read.
- `watchApprovalCurrentness` polls (60 s by default; the scheduler can be
  injected). The first lapse latches, `onLapse` runs once and polling stops.
  A throwing reader gives `UNKNOWN`, which is treated like `REVOKED`.

**Wired (successor host-wiring / live-revocation PR):** see "Live revocation
integration" below. Native evidence covers synthetic revocation only; no real
anchor, key or statement exists.

### Still blocked

- Organizational signer and key custody, and real HKLM provisioning.
- Administrator ledger provisioning.
- Independent security review.
- Operator source-lock approval.
- Packaged evidence.

## Revision 3: review of #3211 at d119186a

The independent review approved #3211 only as dormant, unwired mechanics. It
listed fixes required before any host wiring. Status of each:

**R3-1 Trusted system tools.** Fixed.
- Tools and the ledger root come from fixed `C:\Windows\System32` and
  `C:\ProgramData` paths, never from `SystemRoot`, `ProgramData` or `PATH`.
- Each child process (PowerShell, whoami, icacls) gets the fixed minimal
  environment from `systemToolEnv()`, with `PSModulePath` limited to the
  System32 module directory.
- A non-standard Windows directory fails closed.

**R3-1 Threat model.** The verifier protects an administrator-installed,
unmodified host from an unprivileged user who forges or replays configuration
or approval data. These are outside the model:
- a same-user attacker who can debug, inject into, or set `NODE_OPTIONS` (or
  similar) for the host process;
- a host binary or runtime installed per-user, without signing, in a
  user-writable location. Such an install is self-authorizable.

Wiring must therefore refuse to compose unless the host executable, Node
runtime and bundle are in an administrator-owned location with no non-admin
writer. This check is a **wiring gate** and is not implemented.

**R3-4 Privileged-token refusal.** Fixed. `PRIVILEGED` now also covers:
- Account, Server, Print and Backup Operators (S-1-5-32-548/549/550/551);
- any of these privileges, even when disabled: SeAssignPrimaryToken, SeBackup,
  SeCreateToken, SeDebug, SeImpersonate, SeLoadDriver, SeManageVolume,
  SeRelabel, SeRestore, SeSecurity, SeSystemEnvironment, SeTakeOwnership,
  SeTcb;
- an unreadable privilege list, which gives `UNKNOWN`.

**R3-5 Ledger demoted to optional audit; rollback floor added.** Signed
`hostBinding` and `configurationSha256` already prevent cross-host and
cross-configuration reuse, and the ledger does not stop rollback.
- `recordStatement` is now optional. `REPLAY` still fails, and the result
  reports `audit: 'RECORDED' | 'UNRECORDED'`.
- Rollback is handled by a new signed `supersessionEpoch` field and an HKLM
  `MinimumEpoch` REG_DWORD (at least 1, required) in the revocation key.
  - Verification fails `SUPERSEDED` when the epoch is below the floor.
  - Raising the floor lapses currentness.

**R3-2 Host-config interface mismatch.** Open; this is a **wiring gate**.
- `WindowsAppContainerHostConfig.approvalRecord` and
  `WindowsAppContainerHostIo.verifyApproval(record) => boolean` still use the
  pre-verifier shape.
- Wiring must:
  - replace them with the verifier `ApprovalRecord`;
  - recompute and pass the full `ApprovalVerifierInput` from the composed
    backend (evidence, launcher, the three source blobs, OS release, worker
    entry, Node, configuration digest);
  - return the structured `ApprovalVerification` instead of a boolean.
- Configuration digest bytes are defined as
  `approvalConfigurationSha256(config)`: the SHA-256 of
  `canonicalJson(config)` (UTF-8 RFC 8785), where `config` is the parsed
  operator host-config object with the `approvalRecord` member removed.

**R3-3 Live revocation integration.** Open; this is a **blocking gate before
activation**. Wiring must:
- re-check currentness synchronously before each launch and dispatch;
- latch a lease fence on lapse, so no new dispatch or launch happens;
- terminate only owned generations through `terminateOnce`, keeping stores
  and history;
- report `UNKNOWN` when cleanup is unconfirmed;
- allow no resurrection without a fresh statement that verifies;
- keep the watcher off the dispatch path, non-blocking and asynchronous;
- come with native evidence.

Implemented by the successor wiring PR; see "Live revocation integration".

## Live revocation integration (host wiring)

Composition (`composeWindowsAppContainerHost`):
- `approvalRecord` uses the verifier's `ApprovalRecord` schema (statement +
  two role signatures); optional `approvalRoleKeyIds` default to
  `security-review-v1` / `operator-source-lock-v1`.
- The host recomputes every `ApprovalVerifierInput` field from what it
  observed: evidence bytes digest, launcher file digest, Git blob ids of the
  running launcher/backend/proof-script sources, `os.release()`, worker entry
  and Node digests (or null without a worker), and `configurationSha256` of the
  raw `JSON.parse` result minus `approvalRecord`. If canonicalization throws,
  composition holds `CONFIG_INVALID`.
- The default verifier uses the Windows HKLM deps. With no provisioned anchor
  it holds `APPROVAL_RECORD_UNVERIFIED` (`TRUST_ANCHOR_UNAVAILABLE`), so
  production stays dormant.

Fence (`windows-appcontainer-approval-fence.ts`), one per composition:
- `assertCurrent()` is synchronous and does no I/O. It throws
  `APPROVAL_LAPSED` once latched, or when `now > notAfter` (valid while
  `now <= notAfter`, the same inclusive boundary as the verifier).
- The HKLM anchor is re-read asynchronously (`execFile`, no `spawnSync` on the
  event loop) every 60 s. Reads never overlap, and a read over 30 s is
  `UNKNOWN`.
- Expiry has its own timer, armed in chunks of at most 24 h.
- **UNKNOWN policy:** an unreadable anchor, a reader error or a timeout latches
  `UNKNOWN`, which fails closed exactly like `REVOKED`.
- **Maximum revocation latency:** 90 s after an HKLM revocation, epoch raise or
  key removal (60 s interval + 30 s read timeout). Expiry is enforced at the
  next `assertCurrent()` call and by the expiry timer.
- **No revival:** the latch is permanent. Only a new host composition (host
  restart) with a freshly verified statement creates a new fence.

Enforcement points:
- **Shared backend:** the composed `windows-appcontainer-v1` backend is the one
  instance in `isolationBackends` for every consumer (verification, background
  work, debug, code intelligence, plug-in workers). It checks the fence before
  launch, again after the launcher status wait (up to ~80 s; a lapse there
  terminates the just-started launch), and in `launch()` (no noop callback).
  On lapse it terminates every owned live launch it registered; nothing else
  is signalled. A launch that is still starting is owned from its first fence
  check, so revocation waits for it to settle (the post-status re-check
  terminates it). `revocationOutcome()` is `CONFIRMED` only when every owned
  launch, including those still starting, was terminated and cleaned up,
  otherwise `UNKNOWN`.
- **Outcome reporting:** the host reads `revocationOutcome()` together with the
  isolated lane's `revokeAll()` result and records it on the lane. If either is
  unconfirmed, the `APPROVAL_LAPSED` hold reason states that confined-launch
  cleanup is `UNKNOWN` (sticky), and the host logs it.
- **Non-extension consumers:** a revoked launch's `wait()` rejects with
  `APPROVAL_LAPSED`, so verification and background runs report that failure
  code rather than success or a timeout.
- **Worker transport:** `send()` refuses every frame after a lapse.
- **IsolatedExtensionHost:** admission holds `APPROVAL_LAPSED`; dispatch checks
  the fence before sending and again after the response, so a response that
  raced the lapse is never returned. On lapse `revokeAll()` cancels in-flight
  calls without a drain, gives a 1 s `SHUTDOWN` grace, then uses
  `terminateOnce`. A generation whose cleanup is unconfirmed stays `UNKNOWN`
  and its namespace stays fenced. Stores and data directories are kept.
- **No fallback, within a run:** revocation never drops the composition or
  selects another backend. When `windows-appcontainer-v1` is selected and no
  approval-bound launcher exists, admission holds `HOLD_BACKEND_LAUNCH_BINDING`;
  the generic backend launcher, direct spawn and Docker are never used for it.
- **No fallback, across restarts:** once an operator supplies any
  AppContainer configuration (approved id or config path), composition that
  holds for any reason (approval missing, revoked, expired or superseded,
  stale proof, binding mismatch) selects no extension backend at all
  (`selectIsolationBackends`). The proven Docker lane is not even loaded; it is
  considered only when no AppContainer configuration is supplied. An approval
  failure therefore holds the extension lane instead of moving it to Docker or
  an unconfined launcher. Removing the AppContainer configuration is an
  explicit operator change of backend, not a fallback.
- **Transient anchor-read failures:** a single failed or slow registry read
  latches `UNKNOWN` and revokes until the host is recomposed. This is a
  deliberate fail-closed trade-off (a read failure cannot be distinguished
  from tampering with the reader); availability is restored only by restart
  with a freshly verified statement.

Still blocked before activation: organizational signer/key custody and real
HKLM provisioning, an independent security review and operator source-lock
approval of the final sources, a regenerated native proof for the changed
backend source, and packaged evidence.

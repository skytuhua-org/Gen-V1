# M03 windows-appcontainer-v1 host wiring (candidate, not activated)

Status: candidate wiring only. `reviewerApproval` stays `false`. No independent
security review or operator/source-lock approval exists. Nothing here enables a
capability flag or selects a backend by default.

## What the host does

`readHostOptions(env)` calls `composeWindowsAppContainerHost(env)`
(`packages/core/windows-appcontainer-host-config.ts`). It constructs **at most
one** backend, and only when every operator input below is present and matches.
The result goes through the existing `HostOptions.approvedBackendId` /
`isolationBackends` into `launchHost`, `createProtectedHermesService` and
`IsolatedExtensionHost`. If any input is missing or mismatched, the host gets no
backend id and no backend, and keeps the recorded hold
(`HostOptions.appContainerComposition`). The hold codes are `NOT_CONFIGURED`,
`APPROVED_ID_MISMATCH`, `CONFIG_UNREADABLE`, `CONFIG_INVALID`,
`UNSUPPORTED_PLATFORM`, `LAUNCHER_MISSING`, `LAUNCHER_DIGEST_MISMATCH`,
`OS_RELEASE_MISMATCH`, `PROOF_BINDING_MISMATCH`, `SOURCE_UNVERIFIABLE`,
`SOURCE_MISMATCH`, `EVIDENCE_UNREADABLE`, `EVIDENCE_MISMATCH`,
`APPROVAL_RECORD_ABSENT`, `APPROVAL_RECORD_UNVERIFIED`,
`WORKER_DIGEST_MISMATCH` and `BACKEND_REJECTED`.

The isolated plug-in lane gets a production launcher only for the exact composed
backend instance, and only when a `worker` binding is configured
(`packages/plugins/appcontainer-worker-launcher.ts`). Otherwise the lane keeps
`HOLD_BACKEND_LAUNCH_BINDING`. It never falls back to the development
direct-spawn launcher.

## Operator input still required

1. `HARNESS_APPROVED_BACKEND_ID=windows-appcontainer-v1`.
2. `HARNESS_M03_APPCONTAINER_CONFIG=<absolute path>`. This must be an
   operator-owned JSON file outside the repository, with exactly these fields
   (strict schema; unknown fields are rejected):
   - `version: 1`
   - `approved: true`: the operator's explicit approval decision
   - `stagingRoot`: an absolute path that must not overlap any declared root
   - `approvedConfiguration`:
     - `backendId`
     - `launcherPath`
     - `launcherSha256`: must equal the installed launcher bytes
     - `launcherSourceBlobSha`
     - `backendSourceBlobSha`
     - `proofScriptBlobSha`
     - `osRelease`: must equal `os.release()`
     - `platformProofRef`
   - `proof`: a PASS platform proof that the operator accepted, with:
     - `platformProofRef`
     - `platform: "win32"`
     - `status: "PASS"`
     - `recordedAt`
     - `backendId`
     - `backendConfigurationSha256`: must equal
       `windowsAppContainerConfigurationSha256(approvedConfiguration)`
     - `backendSourceBlobSha`
     - `proofScriptBlobSha`
     - `evidenceRef`: absolute path of the native proof artifact written by
       `scripts/prove-windows-appcontainer-backend.ts`
     - `evidenceSha256`: the exact SHA-256 of that artifact
   - optional `worker`: a self-contained worker bundle plus Node runtime, with
     - `entryPath`
     - `entrySha256`
     - `nodePath`
     - `nodeSha256`

     The bundle must sit in its own directory with no hardlinks or reparse
     points. A pnpm `node_modules` tree is refused.
3. The `plugins.isolatedV1` capability flag, set separately by the operator.
4. The existing executable-stage approvals.

No repository artifact supplies any of these values.

## What is verified, and what is only trusted

The host verifies these at composition. Any failure holds.

- **Source blobs.** `launcherSourceBlobSha`, `backendSourceBlobSha` and
  `proofScriptBlobSha` must equal the git blob ids of the source files this host
  is running. `.gitattributes` keeps exact bytes, so the blob ids can be
  recomputed from the files. If the files are absent (for example in a bundled
  build), the host holds with `SOURCE_UNVERIFIABLE`. Operator-written blob ids
  that are only consistent with each other are not accepted.
- **Proof artifact.** The artifact at `evidenceRef` must hash to
  `evidenceSha256`. Its content must also show all of the following:
  - schema v3 (`NATIVE_PROOF_SCHEMA_VERSION`), `WINDOWS_APPCONTAINER_NATIVE_TOKEN_NO_NETWORK` and
    `nativeTokenProof`
  - `status: PASS`
  - every one of the 39 canonical case IDs (`REQUIRED_NATIVE_PROOF_CASE_IDS`)
    present once and PASS. Version 3 adds the proof-hardening rows (H01-H04):
    unconfined network controls, `runtime-junction-create` and
    `host-junction-swap-midrun` (replacing `junction-swap`),
    `cwd-outside-roots-refused`, `no-ambient-secret`,
    `environment-allowlist-delivery` and the four concurrent two-user rows.
    A schema v2 (31-case) artifact is rejected with a message asking for
    regeneration.
  - a clean worktree
  - `integrityLevel: Medium`, `elevated: false` and
    `administratorsGroupMember: false`
  - the same launcher SHA-256, the same three blob ids and the same OS release

The artifact is checked for content only. It is **not** signed, so the host
trusts the operator's choice of artifact. The operator config itself is trusted
the same way:
- it is read once at host start
- its file ownership and ACL are not checked

## Approval is separate from proof

The proof artifact is candidate evidence. The proof script always writes:
- `candidateOnly: true`
- `reviewerApproval: false`
- `independentSecurityReview: ABSENT`
- `operatorSourceLockApproval: ABSENT`

The host never reads any approval from the proof artifact. Composition also
requires a separate `approvalRecord` in the operator config: the verifier's
two-role signed statement (see the approval verifier design). The host
recomputes every bound value itself and passes them with the record to the
verifier, which checks it against the administrator-owned HKLM trust anchor.
**No trust anchor or real key exists.** Production composition therefore holds
with `APPROVAL_RECORD_ABSENT` or `APPROVAL_RECORD_UNVERIFIED`. Tests inject
synthetic verifier outcomes only.

A composed backend carries a live approval fence: a lapse (revocation, epoch
raise, key removal, expiry, or an unreadable anchor) terminates every owned
launch and holds admission with `APPROVAL_LAPSED` until a recomposed host
verifies a fresh statement. Details and limits are in the verifier design's
"Live revocation integration" section.

Before activation, someone must still:
- provision the organizational signer keys and the HKLM trust anchor
- record an actual independent security review and an operator source-lock
  approval

## Worker lifecycle

Every worker exit runs the backend cleanup before the exit is reported: natural
exit, graceful `SHUTDOWN` without `terminate()`, and forced kill. The cleanup
restores ACLs, deletes the profile and removes the staging directory.
`terminate()` resolves `false` when cleanup could not be confirmed. A `false`
result is not memoised, so a later call retries.


## Launcher change and proof currency

The confined worker needs interactive stdin. The launcher therefore gains
`--stdin`, which forwards the launcher's standard-input handle to the confined
process. Launcher status lines (`GEN_APPC_CLEANUP_OK`, `GEN_APPC_SWEEP_OK`) move
to stderr, so stdout carries only the workload's frames.

This changes the launcher source. The original #3182 proof (launcher
`2cfc1f70…`, source `7323349a0`) did not cover it. The committed native proof
(`m03-windows-appcontainer-native-proof.json`) was regenerated in #3207 against
merged `main` at `2ca58bd67` (temporary `Users`-only account, Medium
integrity, 31/31 PASS, launcher `a750d673…`).

The host-wiring/live-revocation change (#3224) changed
`packages/core/windows-appcontainer-backend.ts`, which made that proof stale.
The proof-hardening change (#3232) then moved the artifact to schema v3 (39
cases). The committed proof was regenerated with
`scripts/prove-windows-appcontainer-backend.ts --two-user` at the #3232 head
`fa6580ca7`, rebased on `main` `e7e17244c` (which contains #3224 `dacd7bb09`):
- **Accounts:** two temporary `Users`-only accounts at Medium integrity, not
  elevated and not administrators. Both were deleted afterwards.
- **Result:** 39/39 PASS, including the unconfined network controls and both
  kill orders of the concurrent two-user rows.
- **Launcher:** `a750d673…`.
- **Firewall:** all profiles were OFF on the proof host (recorded in
  `hostTokenContext`).

#3247 (install custody) and #3251 (trusted module resolution) change bound
host and backend sources, so this proof is stale once they merge. It must be
regenerated at the combined head that contains both.

Before activation, the 39-case (schema v3) native repository proof lane
(`scripts/prove-windows-appcontainer-backend.ts`) must be rerun as a standard
user at the final merged head and committed. A packaged-proof run alone is not
sufficient: host composition binds the proof to the Git blob ids of the
repository backend, launcher and proof-script sources it is running.

Any regenerated proof remains candidate evidence only:
- `candidateOnly:true` and `reviewerApproval:false`.
- Composition never accepts it as approval and still requires a verified
  approval record.

## Residuals before activation

- **Startup cost:** the Node runtime is copied into the staging payload on every
  launch.
- **Timeout:** workers have a 24 h backend timeout; the isolated host owns the
  shorter lifecycle.
- **Program Files:** the worker bundle directory is granted to the AppContainer
  SID for the launch. Under `Program Files`, a standard user may be unable to
  grant it, and the launch then fails closed. Install the bundle in an
  operator-owned directory the host account controls.

## Unsupported (truthful holds)

- `networkPolicy` other than `none`: the backend rejects allowlists before any
  launch.
- Browser proof: unsupported.
- Managed-child workspaces (`packages/workspace/managed-child.ts`): these remain
  Docker-only (`windows-docker-container-v1`, `C:\m03` container layout).
  `windows-appcontainer-v1` selects nothing there until it has its own
  managed-child proof.

## Packaged desktop layout

`pnpm desktop:package` stages the windows-appcontainer-v1 inputs into
`resources/host` in the same layout as the repository, so the source-blob check
can verify itself in a bundled build:

- `packages/core/gen-appcontainer-launcher.exe`, built deterministically at
  package time
- `packages/core/windows-appcontainer-launcher.cs`
- `packages/core/windows-appcontainer-backend.ts`
- `packages/core/windows-appcontainer-host-config.ts`
- `scripts/prove-windows-appcontainer-backend.ts`
- `dist/plugin-worker/worker-entry.mjs`

`docs/implementation/v3/m03-windows-appcontainer-packaged-inputs.json` records
their SHA-256 digests and blob ids. Its fields are `authorizes: false`,
`candidateOnly: true` and `reviewerApproval: false`. The packaging `afterPack`
step re-verifies the copied bytes.

The package does not contain:
- an operator config
- a native proof artifact, which must be generated against the packaged launcher
- any approval

The trust-anchor design is in `m03-windows-appcontainer-approval-verifier-design.md`.

# M03 final ImplementationEvidenceV3 controller

Status: **controller/input verifier only.** No production independent review,
operator approval, signer custody, accepted bundle, or activation is created by
this document or code. `reviewerApproval` stays `false`. All three M03 host
flags stay off.

Owner: #774 T06 (evidence-controller sub-scope). Code is in
`scripts/m03-final-evidence-controller.ts`. Synthetic tests are in
`tests/m03-final-evidence-controller.test.ts`.

## What it does

`evaluateM03FinalEvidence(inputs, io)` reads a `M03_FINAL_EVIDENCE_INPUTS`
manifest. It builds five phases and computes the status with the shared
`bundleStatus` / `validateImplementationEvidence` owner in
`packages/contracts/implementation-evidence.ts`.

| Phase | Required cases | Binding checks |
|---|---|---|
| `repository-native-proof` | the 31 `REQUIRED_NATIVE_PROOF_CASE_IDS` | pinned sha256; `gitHead` = base; clean worktree; win32 + `osRelease`; Medium, non-elevated, non-admin token; launcher/backend/proof-script blobs = current sources; rebuilt launcher bytes = proven `launcherSha256`; recorded status = roll-up; PASS receipt that brackets the run |
| `packaged-launcher-proof` | every PASS-designed row of the #3232 packaged harness in `REQUIRED_PACKAGED_CASE_IDS`; every other row must also be PASS | pinned sha256; harness blob = current; `gitHead` = base; clean, reproducible, installed binding; source and host-config blobs = current; one launcher digest across packaged, installed, matrix and native; standard-user token; roll-up via `overallStatus`; PASS receipt that brackets `matrixRun` |
| `host-wiring-live-revocation` | PASS vitest receipts for the fence, host-wiring, worker-lifecycle and backend suites | `packages/core/windows-appcontainer-approval-fence.ts` (#3224) present and locked |
| `validation-commands` | `pnpm build:widgets`, `build:credential-lease`, focused M03 vitest, `typecheck`, `lint`, `test`, `build`, `test:browser` | exact argv; only an optional `corepack` / `pnpm@x` prefix and trailing `--flags` are allowed |
| `independent-security-review` | review and operator source-lock approval | external `M03_FINAL_EVIDENCE_RELEASE_AUTHORIZATION`; distinct-role Ed25519 signatures; exact recomputed input/proof/source/report bindings; validity, revocation, rollback floor and optional ledger audit; verified report-command receipts |

The same rules apply to every command receipt: `validateCommandEvidence`, a
bounded log of at most 64 KiB, `logDigest` equal to the log bytes, a JSON log
header that records the exact argv/cwd/exit/termination/times, and an
`executableIdentity` naming the bundle's Node version. A receipt that fails any
check is rejected and never counted.

The log header must also record:
- `gitHead` equal to the bundle base, so a receipt from another commit is
  rejected;
- `worktreeClean: true`.

A run narrowed by `-t`, `--testNamePattern`, `--shard`, `--changed`,
`--related`, `--exclude`, `--passWithNoTests`, `--project`, `--config` /
`--root` / `--dir` or similar flags never stands for a whole suite or a
required command.

The native proof `schemaVersion` follows the host-config owner:
- On main it is v2 with 31 cases.
- When #3232 lands, it becomes `NATIVE_PROOF_SCHEMA_VERSION` 3 with 39 cases.

`REQUIRED_PACKAGED_CASE_IDS` lists every row that the packaged harness at
#3232 head `8840ce6a8` is designed to PASS. That harness is the
trusted-layout version and still writes packaged artifact `schemaVersion` 1.
The list covers:
- the matrix rows, including `runtime-junction-create`,
  `host-junction-swap-midrun`, `preexisting-junction-refused` and the T04
  env/cwd/secret rows;
- the trusted-layout custody rows: `trusted-layout-custody`,
  `per-user-install-custody-held`, `trusted-layout-user-write-denied` and
  `trusted-layout-removed`;
- both kill-first pair runs, with overlap, read, staging, profile, write and
  kill-isolation for each user;
- `per-user-install` and `temporary-accounts-removed`;
- the firewall-run rows (`firewall-profiles-on-state`, `profiles-on-*`,
  `negative-control-*`, `firewall-state-restored`).

The old `junction-swap` row is no longer required. The committed packaged
artifact therefore fails as missing cases.

The harness marks `secret-ref-revocation-isolation` and
`restart-approval-revocation` as BLOCKED by design. Any non-PASS extra row
keeps the phase BLOCKED, so those two rows hold the packaged phase until they
have a real PASS. A missing, BLOCKED or INCONCLUSIVE required row is never
PASS.

This list may need one more refresh once #3232 is final.

Status rules:
- A phase is PASS only when it has no issue, no missing input, every required
  case PASS, and a verified receipt.
- An observed required-case or command failure is FAIL.
- Anything else is BLOCKED. A `BLOCKED` or `INCONCLUSIVE` row is never counted
  as PASS.
- Binding problems discard every row of that artifact, because stale evidence
  is not a result.
- The SourceLockV3 must use the bundle base and inspect every bound source at
  its current blob. No drift is accepted.

Proof artifacts are referenced as `path#sha256=<hex>` in `artifactRefs`. This
is the only way to pin artifact bytes without changing the schema.

`consumeM03FinalBundle(bundle, inputs, io, options?)` takes the published
bundle and its inputs manifest. It re-runs the full evaluation against current
bytes, then requires the bundle to equal the re-derived bundle exactly. If the
bundle was release-authorized, the same external authorization artifact, exact
final-input bytes, report bytes and trust-anchor input must be supplied again;
they are never embedded in or circularly signed by the bundle. The bundle's
own phases, cases, flags and gates are never trusted. Consumption fails for:
- an altered proof, lock, log, backend source or launcher executable;
- a removed phase or hold;
- a forged PASS;
- an enabled flag.

`publishM03FinalBundle` writes only an accepted bundle, only to a new
`docs/implementation/v3/M03-verification-final-<id>.json`. It never
overwrites a file and never writes the legacy record or the earlier bundles.

## Legacy and earlier records

- `M03-verification.json` (`outcome: PARTIAL`) is pinned by sha256 and kept
  byte-identical as history.
- That record is not an ImplementationEvidenceV3 shape. No migration is
  defined, and it is never counted as current evidence.
- The three earlier V3 bundles each parse with the shared schema and compute
  `PARTIAL`. None is PASS.

## Release authorization input

`ImplementationEvidenceV3` still has no field for reviewer or operator
identity, and `reviewerApproval` is still `literal(false)`. The separate
`M03FinalEvidenceReleaseAuthorizationV1` input defined by
`scripts/m03-release-authorization.ts` is therefore evaluated outside the
evidence bundle. It is not the runtime-composition `ApprovalRecord` and does
not authorize a launch. It only allows the release evaluator to count an exact
independent-review/operator-approved evidence input set.

The verifier requires:

- strict outer and signed-statement schemas with no unknown fields;
- RFC 8785 canonical statement bytes, with duplicate keys and floating-point
  numbers rejected;
- distinct configured `securityReview` and `operatorSourceLock` key ids and
  distinct trust-anchor public keys;
- Ed25519 signatures over role-separated canonical bytes;
- exact recomputed bindings for final-input bytes, source lock, native and
  packaged proof bytes, launcher bytes, bound source blobs, host-runtime
  blobs, OS release, and immutable review/operator report bytes;
- final-input bytes that decode to the same manifest object being evaluated,
  preventing one signed manifest from authorizing a different evaluated object;
- three distinct authorization/review/operator artifacts;
- validity window, revocation, key rotation/removal, rollback floor, and
  optional append-only replay audit;
- all technical evidence phases PASS before the authorization can count;
- verified report-command receipts because a PASS evidence phase requires
  command evidence.

Synthetic tests use generated keys only. They do not provision production HKLM
keys, establish organizational custody, perform independent review, approve a
source lock, accept real M03 evidence, or activate flags.

## Inputs still required for real acceptance

Even with the mechanism implemented, real M03 acceptance still requires exact
current-base technical evidence plus all of the following:

- a complete independent security review with precise findings, exceptions,
  and source hashes preserved as immutable bytes;
- an operator source-lock decision preserved as immutable bytes;
- real organizational key custody for distinct security-review and operator
  signing keys in an administrator-owned HKLM trust anchor;
- a valid signed release authorization for the exact final-input bytes and
  artifacts being evaluated;
- any required ledger/replay infrastructure;
- a separate, explicit activation decision for `security.executionProfilesV1`.

None of those is fabricated by the controller.

## Usage

```text
node --experimental-transform-types scripts/m03-final-evidence-controller.ts
node --experimental-transform-types scripts/m03-final-evidence-controller.ts --inputs <manifest.json> [--release-authorization <auth.json> --security-review-report <review.bytes> --operator-source-lock-report <operator.bytes>] [--write docs/implementation/v3/M03-verification-final-<id>.json] [--require-pass]
```

With no arguments it prints the legacy-record and earlier-bundle audit.

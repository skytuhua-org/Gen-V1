# M03 final ImplementationEvidenceV3 controller

Status: **controller only.** No final proof, no accepted bundle, and no
activation. `reviewerApproval` stays `false`. All three M03 host flags stay
off.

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
| `independent-security-review` | review and operator source-lock approval | always `HOLD_CONTRACT_SHAPE` (see below) |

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

`consumeM03FinalBundle(bundle, inputs, io)` takes the published bundle and its
inputs manifest. It re-runs the full evaluation against current bytes, then
requires the bundle to equal the re-derived bundle exactly. The bundle's own
phases, cases, flags and gates are never trusted. Consumption fails for:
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
  defined, so it holds at `HOLD_CONTRACT_SHAPE`.
- The three earlier V3 bundles each parse with the shared schema and compute
  `PARTIAL`. None is PASS.

## Holds (HOLD_CONTRACT_SHAPE)

1. **Independent review / approval identity.** ImplementationEvidenceV3 has no
   field for an independent security review or an operator source-lock
   approval, and `reviewerApproval` is `literal(false)`. The signed approval
   record is verified only at host composition, against the HKLM trust anchor.
   Until a maintainer-defined contract exists, the review phase stays BLOCKED,
   so no bundle can be accepted. The schema was not weakened.
2. **Legacy migration**, as above.

## Final inputs still missing

At main `c55168ae9` none of these exist:

- #3224 (host wiring with live revocation) merged, and the fence/wiring/
  lifecycle/backend suites run at that base.
- The 31-case repository native proof
  (`scripts/prove-windows-appcontainer-backend.ts`). It must be rerun as a
  standard user at the final merged base. The committed proof ran at
  `2ca58bd6`.
- A PASS receipt for that run that brackets the proof start and end times.
- The packaged-launcher proof regenerated at the final base by the hardened
  harness (#3232), with a bracketing receipt. The committed artifact is bound
  to `00a315f1` and to the pre-#3232 harness blob.
- The exact rebuilt launcher executable bytes.
- A SourceLockV3 for the final base that inspects all bound sources.
- Bounded, digest-bound receipts for every `validation-commands` row at that
  base.
- An independent security review and an operator source-lock approval, plus a
  contract able to express them (HOLD_CONTRACT_SHAPE).
- A separate, explicit activation decision for `security.executionProfilesV1`.

## Usage

```text
node --experimental-transform-types scripts/m03-final-evidence-controller.ts
node --experimental-transform-types scripts/m03-final-evidence-controller.ts --inputs <manifest.json> [--write docs/implementation/v3/M03-verification-final-<id>.json] [--require-pass]
```

With no arguments it prints the legacy-record and earlier-bundle audit.

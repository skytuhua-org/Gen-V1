# Native authority and residual T05 evidence

- Generator command: `pnpm exec tsx scripts/native-authority-evidence.ts --out docs/review-evidence/issue-3503/native-authority-residual-evidence.json --markdown docs/review-evidence/issue-3503/native-authority-residual-evidence.md`
- Generated: 2026-12-27T05:26:27.877Z
- Platform/Node: win32 / v24.14.0
- Git HEAD at generation: `ea3977fae42b9c414707f06606f2aa522044769d`
- Evidence class: command-bound current-source test matrix. This is not milestone acceptance, independent review, operator approval, activation or production-backend proof.

| Lane | Status | Commands | Boundary |
|---|---|---|---|
| `T02-SIGNED-SINGLE-USE-APPROVAL-DURABLE-RECEIPT` | PASS | `t02-positive-single-use-restart` | Direct Service host-operation lane using the production Service, ToolEffectLedger and actual current-user Windows DPAPI effect-key custody. |
| `T02-STALE-FORGED-GRANT-ZERO-DISPATCH` | PASS | `t02-stale-forged-zero-dispatch` | Authenticated grant verification at the real Service operation dispatch boundary with actual Windows DPAPI custody. |
| `T02-HARD-KILL-RESTART-EFFECT-COUNTS` | PASS | `t02-hard-kill-restart-counts` | Separate child processes are SIGKILLed inside real Store/ledger durability pauses, then independently recovered using actual Windows DPAPI effect-key custody. |
| `T02-CANCEL-LATE-PUBLICATION-RETENTION` | PASS | `t02-cancel-late-publication` | Real Service runtime cancellation, owner revocation, explicit post-cancel admission refusal with zero dispatch, late executor progress suppression and durable successful effect retention with actual Windows DPAPI custody. |
| `T05-NATIVE-SETTLEMENT` | PASS | `t05-native-settlement-worker`<br>`t02-hard-kill-restart-counts` | Runtime worker settlement authority plus native-custody tool-effect settlement after hard kill and restart. |
| `T05-CONCURRENT-ADVISORY-DENIAL` | PASS | `t05-concurrent-advisory-denial`<br>`t05-concurrent-advisory-cache-denial` | Asynchronous advisory lookups race package source mutation/interruption; unavailable or denied advisory results cannot mutate the installed package index or prior installation, and durable cache concurrency retains known-bad denials without granting trust. |
| `T05-LIVE-REVOCATION` | PASS | `t02-cancel-late-publication`<br>`t05-live-revocation-context-read`<br>`t05-live-revocation-agent-work`<br>`t05-live-revocation-secret-delivery` | Live owner revocation is observed across direct tool effects, awaited context reads, delegated agent work and real pending secret-delivery child teardown. |
| `T05-ACTUAL-LOADED-HOST-IDENTITY` | PASS | `t05-loaded-host-identity` | Production protected-host composition initializes/opens real current-user Windows DPAPI effect-key custody, preserves identity across restart and refuses signing after custody loss. |
| `T05-SECRET-DELIVERY-COVERAGE` | PASS | `t05-secret-positive-approved-delivery`<br>`t05-secret-delivery-coverage` | Positive signed-approval SecretRef delivery through the real approved operation lifecycle plus secret resolution races, approval lifetime accounting, integration reference contract and HTTP redaction/boundary tests execute as current-source command-bound evidence. |

## Commands

### `t02-positive-single-use-restart`

- Purpose: real Windows DPAPI effect-key custody signs, spends, persists and reopens one approved effect without redispatch
- Command: `"C:\\Program Files\\nodejs\\node.exe" node_modules\vitest\vitest.mjs run tests/native-authority-proof-v3.test.mjs -t "signed single-use" --maxWorkers=1`
- Exit: 0; duration: 25594 ms; started: 2026-12-27T05:21:09.308Z
- Test Files  1 passed (1)
- Tests  1 passed | 2 skipped (3)
- Passed tests counted as evidence: 1
- stderr tail: see JSON artifact
### `t02-stale-forged-zero-dispatch`

- Purpose: forged and stale authenticated grants are denied before host dispatch
- Command: `"C:\\Program Files\\nodejs\\node.exe" node_modules\vitest\vitest.mjs run tests/native-authority-proof-v3.test.mjs -t "forged and stale" --maxWorkers=1`
- Exit: 0; duration: 24157 ms; started: 2026-12-27T05:21:34.907Z
- Test Files  1 passed (1)
- Tests  1 passed | 2 skipped (3)
- Passed tests counted as evidence: 1
- stderr tail: see JSON artifact
### `t02-hard-kill-restart-counts`

- Purpose: actual hard-kill/restart effect counts at five durability boundaries with real Windows effect-key custody
- Command: `"C:\\Program Files\\nodejs\\node.exe" node_modules\vitest\vitest.mjs run tests/tool-effect-hard-crash-v3.test.mjs -t "actual Windows effect-key custody" --maxWorkers=1`
- Exit: 0; duration: 97057 ms; started: 2026-12-27T05:21:59.065Z
- Test Files  1 passed (1)
- Tests  5 passed | 10 skipped (15)
- Passed tests counted as evidence: 5
### `t02-cancel-late-publication`

- Purpose: live revocation prevents post-cancel admission and late publication while retaining the known counted effect
- Command: `"C:\\Program Files\\nodejs\\node.exe" node_modules\vitest\vitest.mjs run tests/native-authority-proof-v3.test.mjs -t "live revocation prevents new admission and late publication" --maxWorkers=1`
- Exit: 0; duration: 21984 ms; started: 2026-12-27T05:23:36.123Z
- Test Files  1 passed (1)
- Tests  1 passed | 2 skipped (3)
- Passed tests counted as evidence: 1
- stderr tail: see JSON artifact
### `t05-native-settlement-worker`

- Purpose: native worker settlement authority, replacement fencing and terminal ownership behavior
- Command: `"C:\\Program Files\\nodejs\\node.exe" node_modules\vitest\vitest.mjs run tests/runtime-worker-settlement.test.ts --maxWorkers=1`
- Exit: 0; duration: 36302 ms; started: 2026-12-27T05:23:58.108Z
- Test Files  1 passed (1)
- Tests  9 passed (9)
- Passed tests counted as evidence: 9
- stderr tail: see JSON artifact
### `t05-concurrent-advisory-denial`

- Purpose: asynchronous/concurrent advisory lookup failure, denial and source mutation cannot mutate installation authority
- Command: `"C:\\Program Files\\nodejs\\node.exe" node_modules\vitest\vitest.mjs run tests/plugin-advisory-composition-v3.test.ts --maxWorkers=1`
- Exit: 0; duration: 8359 ms; started: 2026-12-27T05:24:34.411Z
- Test Files  1 passed (1)
- Tests  7 passed (7)
- Passed tests counted as evidence: 7
- stderr tail: see JSON artifact
### `t05-concurrent-advisory-cache-denial`

- Purpose: durable advisory cache retains concurrent and stale known-bad denials without granting trust
- Command: `"C:\\Program Files\\nodejs\\node.exe" node_modules\vitest\vitest.mjs run tests/package-screening-cache-v3.test.ts -t "concurrently published denial|strictly newer fresh clean|retains a stale known-bad|known-bad denial even if" --maxWorkers=1`
- Exit: 0; duration: 2886 ms; started: 2026-12-27T05:24:42.770Z
- Test Files  1 passed (1)
- Tests  7 passed | 32 skipped (39)
- Passed tests counted as evidence: 7
### `t05-live-revocation-context-read`

- Purpose: owner revocation during an awaited host read prevents late bytes and releases only after settlement
- Command: `"C:\\Program Files\\nodejs\\node.exe" node_modules\vitest\vitest.mjs run tests/context-result-host.test.ts -t "revokes an owner during an awaited context read" --maxWorkers=1`
- Exit: 0; duration: 9960 ms; started: 2026-12-27T05:24:45.657Z
- Test Files  1 passed (1)
- Tests  1 passed | 43 skipped (44)
- Passed tests counted as evidence: 1
- stderr tail: see JSON artifact
### `t05-live-revocation-agent-work`

- Purpose: live parent revocation fences delegated dispatch and keeps late child results historical
- Command: `"C:\\Program Files\\nodejs\\node.exe" node_modules\vitest\vitest.mjs run tests/agent-work-v3.test.ts -t "revokes dispatch before cancelling children" --maxWorkers=1`
- Exit: 0; duration: 3703 ms; started: 2026-12-27T05:24:55.618Z
- Test Files  1 passed (1)
- Tests  1 passed | 79 skipped (80)
- Passed tests counted as evidence: 1
- stderr tail: see JSON artifact
### `t05-loaded-host-identity`

- Purpose: production protected-host composition loads actual Windows DPAPI effect-key custody across restart and refuses lost custody
- Command: `"C:\\Program Files\\nodejs\\node.exe" node_modules\vitest\vitest.mjs run tests/protected-effect-host-v3.test.mjs -t "actual product DPAPI custody" --maxWorkers=1`
- Exit: 0; duration: 17091 ms; started: 2026-12-27T05:24:59.322Z
- Test Files  1 passed (1)
- Tests  1 passed | 21 skipped (22)
- Passed tests counted as evidence: 1
- stderr tail: see JSON artifact
### `t05-secret-positive-approved-delivery`

- Purpose: positive SecretRef delivery through the real approved operation lifecycle reaches an owned child exactly once after signed approval
- Command: `"C:\\Program Files\\nodejs\\node.exe" node_modules\vitest\vitest.mjs run tests/context7-approved-operation-v3.test.mjs -t "delivers the exact configured credential once" --maxWorkers=1`
- Exit: 0; duration: 22048 ms; started: 2026-12-27T05:25:16.413Z
- Test Files  1 passed (1)
- Tests  1 passed | 22 skipped (23)
- Passed tests counted as evidence: 1
- stderr tail: see JSON artifact
### `t05-live-revocation-secret-delivery`

- Purpose: native loss, key revocation and Stop drain a real pending secret-delivery child while preserving uncertainty
- Command: `"C:\\Program Files\\nodejs\\node.exe" node_modules\vitest\vitest.mjs run tests/context7-approved-operation-v3.test.mjs -t "drains a real pending child" --maxWorkers=1`
- Exit: 0; duration: 29441 ms; started: 2026-12-27T05:25:38.461Z
- Test Files  1 passed (1)
- Tests  3 passed | 20 skipped (23)
- Passed tests counted as evidence: 3
- stderr tail: see JSON artifact
### `t05-secret-delivery-coverage`

- Purpose: secret reference resolution, approval lifetime, contract and HTTP redaction/boundary coverage
- Command: `"C:\\Program Files\\nodejs\\node.exe" node_modules\vitest\vitest.mjs run tests/secret-resolution-races-v3.test.ts tests/secret-approval-lifetime-v3.test.ts tests/integration-secret-reference-contract-v3.test.ts tests/integration-secret-reference-http-v3.test.ts --maxWorkers=1`
- Exit: 0; duration: 19722 ms; started: 2026-12-27T05:26:07.902Z
- Test Files  4 passed (4)
- Tests  51 passed (51)
- Passed tests counted as evidence: 51
- stderr tail: see JSON artifact

## Lane limitations

- `T02-SIGNED-SINGLE-USE-APPROVAL-DURABLE-RECEIPT`: Single Windows test host; no organizational signer custody, production HKLM trust anchor, multi-host proof or activation is claimed.
- `T02-STALE-FORGED-GRANT-ZERO-DISPATCH`: The forged/stale inputs are local test mutations; they are not a production signing-key compromise drill.
- `T02-HARD-KILL-RESTART-EFFECT-COUNTS`: Five representative durability boundaries are native-custody evidence; the complete ten-phase matrix remains separately covered with deterministic fixture signing.
- `T02-CANCEL-LATE-PUBLICATION-RETENTION`: The external effect is a controlled fixture write; it is not production provider or operating-system process confinement evidence.
- `T05-NATIVE-SETTLEMENT`: Runtime worker evidence uses controlled fake/native-worker protocol fixtures rather than production vendor credentials or an installed production model provider.
- `T05-CONCURRENT-ADVISORY-DENIAL`: Offline advisory database fixtures only; no live OSV/network advisory proof is claimed.
- `T05-LIVE-REVOCATION`: These are service-boundary authority lanes; they do not prove external operating-system process cleanup beyond owned fixture/child behavior.
- `T05-ACTUAL-LOADED-HOST-IDENTITY`: Only current-user DPAPI custody is covered. Organizational key custody and independent review are outside this evidence.
- `T05-SECRET-DELIVERY-COVERAGE`: Local integration fixtures only; no production provider credentials or live secret-backend network proof is used or claimed. The Context7 fixture substitutes only the ambient native path-guard lease while retaining real Store, signed admission, file hashes, SDK stdio and owned Node child behavior.

## Artifact limitations

- This artifact is command-bound current-source test evidence, not milestone acceptance, independent security review, operator approval, production activation or installed multi-host proof.
- No production provider credentials, default-off production flags or live network advisory/provider services are used.
- A PASS lane is bounded by its evidenceBoundary and limitations; it is not broader native, installed, organizational custody or production-backend proof.
- Evidence generation is Windows-only; skipped native tests never count as PASS because every command must record at least one passed test.
- Production input hashes are provenance for the Windows generation tree, not a merge freeze; merge-time behavior remains gated by CI execution of the referenced tests.
- The repository root is shown as <repo> in working directories and test output to omit the local checkout path.

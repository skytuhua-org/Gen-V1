# Native authority and residual T05 evidence

- Generator command: `pnpm exec tsx scripts/native-authority-evidence.ts --out docs/review-evidence/issue-3503/native-authority-residual-evidence.json --markdown docs/review-evidence/issue-3503/native-authority-residual-evidence.md`
- Generated: 2026-12-12T00:47:55.325Z
- Platform/Node: win32 / v24.22.2
- Git HEAD at generation: `1bf56bf280c01c43ceefc251ba9ee5ccc58416c0`
- Evidence class: command-bound current-source test matrix. This is not milestone acceptance, independent review, operator approval, activation or production-backend proof.

| Lane | Status | Commands | Boundary |
|---|---|---|---|
| `T02-SIGNED-SINGLE-USE-APPROVAL-DURABLE-RECEIPT` | PASS | `t02-positive-single-use-restart` | Direct Service host-operation lane using the production Service, ToolEffectLedger and actual current-user Windows DPAPI effect-key custody. |
| `T02-STALE-FORGED-GRANT-ZERO-DISPATCH` | PASS | `t02-stale-forged-zero-dispatch` | Authenticated grant verification at the real Service operation dispatch boundary with actual Windows DPAPI custody. |
| `T02-HARD-KILL-RESTART-EFFECT-COUNTS` | PASS | `t02-hard-kill-restart-counts` | Separate child processes are SIGKILLed inside real Store/ledger durability pauses, then independently recovered using actual Windows DPAPI effect-key custody. |
| `T02-CANCEL-LATE-PUBLICATION-RETENTION` | PASS | `t02-cancel-late-publication` | Real Service runtime cancellation, owner revocation, late executor progress suppression and durable successful effect retention with actual Windows DPAPI custody. |
| `T05-NATIVE-SETTLEMENT` | PASS | `t05-native-settlement-worker`<br>`t02-hard-kill-restart-counts` | Runtime worker settlement authority plus native-custody tool-effect settlement after hard kill and restart. |
| `T05-CONCURRENT-ADVISORY-DENIAL` | PASS | `t05-concurrent-advisory-denial` | Asynchronous advisory lookups race package source mutation/interruption; unavailable or denied advisory results cannot mutate the installed package index or prior installation. |
| `T05-LIVE-REVOCATION` | PASS | `t02-cancel-late-publication`<br>`t05-live-revocation-context-read`<br>`t05-live-revocation-agent-work` | Live owner revocation is observed across direct tool effects, awaited context reads and delegated agent work. |
| `T05-ACTUAL-LOADED-HOST-IDENTITY` | PASS | `t05-loaded-host-identity` | Production protected-host composition initializes/opens real current-user Windows DPAPI effect-key custody, preserves identity across restart and refuses signing after custody loss. |
| `T05-SECRET-DELIVERY-COVERAGE` | PASS | `t05-secret-delivery-coverage` | Secret resolution races, approval lifetime accounting, integration reference contract and HTTP redaction/boundary tests execute as a current-source command-bound group. |

## Commands

### `t02-positive-single-use-restart`

- Purpose: real Windows DPAPI effect-key custody signs, spends, persists and reopens one approved effect without redispatch
- Command: `C:\hostedtoolcache\node\24.22.2\x64\node.exe node_modules\vitest\vitest.mjs run tests/native-authority-proof-v3.test.mjs -t "signed single-use" --maxWorkers=1`
- Exit: 0; duration: 15214 ms; started: 2026-12-12T00:45:21.794Z
- Test Files  1 passed (1)
- Tests  1 passed | 2 skipped (3)
### `t02-stale-forged-zero-dispatch`

- Purpose: forged and stale authenticated grants are denied before host dispatch
- Command: `C:\hostedtoolcache\node\24.22.2\x64\node.exe node_modules\vitest\vitest.mjs run tests/native-authority-proof-v3.test.mjs -t "forged and stale" --maxWorkers=1`
- Exit: 0; duration: 12710 ms; started: 2026-12-12T00:45:37.009Z
- Test Files  1 passed (1)
- Tests  1 passed | 2 skipped (3)
### `t02-hard-kill-restart-counts`

- Purpose: actual hard-kill/restart effect counts at five durability boundaries with real Windows effect-key custody
- Command: `C:\hostedtoolcache\node\24.22.2\x64\node.exe node_modules\vitest\vitest.mjs run tests/tool-effect-hard-crash-v3.test.mjs -t "actual Windows effect-key custody" --maxWorkers=1`
- Exit: 0; duration: 89247 ms; started: 2026-12-12T00:45:49.719Z
- Test Files  1 passed (1)
- Tests  5 passed | 10 skipped (15)
### `t02-cancel-late-publication`

- Purpose: live revocation prevents late publication while retaining the known counted effect
- Command: `C:\hostedtoolcache\node\24.22.2\x64\node.exe node_modules\vitest\vitest.mjs run tests/native-authority-proof-v3.test.mjs -t "live revocation prevents late publication" --maxWorkers=1`
- Exit: 0; duration: 12753 ms; started: 2026-12-12T00:47:18.966Z
- Test Files  1 passed (1)
- Tests  1 passed | 2 skipped (3)
### `t05-native-settlement-worker`

- Purpose: native worker settlement authority, replacement fencing and terminal ownership behavior
- Command: `C:\hostedtoolcache\node\24.22.2\x64\node.exe node_modules\vitest\vitest.mjs run tests/runtime-worker-settlement.test.ts --maxWorkers=1`
- Exit: 0; duration: 2342 ms; started: 2026-12-12T00:47:31.719Z
- Test Files  1 passed (1)
- Tests  9 passed (9)
### `t05-concurrent-advisory-denial`

- Purpose: asynchronous/concurrent advisory lookup failure, denial and source mutation cannot mutate installation authority
- Command: `C:\hostedtoolcache\node\24.22.2\x64\node.exe node_modules\vitest\vitest.mjs run tests/plugin-advisory-composition-v3.test.ts --maxWorkers=1`
- Exit: 0; duration: 931 ms; started: 2026-12-12T00:47:34.061Z
- Test Files  1 passed (1)
- Tests  7 passed (7)
### `t05-live-revocation-context-read`

- Purpose: owner revocation during an awaited host read prevents late bytes and releases only after settlement
- Command: `C:\hostedtoolcache\node\24.22.2\x64\node.exe node_modules\vitest\vitest.mjs run tests/context-result-host.test.ts -t "revokes an owner during an awaited context read" --maxWorkers=1`
- Exit: 0; duration: 2273 ms; started: 2026-12-12T00:47:34.993Z
- Test Files  1 passed (1)
- Tests  1 passed | 43 skipped (44)
### `t05-live-revocation-agent-work`

- Purpose: live parent revocation fences delegated dispatch and keeps late child results historical
- Command: `C:\hostedtoolcache\node\24.22.2\x64\node.exe node_modules\vitest\vitest.mjs run tests/agent-work-v3.test.ts -t "revokes dispatch before cancelling children" --maxWorkers=1`
- Exit: 0; duration: 822 ms; started: 2026-12-12T00:47:37.266Z
- Test Files  1 passed (1)
- Tests  1 passed | 79 skipped (80)
### `t05-loaded-host-identity`

- Purpose: production protected-host composition loads actual Windows DPAPI effect-key custody across restart and refuses lost custody
- Command: `C:\hostedtoolcache\node\24.22.2\x64\node.exe node_modules\vitest\vitest.mjs run tests/protected-effect-host-v3.test.mjs -t "actual product DPAPI custody" --maxWorkers=1`
- Exit: 0; duration: 13199 ms; started: 2026-12-12T00:47:38.088Z
- Test Files  1 passed (1)
- Tests  1 passed | 21 skipped (22)
- stderr tail: see JSON artifact
### `t05-secret-delivery-coverage`

- Purpose: secret reference resolution, approval lifetime, contract and HTTP redaction/boundary coverage
- Command: `C:\hostedtoolcache\node\24.22.2\x64\node.exe node_modules\vitest\vitest.mjs run tests/secret-resolution-races-v3.test.ts tests/secret-approval-lifetime-v3.test.ts tests/integration-secret-reference-contract-v3.test.ts tests/integration-secret-reference-http-v3.test.ts --maxWorkers=1`
- Exit: 0; duration: 4018 ms; started: 2026-12-12T00:47:51.287Z
- Test Files  4 passed (4)
- Tests  51 passed (51)

## Lane limitations

- `T02-SIGNED-SINGLE-USE-APPROVAL-DURABLE-RECEIPT`: Single Windows test host; no organizational signer custody, production HKLM trust anchor, multi-host proof or activation is claimed.
- `T02-STALE-FORGED-GRANT-ZERO-DISPATCH`: The forged/stale inputs are local test mutations; they are not a production signing-key compromise drill.
- `T02-HARD-KILL-RESTART-EFFECT-COUNTS`: Five representative durability boundaries are native-custody evidence; the complete ten-phase matrix remains separately covered with deterministic fixture signing.
- `T02-CANCEL-LATE-PUBLICATION-RETENTION`: The external effect is a controlled fixture write; it is not production provider or operating-system process confinement evidence.
- `T05-NATIVE-SETTLEMENT`: Runtime worker evidence uses controlled fake/native-worker protocol fixtures rather than production vendor credentials or an installed production model provider.
- `T05-CONCURRENT-ADVISORY-DENIAL`: Offline advisory database fixtures only; no live OSV/network advisory proof is claimed.
- `T05-LIVE-REVOCATION`: These are service-boundary authority lanes; they do not prove external operating-system process cleanup beyond owned fixture/child behavior.
- `T05-ACTUAL-LOADED-HOST-IDENTITY`: Current-user DPAPI custody only; no organizational key custody, production HKLM trust anchor, independent review or activation is claimed.
- `T05-SECRET-DELIVERY-COVERAGE`: Local integration fixtures only; no production provider credentials or live secret-backend network proof is used or claimed.

## Artifact limitations

- This artifact is command-bound current-source test evidence, not milestone acceptance, independent security review, operator approval, production activation or installed multi-host proof.
- No production provider credentials, default-off production flags or live network advisory/provider services are used.
- A PASS lane is bounded by its evidenceBoundary and limitations; it is not broader native, installed, organizational custody or production-backend proof.

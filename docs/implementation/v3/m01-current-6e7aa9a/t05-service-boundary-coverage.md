# T05 service-boundary observed coverage matrix

Evidence sources: exact-base merge-group run 46935890372 at 6e7aa9a09d2fd9b29a72fb404c3a9d500a46df52, exact push Linux run 46945969909, and merged strict M10 actual-host evidence already present on the execution base. A file is OBSERVED only when exact evidence shows it passing or explicitly skipped; this matrix does not claim complete T05 acceptance.

| Required lane | Observed test/evidence | Lane | Result |
|---|---|---:|---|
| Tool registry validation: unsupported roles, unknown/unclassified risk, executor binding, approval path | `tests/tool-registry-validation-v3.test.ts` | unit shard 2/4 | PASS |
| Tool authority duplicate registration and role schema rejection | `tests/tool-authority-v3.test.ts` | unit shard 2/4 | PASS |
| Positive host-owned admission, deny/cancel/history, approval consumption and owner archive behavior | `tests/tool-effects-v3.test.ts` | unit shard 2/4 | PASS |
| Admission owner race and unchanged admitted owner single dispatch | `tests/tool-effect-admission-owner-race-v3.test.mjs` | unit shard 3/4 | PASS |
| Approval review/approval surfaces | `tests/tool-effect-approval-review-v3.test.mjs` | unit shard 2/4 | PASS |
| Authenticated issuance, custody, restart and single-spend grant behavior | `tests/tool-effect-authentication-v3.test.mjs` | unit shard 4/4 | PASS |
| Operation owner binding and account/workspace transitions | `tests/tool-effect-operation-owner-v3.test.ts` | unit shard 1/4 | PASS |
| Immutable snapshot paging, cursor/scope rejection and owner movement | `tests/tool-effect-snapshot-v3.test.ts` | unit shard 4/4 | PASS |
| Public projection without private commitments | `tests/tool-effect-public-projection-v3.test.mjs` | unit shard 2/4 | PASS |
| Read owner authorization | `tests/tool-effect-read-owner-v3.test.ts` | unit shard 2/4 | PASS |
| Replay authority under changed schema, denied role, stopped run and approval changes | `tests/tool-effect-replay-authority-v3.test.ts` | unit shard 3/4 | PASS |
| Replay owner dedupe and mismatched dispatch prevention | `tests/tool-effect-replay-owner-v3.test.ts` | unit shard 4/4 | PASS |
| Direct Service operation/project trust admission and history | `tests/operation-project-trust-v3.test.ts` | unit shard 1/4 | PASS |
| HTTP operation/project trust boundary | `tests/operation-project-trust-http-v3.test.ts` | unit shard 1/4 | PASS |
| Project trust verification races | `tests/project-trust-verification-races-v3.test.mjs` | unit shard 1/4 | PASS |
| Secret resolver revocation, expiry and single-use approval races | `tests/secret-resolution-races-v3.test.ts` | unit shard 3/4 | PASS |
| Secret approval lifetime | `tests/secret-approval-lifetime-v3.test.ts` | unit shard 4/4 | PASS |
| Secret reference contract | `tests/integration-secret-reference-contract-v3.test.ts` | unit shard 1/4 | PASS |
| Secret reference HTTP redaction/boundary | `tests/integration-secret-reference-http-v3.test.ts` | unit shard 4/4 | PASS |
| Managed-child pure backend-selection/admission negative controls | `tests/managed-child-approval-flow-v3.test.ts` first test | current unit lane | PASS; native end-to-end test remains environment-gated |
| Background-work drawer loading, empty, unavailable, offline, cancelled, stale/error and dismissal states | `logs/m10-current/t05-actual-host-r10-owner-browser.log` and related M10 evidence | actual host/browser | PASS |
| Background-work keyboard focus identity and control focus preservation | `logs/m10-current/t05-r10-focus-final-host.log`, `t05-r10-focus-final-direct.log` | actual host/browser | PASS |
| IME composition Enter/Escape behavior | M10 R10 browser evidence | actual host/browser | PASS; installed OS IME/native receipt remains separate |
| Owner-local draft preservation across refresh and non-transfer across owner dimensions | M10 R10 owner/browser evidence | actual host/browser | PASS |
| Mutation/collection-count assertions for submit, decline, cancel, dismissal, stale and replay paths | M10 R10 owner/browser evidence using store collection lengths | actual host/browser | PASS for observed paths |

## Explicit gaps

- A per-entry positive plus deny/cancel/history table for every supported host entry is still absent; unobservable native calls remain COVERAGE_GAP.
- Final native managed-child authority/cancel proof remains environment-gated on the exact independently approved backend/configuration and is NOT_RUN here.
- Installed OS IME and native human-delivery receipts are NOT_RUN; browser IME evidence is not relabeled as installed native proof.
- T05 remains PARTIAL for native settlement, concurrent advisory denial, live revocation, actual loaded host identity and secret-delivery coverage identified by the independent ledger.
- This matrix records existing passing/skipped coverage only; it does not implement or repair M02/M03 behavior.

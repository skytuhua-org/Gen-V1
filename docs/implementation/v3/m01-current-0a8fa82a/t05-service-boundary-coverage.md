# T05 service-boundary observed coverage matrix

Evidence source: exact-base merge-group run 46784054810 at 0a8fa82a5dc0bfc44dcb2ef4d5f0f28ed9ee364b. A file is OBSERVED only when the shard or browser log shows that exact file passing or explicitly skipped; this is not an all-tools badge and does not complete unobserved UI/native lanes.

| Required lane | Observed test file | Lane | Result |
|---|---|---:|---|
| Tool registry validation: unsupported roles, unknown/unclassified risk, executor binding, approval path | `tests/tool-registry-validation-v3.test.ts` | unit shard 2/4 | PASS (13 tests) |
| Tool authority duplicate registration and role schema rejection | `tests/tool-authority-v3.test.ts` | unit shard 2/4 | PASS (6 tests) |
| Positive host-owned admission, deny/cancel/history, approval consumption and owner archive behavior | `tests/tool-effects-v3.test.ts` | unit shard 2/4 | PASS (15 tests) |
| Admission owner race and unchanged admitted owner single dispatch | `tests/tool-effect-admission-owner-race-v3.test.mjs` | unit shard 3/4 | PASS (2 tests) |
| Approval review/approval surfaces | `tests/tool-effect-approval-review-v3.test.mjs` | unit shard 2/4 | PASS (2 tests) |
| Authenticated issuance, custody, restart and single-spend grant behavior | `tests/tool-effect-authentication-v3.test.mjs` | unit shard 4/4 | PASS (38 tests) |
| Operation owner binding and account/workspace transitions | `tests/tool-effect-operation-owner-v3.test.ts` | unit shard 1/4 | PASS (12 tests) |
| Immutable snapshot paging, cursor/scope rejection and owner movement | `tests/tool-effect-snapshot-v3.test.ts` | unit shard 4/4 | PASS (18 tests) |
| Public projection without private commitments | `tests/tool-effect-public-projection-v3.test.mjs` | unit shard 2/4 | PASS (5 tests) |
| Read owner authorization | `tests/tool-effect-read-owner-v3.test.ts` | unit shard 2/4 | PASS (14 tests) |
| Replay authority under changed schema, denied role, stopped run and approval changes | `tests/tool-effect-replay-authority-v3.test.ts` | unit shard 3/4 | PASS (12 tests) |
| Replay owner dedupe and mismatched dispatch prevention | `tests/tool-effect-replay-owner-v3.test.ts` | unit shard 4/4 | PASS (11 tests) |
| Direct Service operation/project trust admission and history | `tests/operation-project-trust-v3.test.ts` | unit shard 1/4 | PASS (29 tests) |
| HTTP operation/project trust boundary | `tests/operation-project-trust-http-v3.test.ts` | unit shard 1/4 | PASS (7 tests) |
| Project trust verification races | `tests/project-trust-verification-races-v3.test.mjs` | unit shard 1/4 | PASS (4 tests) |
| Secret resolver revocation, expiry and single-use approval races | `tests/secret-resolution-races-v3.test.ts` | unit shard 3/4 | PASS (6 tests) |
| Secret approval lifetime | `tests/secret-approval-lifetime-v3.test.ts` | unit shard 4/4 | PASS (22 tests) |
| Secret reference contract | `tests/integration-secret-reference-contract-v3.test.ts` | unit shard 1/4 | PASS (13 tests) |
| Secret reference HTTP redaction/boundary | `tests/integration-secret-reference-http-v3.test.ts` | unit shard 4/4 | PASS (6 tests) |
| Managed-child approval flow | `tests/managed-child-approval-flow-v3.test.ts` | unit shard 3/4 | SKIPPED (1 test skipped); PR #3108 remains open without independent approval |
| Actual browser action-details unavailable/error evidence | `tests/e2e/tool-effect-details.spec.ts` failed-evidence case | browser root suite | PASS |
| Actual browser absent-ledger coverage note | `tests/e2e/tool-effect-details.spec.ts` absent-record case | browser root suite | PASS |
| Actual browser uncertain action refresh | `tests/e2e/tool-effect-details.spec.ts` uncertain-dispatch case | browser root suite | PASS |
| Actual browser stale response/owner-change rejection | `tests/e2e/tool-effect-details.spec.ts` late-response owner-change case | browser root suite | PASS |
| Actual browser model-change stale observation discard | `tests/e2e/tool-effect-details.spec.ts` model-change case | browser root suite | PASS |
| Actual browser positive host effect durable receipt | `tests/e2e/tool-effects-host.spec.ts` approved-file-replacement case | browser root suite | PASS |

## Explicit gaps

- Model/tool annotation non-interference is not separately proven by a named observation beyond registry rejection of unknown approval policy `annotation`.
- The observed browser cases are genuine actual-host evidence, but they are not the complete consolidated T05 UI matrix: loading, empty, denied, offline and cancelled drawer states; complete keyboard focus/return coverage; IME composition; owner-local draft preservation across reload and owner changes; and mutation-count assertions remain unproven as a consolidated lane.
- Managed-child authority/cancel proof remains unresolved while its exact test is skipped and PR #3108 remains unmerged without independent approval.
- Every supported host entry does not yet have a per-entry positive plus deny/cancel/history table; unobservable native calls remain COVERAGE_GAP.
- This matrix records existing passing/skipped coverage only; it does not implement or repair M02/M03 behavior.

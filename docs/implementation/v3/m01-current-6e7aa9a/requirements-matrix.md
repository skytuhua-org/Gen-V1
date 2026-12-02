# M01 current-source requirements matrix

Execution base: `6e7aa9a09d2fd9b29a72fb404c3a9d500a46df52`

| Requirement lane | Status | Evidence |
|---|---|---|
| `core.source-custody` | PASS | worktree-isolated: PASS; execution-base-pinned: PASS; origin-verified: PASS; audit-ancestor-verified: PASS; source-lock-current: PASS; original-checkout-preserved: PASS; current-main-compared: PASS; no-product-activation: PASS; custody-negative-fixtures: PASS; finite-host-registry: PASS; no-requalification-by-hash-substitution: PASS |
| `core.compatibility` | PASS | node-version: PASS; package-manager-version: PASS; frozen-lockfile-install: PASS; dependency-contract-tests: PASS |
| `core.contracts` | PASS | widget-build: PASS; typecheck-local: PASS; lint-local: PASS; production-build-local: PASS; typecheck-merge-group: PASS; lint-merge-group: PASS; production-build-merge-group: PASS; ui-guard-merge-group: PASS |
| `integration.offline-benchmarks` | PASS | fixture-cancellation: PASS; fixture-concurrent-edits: PASS; fixture-large-ui-history: PASS; fixture-long-session: PASS; fixture-memory-conflict: PASS; fixture-oversized-output: PASS; fixture-tool-catalog-100: PASS; fixture-tool-catalog-500: PASS; fixed-seed-control-reproducibility: PASS; oversized-output: PASS; memory-conflict: PASS; concurrent-edits: PASS; cancellation: PASS; offline-scope-honest: PASS |
| `integration.unit-baseline` | PASS | merge-group-unit-shard-1: PASS; merge-group-unit-shard-2: PASS; merge-group-unit-shard-3: PASS; merge-group-unit-shard-4: PASS; focused-m01-matrix: PASS; push-linux-tests: PASS; local-full-pnpm-test: PASS |
| `integration.browser-baseline` | PASS | split-workspace: PASS; browser-suite-project-memory: PASS; browser-suite-project-memory-host: PASS; browser-suite-usage-context: PASS; browser-suite-frontend-refinement: PASS; browser-suite-inbox-controls: PASS; browser-suite-root: PASS |
| `platform.native-installed` | PASS | desktop-build: PASS; hermes-source-contract: PASS; hermes-atomic-controls: PASS; hermes-source-worker: PASS; memory-native-checkpoint: PASS; installed-desktop-package: PASS; installed-single-install-acceptance-combined: PASS |
| `integration.eval-manifest-control` | PASS | manifest-only-without-host-model: PASS; nonzero-exit-recorded-honestly: PASS; live-authorization-inventory: PASS |
| `acceptance.remaining-gates` | BLOCKED | paired-live-workload-cost: NOT_RUN; t05-registry-validation-and-authority-negative-controls: PASS; t05-operation-admission-authentication-replay-snapshots: PASS; t05-ui-state-matrix: PASS; t05-per-entry-complete-coverage: NOT_RUN; standalone-native-authority-proof: NOT_RUN |

## Source drift disposition

- `docs/architecture.md`: `ee3afd4ceb16499595e33d1cc3e54789c1908ed6` → `d5a084b694ceeb64ba2500d8904dbf1eeff5d4e6`; accepted current-main dependency drift locked at the execution base.
- `package.json`: `e23c7af0885390e7fd4a5c11db550f4ae2734ab1` → `8817cd57409c08e34f3816426ab6f806ad6d9c8b`; accepted current-main dependency drift locked at the execution base.
- `packages/capabilities/process.ts`: `488307541c9049a7049dcdbe46fa31536eb5efc6` → `640c6ee7e01645fb02c302fb7aabf819f64c49f6`; accepted current-main dependency drift locked at the execution base.
- `packages/contracts/index.ts`: `b6671dfb6a78418b11bee7288f8074fc64d831e6` → `17b92d73bba787477254c507ebb617512dc29588`; accepted current-main dependency drift locked at the execution base.
- `packages/contracts/preferences.ts`: `1e5a97b1b79f5790ac936466a02a53d0a3766a5c` → `7e5020822d385cc0c325d90e08b33ce7806b836b`; accepted current-main dependency drift locked at the execution base.
- `packages/core/capability-flags.ts`: `bd5ccc93e5ced710e6abeb4d91aafd4cd985d840` → `9662560799baaa38e9db8f062e9acdd80f1fee24`; accepted current-main dependency drift locked at the execution base.
- `packages/core/host-flags.ts`: `917d7b93be01798183253b71f3a890e381dd3319` → `28e15ab127fb5777a934a435f7df8c070ee79772`; accepted current-main dependency drift locked at the execution base.
- `packages/core/service.ts`: `eba52ff9a05bb6ac3cec1d64815042211618ae55` → `71d5504889db075aacc5ccfa0735d959ff6accab`; accepted current-main dependency drift locked at the execution base.
- `packages/storage/store.ts`: `6fcbeb5dcf1842d05e12e73f642c50e1c69dc502` → `79795e93ffadc45a2f38b4ae5d217029d41f0e85`; accepted current-main dependency drift locked at the execution base.
- `pnpm-lock.yaml`: `6ad62ffc1692d6c062ee93160be59b1bb204b32c` → `5876523185128d0f7370e2f52f5babff06d340b0`; accepted current-main dependency drift locked at the execution base.
- `scripts/browser-suites.ts`: `29d44224add7a88827df65df35f1101387cbe247` → `12f2ee14d58459493ffeec5b327f26c9a11ff0df`; accepted current-main dependency drift locked at the execution base.
- `scripts/research-baseline.ts`: `39379359b60c10d0b89d6099df8880a97456132f` → `3c8a6cd78ada9f975f6fa5f0929d3c74968e742c`; accepted current-main dependency drift locked at the execution base.
- `scripts/verify-readiness.ts`: `50f606625d853cb2e0a7bf51fc3cb758148c1a33` → `4df875f95707ea84e3a2ccca8517c81bcfa2a8b1`; accepted current-main dependency drift locked at the execution base.
- `tests/build-runner.test.ts`: `5a84db77dd1bae8ca34d3e0ed7596415420d48d9` → `77ae7e25f4c1295e7eb19170d0fd163bf8d582ea`; accepted current-main dependency drift locked at the execution base.
- `tests/capabilities.test.ts`: `d69899a869ab814be517c79e76e8004e6d15b94d` → `dcded42571324d82307cfde67d05d1c9d3736645`; accepted current-main dependency drift locked at the execution base.
- `vitest.config.ts`: `d71e0f2cf435de401a10f21807fde03618426124` → `92af121b081157b996b94d5c927605e6acd2d8be`; accepted current-main dependency drift locked at the execution base.

## Explicit non-claims

- Offline benchmark receipts are OFFLINE_CORE_ONLY.
- No live model/provider/account invocation was performed or claimed.
- No capability/host flag was enabled.

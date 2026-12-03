# M01 current-source requirements matrix

Execution base: `0a8fa82a5dc0bfc44dcb2ef4d5f0f28ed9ee364b`

| Requirement lane | Status | Evidence |
|---|---|---|
| `core.source-custody` | PASS | worktree-isolated: PASS; execution-base-pinned: PASS; origin-verified: PASS; audit-ancestor-verified: PASS; source-lock-current: PASS; original-checkout-preserved: PASS; current-main-compared: PASS; no-product-activation: PASS; custody-negative-fixtures: PASS; finite-host-registry: PASS; no-requalification-by-hash-substitution: PASS |
| `core.compatibility` | PASS | node-version: PASS; package-manager-version: PASS; frozen-lockfile-install: PASS; dependency-contract-tests: PASS |
| `core.contracts` | PASS | widget-build: PASS; typecheck-local: PASS; lint-local: PASS; production-build-local: PASS; typecheck-merge-group: PASS; lint-merge-group: PASS; production-build-merge-group: PASS; ui-guard-merge-group: PASS |
| `integration.offline-benchmarks` | PASS | fixture-cancellation: PASS; fixture-concurrent-edits: PASS; fixture-large-ui-history: PASS; fixture-long-session: PASS; fixture-memory-conflict: PASS; fixture-oversized-output: PASS; fixture-tool-catalog-100: PASS; fixture-tool-catalog-500: PASS; fixed-seed-control-reproducibility: PASS; oversized-output: PASS; memory-conflict: PASS; concurrent-edits: PASS; cancellation: PASS; offline-scope-honest: PASS |
| `integration.unit-baseline` | FAIL | merge-group-unit-shard-1: PASS; merge-group-unit-shard-2: PASS; merge-group-unit-shard-3: PASS; merge-group-unit-shard-4: PASS; focused-m01-matrix: PASS; push-linux-tests: PASS; local-full-pnpm-test: FAIL |
| `integration.browser-baseline` | PASS | split-workspace: PASS; browser-suite-project-memory: PASS; browser-suite-project-memory-host: PASS; browser-suite-usage-context: PASS; browser-suite-frontend-refinement: PASS; browser-suite-inbox-controls: PASS; browser-suite-root: PASS |
| `platform.native-installed` | PASS | desktop-build: PASS; hermes-source-contract: PASS; hermes-atomic-controls: PASS; hermes-source-worker: PASS; memory-native-checkpoint: PASS; installed-desktop-package: PASS; installed-single-install-acceptance-combined: PASS |
| `integration.eval-manifest-control` | PASS | manifest-only-without-host-model: PASS; nonzero-exit-recorded-honestly: PASS; live-authorization-inventory: PASS |
| `acceptance.remaining-gates` | BLOCKED | paired-live-workload-cost: NOT_RUN; t05-registry-validation-and-authority-negative-controls: PASS; t05-operation-admission-authentication-replay-snapshots: PASS; t05-ui-state-matrix: NOT_RUN; t05-per-entry-complete-coverage: NOT_RUN; standalone-native-authority-proof: NOT_RUN |

## Source drift disposition

- `package.json`: `e23c7af0885390e7fd4a5c11db550f4ae2734ab1` → `f39b706a0c7d7366654d35b1a524d39f79a9306a`; accepted current-main dependency drift locked at the execution base.
- `packages/capabilities/process.ts`: `488307541c9049a7049dcdbe46fa31536eb5efc6` → `640c6ee7e01645fb02c302fb7aabf819f64c49f6`; accepted current-main dependency drift locked at the execution base.
- `packages/contracts/index.ts`: `b6671dfb6a78418b11bee7288f8074fc64d831e6` → `cf857755f035077b1664cef2fe1f0e03b3bf2cc1`; accepted current-main dependency drift locked at the execution base.
- `packages/contracts/preferences.ts`: `1e5a97b1b79f5790ac936466a02a53d0a3766a5c` → `72932c2d8927ed925b4d5862ab4ca9d8ae567532`; accepted current-main dependency drift locked at the execution base.
- `packages/core/service.ts`: `eba52ff9a05bb6ac3cec1d64815042211618ae55` → `5ad24bad2f6baa95c56906acd40cc2b4953a5230`; accepted current-main dependency drift locked at the execution base.
- `packages/storage/store.ts`: `6fcbeb5dcf1842d05e12e73f642c50e1c69dc502` → `79795e93ffadc45a2f38b4ae5d217029d41f0e85`; accepted current-main dependency drift locked at the execution base.
- `pnpm-lock.yaml`: `6ad62ffc1692d6c062ee93160be59b1bb204b32c` → `6eb03da62ef4576ba9f6a8b79560ea4960730052`; accepted current-main dependency drift locked at the execution base.
- `scripts/browser-suites.ts`: `29d44224add7a88827df65df35f1101387cbe247` → `4d9809eb5abd3fd6d8937acca50f0cbe8a664040`; accepted current-main dependency drift locked at the execution base.
- `scripts/verify-readiness.ts`: `50f606625d853cb2e0a7bf51fc3cb758148c1a33` → `4df875f95707ea84e3a2ccca8517c81bcfa2a8b1`; accepted current-main dependency drift locked at the execution base.

## Explicit non-claims

- Offline benchmark receipts are OFFLINE_CORE_ONLY.
- No live model/provider/account invocation was performed or claimed.
- No capability/host flag was enabled.

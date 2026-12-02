# M01 requirement-to-code-to-test matrix

Base: `c2b36463d17d3b211111a37ad38ef83f45611379`  
Evidence bundle: `M01-current-c2b36463`  
Scope: evidence baseline and evaluation laboratory only. No product capability was enabled and the agent loop was not changed.

## Requirement matrix

| Requirement | Code / artifact | Verification |
|---|---|---|
| Record source root, origin, base SHA, audit ancestry, and preserve the original checkout | `docs/implementation/v3/m01-2026-11-30/source-lock.json` | `src-01` through `src-06` command evidence in `verification.json` |
| ImplementationEvidenceV3 schema, strict command evidence, expected-negative distinction, and bundle validation | `packages/contracts/implementation-evidence.ts` | `tests/research-baseline.test.ts`, `tests/evidence-aggregation-v3.test.ts` |
| Host-owned recorded child-process runner with argv, cwd, bounded logs, deadlines, cancellation, cleanup, Unicode/space paths, and no `.cmd` shim misuse | `scripts/research-baseline.ts`, `packages/capabilities/process.ts` | `tests/research-baseline.test.ts`, `tests/baseline-command-timeout-v3.test.ts`, `tests/capabilities.test.ts` |
| SourceLockV3 ancestry/drift and dependency-contract admission | `scripts/research-baseline.ts`, `scripts/run-dependency-contracts.ts`, `docs/implementation/v3/m01-2026-11-30/source-lock.json` | `tests/source-lock-ancestry-v3.test.ts`, `tests/source-lock-drift-v3.test.ts`, `tests/dependency-contract-execution-v3.test.ts` |
| Dependency-contract execution receipt | `docs/implementation/v3/m01-2026-11-30/dependency-compatibility.json` | PASS: 59 assertions passed, 0 failed, 0 unexecuted |
| Frozen compatibility baseline: declared Node/pnpm, install, typecheck, lint, production build | `package.json`, `pnpm-lock.yaml` | `core-*` command evidence in `verification.json` |
| Regression source-to-test selection, rename/delete/unmapped/malicious-path handling | `scripts/select-regression-tests.ts` | `tests/regression-selection.test.ts`, `tests/regression-selection-keys-v3.test.ts` |
| Deterministic crash/race controls with fixed seeds and effect counts | `scripts/research-baseline.ts` fixtures | `tests/research-baseline.test.ts` |
| Offline paired benchmark fixtures for long sessions, 100/500-tool catalogs, oversized output, memory conflict, cancellation, concurrent edits, and large UI history | `tests/baseline-workloads-v3.test.ts`, `tests/baseline-*-v3.test.ts` | Focused M01 matrix and `offline-benchmarks.json/html` |
| Benchmark report distinguishes baseline, candidate, unavailable measurement, failure, and expected-negative reproduction; unknown measurements remain null | `scripts/research-baseline.ts`, `tests/fixtures/offline-benchmark-receipt.ts` | `tests/benchmark-report-availability-v3.test.ts`, `tests/research-baseline.test.ts` |
| Shared finite host capability registry, default false, unknown keys rejected, no product activation | `packages/core/capability-flags.ts` | `tests/host-capability-flags.test.ts`, `tests/capabilities.test.ts` |
| Evaluation runner control without authorized host/model: MANIFEST_ONLY, zero live calls, all model outcomes NOT_RUN | `evals/runner.ts`, `evals/cases.ts` | `eval-results.json`, `eval-frozen-cases.json`, `eval-01/02` command evidence, `tests/eval-gates.test.ts` |
| Baseline root browser suite executed and classified | `scripts/test-browser.ts` | `browser-01-test-browser --suite root` command evidence and merge-queue Browser tests metadata |
| Windows credential-lease native prerequisite/build evidence | `apps/server` native credential-lease build inputs | `platform-01-credential-lease` command evidence |
| M01 evidence artifact consumable by later bundles without schema mutation | `packages/contracts/implementation-evidence.ts` | `tests/m01-m02-compatibility.test.ts` |

## Donor and dependency/license record

No upstream donor implementation was admitted or vendored. The M01 reuse record states `NO QUALIFIED DONOR / ORIGINAL PROMPT RETAINED`; therefore there is no third-party source manifest, license file, NOTICE, or byte-provenance payload to publish. This branch adds no package dependency and does not modify `pnpm-lock.yaml`.

## Evidence publication

The canonical strict evidence manifest is `docs/implementation/v3/M01-verification.json`. The dated run directory `docs/implementation/v3/m01-2026-11-30/` preserves the copied source lock, dependency receipt, merge-queue metadata, evaluation manifest, offline benchmark report, command logs, and generated verification JSON. Older attempts remain inspectable in Git history.

## Rollback

Rollback is removal of this evidence-publication branch/commit. No production data migration was performed, no provider account was used, no capability flag was enabled, and no product runtime behavior was activated. The test helper only retains additional ignored local benchmark artifacts under `test-results/m01-benchmarks` when tests run.

## Remaining non-M01 activation gates

Live-model claims remain NOT_RUN because no exact authorized host/model/account/budget/protocol exists. Offline benchmark receipts are `OFFLINE_CORE_ONLY` and do not prove provider quality, live latency, monetary cost, or end-user product performance. `reviewerApproval` remains false; release permission requires independent review.

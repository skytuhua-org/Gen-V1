# M02-S01 host tool entry-point inventory — Service host tools (revision r1)

## META

- Scope: inventory of host tool entry points for the M02-S01 coverage table (#3503, reconciled in #1031). This revision covers the **Service host tools** family completely and records the exact enumeration state of the remaining four families. It is an inventory and evidence-map document only: it manufactures no runtime evidence, executes no admissions, and closes no acceptance lane.
- Base: `main@30a9ba76b` (2026-12-13). Census commands are reproducible from any checkout of this base; see VALIDATION.
- Worker: devin-win-155683, leased claim `3503-HOST-TOOL-INVENTORY-COVERAGE-MAP` ([claim record](https://github.com/skytuhua-org/Gen-V1/issues/3503#issuecomment-7670416195)).
- Excluded by scope: native authority lanes, ledgered residual T05 lanes, live/provider execution of any kind. No product code is changed by the accompanying PR.

## Method

Entry points are enumerated from current source, not from chat records or prior documentation:

- Registry keys: `packages/capabilities/schemas.ts` `toolSchemas` (lines 11–26) — 16 entries.
- Admission surface: `packages/capabilities/index.ts` `handleDomainTool` (line 256). Unknown names reject with `UNKNOWN_TOOL` before dispatch (line 260); capability-flagged entries reject with `CAPABILITY_DENIED` when their flag is off (lines 257–258); every entry parses its own strict schema before execution (line 261 comment, `parse` at line 52).
- `DOMAIN_TOOLS` (line 39) is derived from the same registry keys, so the discovery surface and the execution surface cannot drift apart. `dependency_check_read` is the only flag-gated entry (`FLAGGED_DOMAIN_TOOLS`, line 41, flag `workspace.dependencyCheckV1`, default off).

Lane vocabulary:

- **positive** — an approved/admitted execution path is exercised and its published outcome asserted.
- **deny** — missing approval, stale bytes, wrong ownership, unknown arguments or cross-thread dispatch is rejected.
- **cancel** — cancellation is admitted and recorded as cancellation, never as success.
- **history** — outcome/history reads are bounded to the owning thread and correct retention.

Status values are honest census results, not acceptance claims:

- `EVIDENCE_FILES` — test files referencing the entry exist in current source (listed). Lane-level classification inside them is not yet attested in this revision.
- `NOT_FOUND_IN_CENSUS` — no test file referenced the entry name in this pass. This is a census result, not proof of absence.

## Family 1: Service host tools — 16 entries (complete enumeration)

| entry | registry (schemas.ts) | dispatch (index.ts) | evidence files | files |
| --- | --- | --- | --- | --- |
| `repository_files` | schemas.ts:11 | index.ts:263 | 8 | `agent-file-policy-guard.test.ts`, `background-work-v3.test.ts`, `capabilities.test.ts`, `hermes-idle-executor.test.ts`, `hermes-runtime.test.ts`, `hermes-settings.test.ts` (+2 more) |
| `repository_search` | schemas.ts:12 | index.ts:279 | 5 | `capabilities.test.ts`, `hermes-runtime.test.ts`, `hermes-settings.test.ts`, `integration-host.test.ts`, `prompt-module-policy.test.ts` |
| `repository_read` | schemas.ts:13 | index.ts:347 | 38 | `agent-work-v3.test.ts`, `context-result-custody.test.ts`, `context-result-host.test.ts`, `e2e/tool-programs.spec.ts`, `effect-recovery-v3.test.ts`, `fixtures/tool-program-benchmark-v3.ts` (+32 more) |
| `repository_status` | schemas.ts:14 | index.ts:359 | 8 | `capabilities.test.ts`, `context-contract-preservation-v6.test.ts`, `hermes-runtime.test.ts`, `hermes-settings.test.ts`, `managed-git-family.test.ts`, `path-access.test.ts` (+2 more) |
| `repository_diff` | schemas.ts:15 | index.ts:367 | 4 | `capabilities.test.ts`, `hermes-idle-tools.test.ts`, `hermes-settings.test.ts`, `path-access.test.ts` |
| `repository_log` | schemas.ts:16 | index.ts:383 | 7 | `capabilities.test.ts`, `e2e/tool-programs.spec.ts`, `fixtures/tool-program-fixture.ts`, `hermes-settings.test.ts`, `pi-progressive-tools.test.ts`, `tool-program-prerequisites-v3.test.ts` (+1 more) |
| `file_replace_prepare` | schemas.ts:17 | index.ts:384 | 18 | `capabilities.test.ts`, `fixtures/tool-program-fixture.ts`, `hermes-idle-tools.test.ts`, `hermes-runtime.test.ts`, `hermes-service.test.ts`, `hook-runner.test.ts` (+12 more) |
| `file_patch_prepare` | schemas.ts:18 | index.ts:385 | 6 | `capabilities.test.ts`, `code-intelligence-integration.test.ts`, `code-intelligence-preview.test.ts`, `hermes-runtime.test.ts`, `integration-host.test.ts`, `prompt-module-policy.test.ts` |
| `repository_test_prepare` | schemas.ts:19 | index.ts:393 | 12 | `background-work-v3.test.ts`, `binding-sql-validation.test.ts`, `capabilities.test.ts`, `e2e/hook-activity.spec.ts`, `hook-settings.test.ts`, `integration-host.test.ts` (+6 more) |
| `text_import` | schemas.ts:20 | index.ts:348 | 8 | `capabilities.test.ts`, `hermes-original-integration.test.ts`, `hermes-settings.test.ts`, `host-fixture.ts`, `path-access.test.ts`, `planning.test.ts` (+2 more) |
| `knowledge_publish` | schemas.ts:21 | index.ts:353 | 3 | `capabilities.test.ts`, `hermes-settings.test.ts`, `tool-authority-v3.test.ts` |
| `database_inspect` | schemas.ts:22 | index.ts:402 | 6 | `capabilities.test.ts`, `context-result-host.test.ts`, `hermes-settings.test.ts`, `path-access.test.ts`, `pi-progressive-tools.test.ts`, `prompt-module-policy.test.ts` |
| `database_prepare` | schemas.ts:23 | index.ts:407 | 4 | `capabilities.test.ts`, `hermes-runtime.test.ts`, `path-access.test.ts`, `pi-progressive-tools.test.ts` |
| `dependency_check_read` | schemas.ts:24 | index.ts:412 | 2 | `capability-authority-hardening.test.ts`, `dependency-check-host.test.ts` |
| `pdf_inspect` | schemas.ts:25 | index.ts:417 | 4 | `capabilities.test.ts`, `context-result-host.test.ts`, `pi-progressive-tools.test.ts`, `tool-program-prerequisites-v3.test.ts` |
| `pdf_prepare` | schemas.ts:26 | index.ts:421 | 9 | `backend-pdf.test.ts`, `capabilities.test.ts`, `context-discovery-v3.test.ts`, `hermes-runtime.test.ts`, `hermes-settings.test.ts`, `path-access.test.ts` (+3 more) |

Shared-dispatch note: `repository_read`/`text_import` (index.ts:347–348) and `file_replace_prepare`/`file_patch_prepare` (index.ts:384–385) share case blocks but are admitted and schema-parsed as separate entries; the matrix therefore treats them as distinct rows.

Central lane evidence located in `tests/capabilities.test.ts` (33 tests) includes, by test-title attestation: prepare-without-writing and rejection of absent approval/changed source bytes (file replace family), exact anchored patch preparation/execution with ambiguous/missing/no-op/stale anchor rejection (file patch family), cross-thread and non-running operation dispatch rejection, before/after hash reconciliation, exact node-test recipe execution with real success/failure exits, process-tree cancellation recorded as cancellation (repository test family), row inspection with exact prepared counts, byte-bounded truncation, wrong-count rollback, attachment denial and stale version rejection (database family), PDF field inspection and typed/drawn mark placement (pdf family), plus strict metadata advertisement and unknown tool/argument/command admission rejection across the registry.

## Families 2–5: enumeration state

| family | state this revision | exact next discovery step |
| --- | --- | --- |
| Source-owned Hermes skill calls | INVENTORY_PENDING | enumerate `packages/runtime-hermes` skill surface exposed through `acp-server.ts`/`library.ts` and the Python worker registration; bind each to its schema source line |
| Planning children | INVENTORY_PENDING | enumerate the planner/child-task tool surface in `packages/core` (`task-pool` and planner wiring) and its admission path |
| Official MCP | INVENTORY_PENDING | enumerate tool surface exposed by `packages/runtime-official` servers (no case-dispatch registry exists there; entries are declarative/pass-through and need per-server binding) |
| Plugins | INVENTORY_PENDING | enumerate `packages/plugins/worker-entry.ts` tool exposure and the isolated-worker admission path |

No entry outside the Service host tools family is asserted in this revision; none is omitted from the plan. Per M02-S01, unobservable runtime-internal or native calls will be marked `COVERAGE_GAP` in the lane matrix rather than reconstructed.

## VALIDATION

Reproducible census (from repository root at the base above):

```
grep -rl <entry> tests/          # evidence-file census per entry
```

Positive check performed for this revision: all 16 registry keys appear exactly once in `toolSchemas`, all 16 appear in the `handleDomainTool` dispatch switch, and `DOMAIN_TOOLS` derives from the same keys (verified by reading the source lines cited above, `main@30a9ba76b`). Negative check: no entry was copied from prior documentation or chat; every row cites a line verified in this pass.

## STATE

- Researched/verified: complete Service host tools enumeration and census (this revision).
- Pending: lane-level positive/deny/cancel/history classification per entry; family 2–5 enumeration; native `COVERAGE_GAP` marking. Each is a separate narrow claim under #3503.

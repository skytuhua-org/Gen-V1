# M02-S01 host tool lane matrix — Service host tools (revision r1)

## META

- Scope: per-entry positive/deny/cancel/history lane classification for the 16 Service host tool entries inventoried in [m02s01-host-tool-inventory-r1.md](m02s01-host-tool-inventory-r1.md) (#3503, merged in PR #4523). This document is an evidence map only: it classifies lanes that exist in current-source tests, executes nothing, and closes no acceptance lane by itself.
- Base: `main@4c95875fd` (2026-12-13, post-#4523). Every citation was verified by reading the cited test body at this base, not inferred from test titles alone unless explicitly noted.
- Worker: devin-win-155683, leased claim `3503-HOST-TOOL-INVENTORY-COVERAGE-MAP` ([claim record](https://github.com/skytuhua-org/Gen-V1/issues/3503#issuecomment-7670416195), continuation checkpoint 004).
- Excluded by scope: native authority lanes, T05 residual lanes, families 2–5 (Hermes skill calls, planning children, official MCP, plugins — separate claims), live execution of any kind.

## Lane vocabulary and status values

- **positive** — an approved/admitted execution is exercised and its published outcome asserted.
- **deny** — missing approval, stale input, wrong ownership, unknown tool/argument, or cross-thread dispatch is rejected.
- **cancel** — cancellation is admitted and recorded as cancellation, never as success; partial effects are absent or cleaned.
- **history** — outcomes are published with thread-bound custody/provenance, reconcilable after the fact, or revoked correctly.

Status values:

- `EVIDENCED` — lane exists in current-source tests; strongest citation listed. Citations name the test file and the test title or behavior verified firsthand.
- `NOT_FOUND_AFTER_REVIEW` — the census and follow-up reading found no lane evidence; exact search scope recorded in VALIDATION. This is a census result, not proof of absence.
- `N/A_WITH_RATIONALE` — the lane does not apply structurally; rationale stated.

## Registry-wide lanes (apply to every entry)

| lane | status | citation |
| --- | --- | --- |
| deny: unknown tool admission | EVIDENCED | `tests/capabilities.test.ts` "advertises strict metadata and rejects unknown tool/argument/command admission" — `handleDomainTool("shell", …)` rejects; verified firsthand |
| deny: unknown/extra arguments | EVIDENCED | same test — command-injection arguments reject; every `DOMAIN_TOOLS` schema asserts `additionalProperties:false`; verified firsthand |
| deny: duplicate/invalid registry entries | EVIDENCED | `tests/tool-authority-v3.test.ts` "registers every classified host tool exactly once and rejects bad entries" |
| deny: role, owner revocation, account binding, scope drift | EVIDENCED | `tests/tool-authority-v3.test.ts` "denies by role, owner revocation, account binding and scope drift" |
| deny: approval binding integrity | EVIDENCED | `tests/tool-authority-v3.test.ts` "binds the approval commitment to args, revision, account, workspace and epoch" |
| deny: secret-looking argument leakage | EVIDENCED | `tests/tool-authority-v3.test.ts` "commits arguments privately and redacts secret-looking values publicly" |
| deny: flag-off admission | EVIDENCED | `tests/capability-authority-hardening.test.ts` "hides disabled flagged domain tools from enabledDomainTools and discoverCapabilities"; `handleDomainTool` throws `CAPABILITY_DENIED` before dispatch (index.ts:257–258, verified in inventory r1) |

## Per-entry lane matrix

### Read-only repository entries

| entry | positive | deny | cancel | history |
| --- | --- | --- | --- | --- |
| `repository_files` | EVIDENCED — capabilities.test.ts fixture: entries returned, `.git` excluded (firsthand) | EVIDENCED — registry-wide lanes; `tests/agent-file-policy-guard.test.ts` basename-rule denial; `tests/path-access.test.ts` junction-swap read protection | NOT_FOUND_AFTER_REVIEW — listing is bounded synchronous work; see VALIDATION | EVIDENCED — outcome custody lanes in `tests/context-result-host.test.ts` (exact byte custody, revocation suppression, TTL expiry) |
| `repository_search` | EVIDENCED — capabilities.test.ts "searches granted UTF-8 files with bounded excerpts and exact source hashes": exact match/line/truncation/provenance asserted, read-only call record (firsthand) | EVIDENCED — registry-wide; bounded excerpt/match limits asserted inside the positive lane | NOT_FOUND_AFTER_REVIEW | EVIDENCED — context-result-host custody lanes |
| `repository_read` | EVIDENCED — widest coverage in the registry (38 census files); hermes-runtime direct-read compaction lanes | EVIDENCED — hermes-runtime "fails closed when an implicit direct resource grant is absent"; path-access "domain text reads do not follow a parent swap after the host resolver returns" (firsthand) | NOT_FOUND_AFTER_REVIEW | EVIDENCED — context-result-custody "retains an authorized exact range across reopen"; broader-grant rejection |
| `repository_status` | EVIDENCED — capabilities.test.ts real-git-conflict fixture: `UU conflict.txt` asserted in porcelain output (firsthand) | EVIDENCED — capability-authority-hardening "filters denied paths from porcelain v1 status output including renames and quoted paths" | NOT_FOUND_AFTER_REVIEW | EVIDENCED — context-result-host custody lanes |
| `repository_diff` | EVIDENCED — same conflict fixture: conflict.txt diff output asserted (firsthand) | EVIDENCED — capability-authority-hardening "blocks denied files across binary, rename, copy, mode-only, and quoted diff headers" | NOT_FOUND_AFTER_REVIEW | EVIDENCED — context-result-host custody lanes |
| `repository_log` | EVIDENCED — same fixture: exitCode 0, fixture commit subject in stdout (firsthand; corrects the inventory-r1-era thin-spot hypothesis) | EVIDENCED — registry-wide strict args; path-access family protection | NOT_FOUND_AFTER_REVIEW | EVIDENCED — context-result-host custody lanes |

### Import/publish entries

| entry | positive | deny | cancel | history |
| --- | --- | --- | --- | --- |
| `text_import` | EVIDENCED — capabilities.test.ts "publishes resource sourced text with an exact content hash": exact sha256, provenance, read-only record (firsthand) | EVIDENCED — registry-wide; path-access protection | NOT_FOUND_AFTER_REVIEW | EVIDENCED — context-result-host custody lanes |
| `knowledge_publish` | EVIDENCED — same test block: sources bound to resourceIds with exact structure (firsthand) | EVIDENCED — tool-authority-v3 redaction lane applies to committed arguments | NOT_FOUND_AFTER_REVIEW | EVIDENCED — context-result-host custody lanes |

### Write-prepare entries (approval-gated)

| entry | positive | deny | cancel | history |
| --- | --- | --- | --- | --- |
| `file_replace_prepare` | EVIDENCED — capabilities.test.ts "executes approved replacement, publishes actual results and re-resolves write permissions" | EVIDENCED — "rejects readonly grants at prepare and rejects cross-thread or non-running operation dispatch"; absent approval and changed source bytes rejection (firsthand) | NOT_FOUND_AFTER_REVIEW — execution is a short synchronous write; no cancel window found | EVIDENCED — `reconcileDomainOperation` before/after hash reconciliation, unknown-status honesty, 2 blocks (firsthand) |
| `file_patch_prepare` | EVIDENCED — capabilities.test.ts "prepares and executes exact anchored patches without storing unchanged file bytes" | EVIDENCED — "rejects ambiguous, missing, no-op and stale exact anchors" | NOT_FOUND_AFTER_REVIEW — same shape as file_replace | EVIDENCED — same reconcile family as file_replace (shared prepare/execute path, verified in dispatch index.ts:384–385) |
| `repository_test_prepare` | EVIDENCED — capabilities.test.ts exact node-test recipe, real success/failure exits | EVIDENCED — command-injection rejection in strict-metadata test (firsthand); `tests/binding-sql-validation.test.ts` binding lanes | EVIDENCED — "cancels the actual process tree and records cancellation instead of success": child pid killed, `cancelled:true` status, never success (firsthand) | EVIDENCED — cancellation recorded as cancellation in history; outcome recording asserted in cancel lane |
| `database_inspect` | EVIDENCED — capabilities.test.ts "inspects real rows and applies exact prepared counts with integrity/version checks" | EVIDENCED — stale database version rejection; byte-bounded truncation lane | EVIDENCED — `tests/database-inspection-staging.test.ts` "cancels cleanly without partial inspection output" and staged-snapshot cleanup | EVIDENCED — context-result custody family |
| `database_prepare` | EVIDENCED — migration DML counts reported independently of schema statements | EVIDENCED — "rolls back wrong counts, denies attachment and rejects stale database versions": rollback verified by independent re-read, ATTACH denied (firsthand) | EVIDENCED — `tests/database-mysql.test.ts` cancel family: pre-aborted requests do no driver work; held-handshake cancellation rejects late results | EVIDENCED — 2 `reconcileDomainOperation` blocks in capabilities.test.ts (firsthand) |
| `dependency_check_read` | EVIDENCED — `tests/dependency-check-host.test.ts` "dependency_check_read is discoverable and reads the scoped result" (flag on) | EVIDENCED — flag-off hidden+denied; owner mismatch denies before send; manipulated stored args rejected; private-registry pins never reach the provider | EVIDENCED — "cancelled mid-scan writes no result" | EVIDENCED — "fails closed on malformed stored scan results before freshness or paging decisions"; stale input digest aborts before any send |
| `pdf_inspect` | EVIDENCED — capabilities.test.ts real PDF fixture: fields/types/marks asserted in a new local export (firsthand) | EVIDENCED — registry-wide; path-access family | EVIDENCED — `tests/backend-pdf.test.ts` "aborts active processing and retains responsive host timers" | EVIDENCED — context-result custody family |
| `pdf_prepare` | EVIDENCED — same fixture family: typed/drawn mark placement asserted | EVIDENCED — `tests/signature-approval.test.ts` "rejects a changed mark before creating any export" and "rejects an ungranted image while preparing, without writing a PDF"; hermes-runtime "preserves actual Service grant revocation for a described and visible PDF preparation" | EVIDENCED — backend-pdf abort lane | EVIDENCED — 1 `reconcileDomainOperation` block in capabilities.test.ts (firsthand) |

## VALIDATION

- Census reproduction: `grep -rl <entry> tests/` from repository root at base — file lists in inventory r1.
- Firsthand verification performed for this revision: every citation marked (firsthand) was read in the test body at base `main@4c95875fd`, not inferred from titles. Registry-wide lanes were verified in the same pass.
- NOT_FOUND_AFTER_REVIEW search scope: full-text scan of `tests/capabilities.test.ts` blocks per entry plus the per-entry census files for cancel/history keywords. Absence is a census result, not proof of absence.
- Negative check: no lane is marked EVIDENCED from test-title presence alone; no runtime execution was performed; no acceptance lane is closed by this document.

## STATE

- Complete in this revision: per-entry lane classification for all 16 Service host tool entries with firsthand-verified citations.
- Honest residuals: cancel lanes for instantaneous read/prepare operations are largely NOT_FOUND_AFTER_REVIEW — a per-entry design judgment (whether a cancel window structurally exists) is recorded here as open analysis, not evidence. Families 2–5 enumeration remains a separate claim.

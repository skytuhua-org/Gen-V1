# Gen V1 M14 Blocker Repair Implementation Plan

> Execute the checkboxes in the owning worktrees with `superpowers:executing-plans`. This document is the plan for review.

**Goal** — Repair the installed Windows save and browser regressions, settle the Linux/Windows custody contract, and close the M14 acceptance gates with evidence from the accepted product source.

**Architecture** — Keep M14 on its existing branch and PR. Fix shared desktop, browser, and custody defects in focused owner PRs, then verify the admitted M14 feature on the integrated source. Treat native fork and additional import formats as separately authorized product work.

**Tech stack** — Electron, Windows UI Automation (UIA), Playwright, Vitest, the Linux custody broker, PowerShell, TypeScript, and Python. At the inspected M14 cut, `package.json` pins pnpm `10.30.3` and requires Node `>=24.10.0`. Recheck the manifest on each execution cut.

**Spec** — `Gen-V1_Audited_Execution_Controlled_Prompts_v6_2026-11-16.docx`, §3 and M14 §A–I. Repository provenance starts with `docs/implementation/v6/M14/handoff.md`, `handoff-windows-agent.md`, `requirements.json`, and the evidence files below. [v6 attachment](<C:/Users/user/.t3/userdata/attachments/8ae23cba-8154-4cb1-92c4-86eb6b663d5b-8b57672f-d65a-42ee-8552-e547000adb36-docx.docx>)

## Starting point

- On 2026-11-17, remote refs returned `main` at `8fafe11ca61d6f3c2f29dc2efa088150c81b53d7` and `agent/m14-v3` at `2d84fa43d7f7be262f5cdf79e1d8f71882a12bbf`. Their common ancestor is `71b3b405b23e90eb440a8707be95901a82e75ab9`. GitHub reported PR #343 open, draft, and unmergeable at that head. The PR body describes the original audit. Use the current handoff and subsequent comments for the implementation and platform record. [PR #343](https://github.com/skytuhua-org/Gen-V1/pull/343)
- `main` contains M04 #326 at `764a395f` and M05 #347 at `34d8dd1e`. Main also contains Windows guard changes #489 and #494 and Windows launcher handling for five of the six historical W2 startup failures. `wo5-app-integration` still has the Unix launcher. Verify current contracts and behavior before carrying any older diagnosis forward. [M04 #326](https://github.com/skytuhua-org/Gen-V1/pull/326) · [M05 #347](https://github.com/skytuhua-org/Gen-V1/pull/347)
- The prior Windows agent recorded W1 packaged tests and W4 bundled Hermes Python as passing on its cut. Its W3 failure and retested channel hypothesis are in `0305631f`. `2d84fa43` restores the correct v6 lock digest and preserves the original audit lock. Counts and runtime results below come from retained receipts and PR comments. [W3 bisection](https://github.com/skytuhua-org/Gen-V1/pull/343#issuecomment-6953616602) · [Lock correction](https://github.com/skytuhua-org/Gen-V1/pull/343#issuecomment-6960249318)

## Global constraints

- Use the existing M14 worktree owner and PR #343. Record worktree, origin, repository ID `1442565952`, base, head, and full status. A concurrent or unknown owner means `HOLD_WORKTREE_OWNER` for changes to that worktree. Use isolated checkouts and their own dependencies for owner repairs.
- Preserve shipped behavior and use the existing pinned stack. Require each proposed product fix to have a reproducible failing assertion and a passing rerun. Retain the historical evidence bytes and log digests. Bind each new receipt to the source cut, artifact identity, platform, command, exit, and bounded redacted logs.
- Keep host-only authority and the existing ownership, grant, launch-token, file, and Store checks. Production `sessions.branchV1` and `sessions.inertImportV1` stay default-off. Inject flags only in tests. Keep `reviewerApproval: false` in evidence.
- Use the existing `ImplementationEvidenceV3` schema. Record required failures as `FAIL`, unavailable cases as `NOT_RUN`, and blocked phases as `BLOCKED` where the schema permits. Put `HOLD_*` in `remainingGates`. Preserve distinct evidence for integrity, fixture, native installed, and admitted product acceptance.
- Keep execution `LOCAL_ONLY` unless task-specific publication authority is recorded. Use focused PRs once authorized. A product merge, expanded custody permissions, a new adapter capability, and an external parser each require their respective owner decisions.

## Sequence

| Order | Work | Owner | Dependency or deliverable |
| --- | --- | --- | --- |
| 0 | Pin the cuts and confirm ownership | M14 owner | Current contract and merge-readiness record |
| 1 | W3 native save and W2 Windows browser baselines | Desktop harness owner and browser/product owners | Independent main-based investigations and focused repairs |
| 1 | X1 custody contract | Orchestrator and guard owner | Signed-off parity matrix, then a focused guard PR |
| 2 | Recheck admitted M14 and make #343 ready | M14 owner | Accepted owner fixes and passing required checks on the integrated candidate |
| 3 | Re-anchor V3 | M14 evidence owner | Authorized product merge and verified accepted main SHA |
| Separate decisions | Native fork and additional import formats | Runtime and import owners with orchestrator | Named API or parser approval and independent runtime or parser proof |

## Review focus

- UIA can close Save As while Electron records zero bytes. W3 must verify the completed download and the destination's exact read-back bytes.
- A denied path grant can look like an empty skill catalog. X1 must assert the grant result and then the caller's behavior.
- A web server can fail before any test starts. W2 must record discovery, startup, and test outcomes and verify that the runner releases its own server.
- A receipt can validate against its original lock while the accepted-source audit remains pending. V3 must verify both through their proper inputs.
- A transcript exporter or an import preview can make a feature appear supported. Capability checks must establish native fork authority and parser admission independently.

## 0. Pin the baseline

- [ ] Record current remote SHAs, PR #343 state, worktree owner, Git status, and each repair surface's current owner. Save the merge base and compare the historical receipts, `main`, and the M14 candidate by source path. Confirm accepted M01/M02/M04/M05 contracts and tests on the actual integration cut.
- [ ] In the verified owned M14 worktree only, follow v6 R03. Preserve task-owned edits through its checkpoint procedure, capture a clean status, then run `git merge --no-commit --no-ff <captured-main-sha>`. If there are conflicts, preserve the paths and base/ours/theirs blob identities, abort the attempt to restore the clean tree, and record `HOLD_SOURCE_DRIFT` for the affected join. Leave the independent owner investigations running.
- [ ] Build a run list from `requirements.json` and the latest `M14-verification.json`. Reconcile the historical handoff with actual phase receipts. In particular, `INTEGRATION.direct-unit-baseline` is still `FAIL` in that bundle. Remeasure the full unit gate on the integrated source and give each residual required failure a reproducer and owner.

## 1. W3 — Installed Windows native save

**Files to trace** — `scripts/verify-installed-desktop.ts`, `scripts/installed-memory-retention.ts`, `scripts/installed-native-save.ts`, `apps/desktop/memory-export.ts`, `apps/desktop/backend-policy.ts`, `apps/server/main.ts`, and the installed job in `.github/workflows/ci.yml`. Existing targeted tests are `tests/installed-native-save.test.ts` and `tests/desktop-memory-export.test.ts`.

- [ ] Reproduce the retained baseline on isolated Windows x64 with the real installed build. Run `pnpm desktop:package`, then `pnpm exec tsx scripts/verify-installed-desktop.ts <absolute-Setup.exe> <absolute-win-unpacked> --project-memory-retention`. Record installer, asar, launcher, and backend hashes, run identity, and the UIA and Electron outcome. Repeat the same entry point on current `main` before editing.
- [ ] Use `docs/implementation/v3/M05-native-save-final-source-proof-0aacdacd.json` as a working control. The two inspected save helper and export-policy blobs match between the M14 head and captured main, while the installed verifier changed. Compare the full launch and driver path. The M05 fixture proof gives a comparison lane. The installed retention command supplies the required acceptance.
- [ ] Trace the same owned download from export dispatch and `will-download` through Save As, download progress, `done`, and read-back. Capture PID/window owner, URL scheme and response status when applicable, timing, state, and byte counts without export payloads or tokens. Run matched, repeated comparisons for backend HTTP/event-loop activity, allowlisted environment differences, and driver CDP/UIA ordering. A manual Save As on the same installed build can isolate driver involvement. Retain `win-native-save-bisection.log` as the evidence that the transport hypothesis was refuted.
- [ ] Pin the first causal difference in the smallest existing test or native regression lane. Expected success is `done === 'completed'`, the prepared byte count, an exact content digest from the read-back regular file under the owned destination, and the UI's saved state. Exercise cancel or interruption and confirm a failure result and no success receipt.
- [ ] Apply the smallest fix at the confirmed owning boundary. Run `pnpm exec vitest run tests/installed-native-save.test.ts tests/desktop-memory-export.test.ts`, repackage, and pass the full installed retention command on the candidate. Retain the RED/GREEN receipts and repeat the installed gate on the M14 integration cut.

## 2. W2 — Windows browser suite

**Files to trace** — `scripts/test-browser.ts`, `scripts/browser-suites.ts`, and the registered configs/specs in `tests/e2e/`. Historical inputs are `win-test-browser.log`, `win-test-browser-rerun.log`, and `win-test-browser-dead-suites.log` under `docs/implementation/v3/m14/logs/`.

- [ ] Inventory the current suite with `pnpm test:browser --list`. Run `pnpm test:browser` on clean `main` and the integrated M14 candidate on equivalent Windows x64 hosts. Capture per-suite JSON, effective browser channel and version, discovery counts, and trace IDs. The historical run reported 35 of 76 failing suites and 417 failed tests. Preserve each suite's configured browser and treat that historical count as a starting point for comparison.
- [ ] Confirm the five existing Windows launcher changes using ordinary suite commands. Reproduce `wo5-app-integration` startup through `pnpm test:browser --suite wo5-app-integration`. If still red at startup, apply the existing OS-specific launch pattern from `tests/e2e/conversation-find.playwright.config.ts` to `tests/e2e/wo5-app-integration.playwright.config.ts`. Keep the pinned port, strict port behavior, URL, timeout, and Linux cleanup. Verify the normal runner launches the fixture, executes tests, and frees the owned server on Windows and Linux. Keep any remaining assertion failures in the ledger.
- [ ] For each current failure, group by first failing setup stage or product assertion. Start with `shell` (historically 63), `files-reading` (46), and `generated-selects` (42). Include remaining `conversation-find`, `redundant-ui`, and `wo5-app-integration` assertions that were exposed by external-server runs. Record one row per failure signature with suite, spec and line, trace, main/candidate result, owner, and focused reproducer. Continue through the remaining suites.
- [ ] For each reproducible root cause, run `pnpm test:browser --suite <suite>` on the base, fix the responsible surface, rerun the same assertion and affected neighboring cases, then take a focused PR through its checks. Update an expected result only when an accepted product contract establishes the intended behavior. Keep suite membership, assertions, retries, timeouts, and channels intact for the final gate.
- [ ] Rerun the full registered suite on the integrated M14 cut. Close W2 when every required suite starts and passes with its configured browser, with real test outcomes and the matching main/candidate receipts. Fixture smoke results and Playwright discovery have their own scope.

## 3. X1 — Cross-platform custody contract

**Files to trace** — `packages/core/linux-path-guard.ts` (`validateLinuxDirectoryPaths`), `packages/core/linux-path-guard.py` (`acquire`), `packages/core/windows-path-guard.ps1` (`Acquire`), `tests/linux-path-guard.test.ts`, and `tests/fixtures/linux-path-guard/native.mjs`. Representative consumers are `tests/capabilities.test.ts`, `tests/path-access.test.ts`, `tests/skill-catalog.test.ts`, `tests/skill-invocation.test.ts`, and `tests/git-metadata-guard.test.ts`.

- [ ] Re-run the tracked manifest behind `win-x1-wsl-custody-vitest-all.log` under the real x64 Linux or WSL2 broker with the ext4 custody root and on native Windows. Record the exact file list and distinct outcomes. The handoff reports 27 passing and 16 failing files out of 42, so derive fresh totals by unique file and retain mixed-run or rerun distinctions. Trace each first failure to the actual grant result or a separately reproduced cause.
- [ ] Have the orchestrator and guard owner approve an allow/deny matrix for `readOnly`, `tree`, `leaf`, `empty`, `gitMetadataImport`, and valid combinations. Specify owner and scope, operation, lifetime, and fail-closed results for each approved row. Where equivalent enforcement remains unavailable, record the explicit unsupported result and its consumer behavior. Preserve current Linux denials while approval is pending.
- [ ] Pin the approved rows with real guard and caller tests. Assert `CAPABILITY_DENIED` for unsupported or invalid requests, zero publication on denial, and the authorized result for admitted requests. Cover read-only write denial, identity and scope checks, and an authorized catalog result and explicit denied-catalog outcome under custody.
- [ ] Implement only the approved behavior across the TypeScript validator, Python broker, Windows guard, and affected callers where the matrix requires a change. Run all four broker probes, the representative test files, and the deduplicated custody sweep on both platforms. Close X1 when all required rows match the approved matrix and each unrelated residual has its own evidence and owner.

## 4. V3 — Accepted-source audit

**Files** — `docs/implementation/v3/m14/verify-evidence.mjs`, `docs/implementation/v3/M14-source-lock.json`, `docs/implementation/v3/M14-verification.json`, `docs/implementation/v6/M14/source-lock.json`, `docs/implementation/v6/M14/verify-evidence.mjs`, and `tests/m14-evidence-gates.test.ts`.

- [ ] Keep the current v6 evidence paired with its lock at `aca5f061` and digest `d017c6…`. The historical audit lock uses `fcaa52f7`, and its matching receipt is recoverable at original audit commit `b27c8360`. The historical audit script reads the shared receipt path, requires an audit-only diff, and asserts `CORE.required-dependencies` remains blocked. Capture the actual first failure from the current script. At `2d84fa43` the lock digest assertion precedes the reported `STALE_BASE_SHA` and `CONTRACT_MISMATCH` validation.
- [ ] Before merge, run `pnpm exec node --import tsx docs/implementation/v6/M14/verify-evidence.mjs` in the owned M14 checkout. Recheck `tests/session-branch-v3.test.ts`, `tests/history-import-v3.test.ts`, and `tests/history-import-decisions-v6.test.ts` individually. Verify the admitted UI through `apps/web/src/SessionBranchMenu.tsx` and `apps/server/session-branch-routes.ts` with test-scoped flags on the real configured browser. Cover Inspect, quote-to-new-task, unavailable fork, import preview, and the separate Restore files action. Run the consumed-contract suites and separate `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm test:browser`, and installed Windows gates. Preserve each exit. Keep V3 pending until #343's product changes are accepted onto main.
- [ ] After an authorized product merge, confirm the accepted main commit contains the M14 product tree, accounting for a squash merge if used. In a docs-only follow-up, use that exact cut for a regenerated current lock and receipt with matching contract blobs, accepted dependency identities, fresh command results, and raw lock/log digests. Keep the original v3 audit reproducible with its own receipt and lock at `b27c8360`.
- [ ] Update the current v3 audit entry point to validate the post-merge receipt and its paired current lock and to enforce the docs-only follow-up scope against accepted main. Reuse the v6 validation for the common receipt and move blocked-audit assertions to the historical path at its pinned commit. Keep the merged-source predicate explicit and fail closed on a missing merge, wrong source cut, wrong contract blob, or changed artifact. Update the v6 verifier only if the real accepted phase statuses require it.
- [ ] Run both verifier entry points and `pnpm exec vitest run tests/m14-evidence-gates.test.ts`. Retain fixture checks for stale base, mismatched contract, digest mismatch, and out-of-scope change. Close V3 when post-merge validation passes against the accepted commit and the historical receipt can still be verified on its original cut. Report computed product status and remaining holds from the evidence.

## 5. Native fork and external formats

**Native fork files to qualify** — `packages/contracts/index.ts`, `packages/contracts/session-branch.ts`, `packages/core/session-branches.ts`, `apps/server/session-branch-routes.ts`, and the selected adapter's existing source. **Import files to qualify** — `packages/core/history-import.ts`, `packages/contracts/session-branch.ts`, and the existing history import tests.

- [ ] For `HOLD_NATIVE_FORK`, obtain a named adapter, pinned version/API, owner approval, and a real runtime receipt proving a fork from an immutable native checkpoint. Until then, verify `FORK_UNSUPPORTED` with no partial state, and keep quote-to-new-task available with distinct identity. Once admitted, prove source immutability, a new thread/run/epoch, fresh model/account authorization, revoked and mismatched account denial, and inert historical effects. Keep file restore a separately approved M08 operation.
- [ ] For `HOLD_EXTERNAL_FORMAT`, obtain an exact approved format/version and pinned parser, license, dependency closure, bounds, and negative fixtures. Until then, keep strict ArchiveV1 JSON and typed `UNSUPPORTED_IMPORT_FORMAT` for unadmitted ZIP/gzip/binary and external inputs. Once admitted in a separate reviewed change, validate all data before atomic publication and test malicious or malformed fixtures, cancellation, project-scoped deduplication, and inert references. Preserve the ArchiveV1 20 MiB, 100 conversation, and 10,000 message limits.
- [ ] Keep `HOLD_IMMUTABLE_SOURCE` visible where an adapter exposes mutable projections or delivery receipts. Cover host-owned fixed-cut inspection separately. Admit native immutable inspection only from a verified owner-bound immutable source, with pagination that preserves the upper cut.

## Completion

- [ ] For every row of the v6 requirement matrix, retain its code path, test or runtime receipt, and current disposition. Record final source identity, exact commands, per-gate result, and open holds in the handoff. Preserve prior records and default-off flags.
- [ ] Close each repair on its stated acceptance. Report M14 as partial or blocked while any required case is failed or unrun, including the two capability holds when still applicable. The admitted release scope, product merge, V3 validation, and feature activation each have their own evidence.

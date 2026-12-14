# ACT05 action-feedback acceptance evidence

Candidate: original execution `a94b7c4d1` (branch `devin/act05-acceptance-matrix`); evidence re-generated on exact main `898d4990e` after #4566/#4567 merged (evidence conversion, 2026-12-14). Baseline: `main` post-ACT04 merge (`a04bda169` lineage).

## A1-A7 + residuals: behavioral matrix (13 PASS of 13 — re-executed on exact main 898d4990e post-#4566)

Executed by `tests/e2e/task-interface.spec.ts` describe block `ACT05 acceptance matrix` against the real-App task-interface fixture, measured geometry/dispatch/payload/live-region assertions emitted per row in `anc-behavioral-matrix.json`.

| row | result | evidence |
|-----|--------|----------|
| A1-GEOMETRY-CORE | PASS | geometry-drift-measured |
| A2-SINGLE-DISPATCH | PASS | command-journal-counted |
| R1-COMPARE-AND-CLEAR-WINDOW | PASS | maintainer-semantics-probed |
| A3-CAPTURED-LABELS | PASS | label-retention-observed |
| A4-ERROR-RETRY | PASS | error-retry-observed |
| A6-FOREIGN-ISOLATION | PASS | foreign-isolation-observed |
| A5-NATIVE-REQUIRED-GATE | PASS | required-gate-observed |
| A7-FOCUS-ANNOUNCEMENT | PASS | focus-announcement-observed |
| A1-LABELS-NARROW | PASS | zoom-labels-observed |
| A1-LABELS-ZOOM200 | PASS | zoom-labels-observed |

**A7-FOCUS-ANNOUNCEMENT converted to PASS** after [#4566](https://github.com/skytuhua-org/Gen-V1/pull/4566) merged: the original expectation (focus stays on the activated Retry control) was impossible — Retry unmounts at dispatch. The corrected contract is restoration to the surviving submit control the activation was progressing toward, never a collapse to the document body; measured focus after acceptance is now `Save choice`. Documented spec deviation, same class as the A5 unmet-required correction.

Matrix row SHAs: rows are measured at the candidate only; `baselineSha` mirrors `candidateSha` because no pre-ACT04 comparison execution exists for these rows — the fields are intentional, not a copy error.

Coverage notes and honest gaps:

- A5 asserts the landed contract: a form with an unmet required control disables the submit control itself (strictly stronger than the November native-validation assumption, which is un-probeable because the click can never occur).
- R1 probe (ACT04 release residual): compare-and-clear early window behaves per maintainer commit 5390320b9 semantics — inputs disabled during busy, labels Saving…, captured labels retained after clearOnSuccess and cleared by genuine user edits.
- A6 foreign-isolation rows confirm revision-only error delivery does not leak across foreign owners (A-B-A).
- IME/keyCode229 (CDP genuine composition: Enter gated during composition, single dispatch after commit) and sub-150ms fast acceptance are now covered rows. A6-REVISION-ONLY-DELIVERY closes the positive half of ACT04 release residual-3: a rejection mid-flight survives a revision-only advance of the same action context (the pre-repair regression swallowed exactly this). REMAINING NOT-RUN cell: full owner-change/unmount cancellation matrix (foreign-owner advance isolation is covered by A6-FOREIGN-ISOLATION; unmount teardown timing is the only unpublished cell, remainingOwner devin-windows-1f3497 or lane successor).

## A8 visual/motion: capture matrix (8/10 executed, 2 still blocked — defect persists after rounds 1+2)

Recorded via `scripts/capture-action-feedback.ts` (opt-in `HARNESS_CAPTURE_ACTION_FEEDBACK=1`): genuine ffmpeg gdigrab desktop capture, headed browser, real cursor/keys, no titles/overlays, identical data/fonts/scenarios across rows. Source desktop is 1600x1200; films are aspect-preserving-padded (never distorted) into the spec 1920x1080/30fps/H.264 frame. SHA-256 per film in `anc-a8-film-hashes.json`.

| row | case | theme/policy | result | remaining owner |
|-----|------|--------------|--------|-----------------|
| A8-DARK-FULL | idle/pending/result capture | dark/full | PASS | none |
| A8-DARK-REDUCED | idle/pending/result capture | dark/reduced | PASS | none |
| A8-DARK-OFF | idle/pending/result capture | dark/off | PASS | none |
| A8-LIGHT-FULL | idle/pending/result capture | light/full | PASS | none |
| A8-LIGHT-REDUCED | idle/pending/result capture | light/reduced | PASS | none |
| A8-LIGHT-OFF | idle/pending/result capture | light/off | PASS | none |
| A8-DARK-OSREDUCE-APPFULL | idle/pending/result capture | dark/osreduce-appfull | NOT_RUN | #4562 (persists after #4564+#4567) |
| A8-LIGHT-OSREDUCE-APPFULL | idle/pending/result capture | light/osreduce-appfull | NOT_RUN | #4562 (persists after #4564+#4567) |
| A8-ERROR-RETRY-DARK-FULL | error/retry/acceptance capture | dark/full | PASS | none |
| A8-INFLIGHT-OSREDUCE-DARK-FULL | in-flight OS reduced-motion flip during  | dark/full-then-osreduce-inflight | PASS | none |

- The two OS-reduce/app-full rows remain blocked by **product defect [#4562](https://github.com/skytuhua-org/Gen-V1/issues/4562)** — re-executed against exact main `898d4990e` with BOTH merged fix rounds (#4564, #4567): both rows still fail with the identical stuck-disabled signature (`element is not enabled` for the full 30s timeout, deterministic across dark and light in the same run). Exact-main counter-evidence posted on the issue; the defect survives both rounds.
- `A8-INFLIGHT-OSREDUCE-DARK-FULL` passes: flipping OS reduced-motion mid-pending via CDP does not break the pending/acceptance flow.
- `A8-ERROR-RETRY-DARK-FULL` records the genuine error/Retry/acceptance sequence with a host-500 first rejection.
- Film inspection verdicts: no clipped labels at 1920x1080, no added title/overlay, no replay artifacts observed in sampled frames (dark-full, light-full, error-retry). Focus theft/extra announcements are covered by behavioral rows A7 rather than film.

## Gates (T04, all run on the exact candidate tree)

- `pnpm typecheck` clean; `pnpm lint` clean (UI guard 0 violations); scoped vitest `feedback-primitives` + `task-interface` + `task-action-ownership` + `task-interface-fixture` 58/58 PASS; behavioral playwright lane 10/10 PASS.
